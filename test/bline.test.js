import test from 'node:test';
import assert from 'node:assert/strict';
import { Match, TICK, validStartPose } from '../shared/sim.js';
import * as F from '../shared/field.js';
import { parseBLinePath, parseRoutine, sanitizeRoutine, compileAuto, toBLineJSON } from '../shared/bline.js';
import { AUTO_PRESETS } from '../shared/autopresets.js';
import { pathToPoints, pointsToPath, treeToSteps, stepsToTree, toAutoFile } from '../public/js/autobuilder.js';

// Team 611's s_OvenToCarrot.json (verbatim structure)
const OVEN_TO_CARROT = {
  path_elements: [
    { type: 'waypoint', translation_target: { x_meters: 0.85, y_meters: 3.24, intermediate_handoff_radius_meters: 0.45 }, rotation_target: { rotation_radians: 1.5708, profiled_rotation: true } },
    { type: 'translation', x_meters: 3.81002, y_meters: 3.41815, intermediate_handoff_radius_meters: 0.45 },
    { type: 'translation', x_meters: 5.13907, y_meters: 5.12284, intermediate_handoff_radius_meters: 0.605, handoff_radius_source: 'auto' },
    {
      type: 'waypoint',
      translation_target: { x_meters: 5.54769, y_meters: 5.14295, intermediate_handoff_radius_meters: 0.45 },
      rotation_target: { rotation_radians: 0.00667, profiled_rotation: true },
    },
  ],
  tank_drive_direction: 'forward',
  constraints: {
    max_velocity_meters_per_sec: [
      { value: 2.25, start_ordinal: 0, end_ordinal: 0 },
      { value: 4.05, start_ordinal: 1, end_ordinal: 3 },
    ],
  },
};

test('BLine path files parse: waypoints, translations, handoff radii, ordinal velocity limits', () => {
  const p = parseBLinePath(OVEN_TO_CARROT);
  const t = p.e.filter((k) => k[0] === 't');
  const r = p.e.filter((k) => k[0] === 'r');
  assert.equal(t.length, 4);
  assert.equal(r.length, 2);
  assert.deepEqual(
    t.map((k) => k[4]),
    [2.25, 4.05, 4.05, 4.05],
  );
  assert.equal(t[2][3], 0.605);
  assert.ok(Math.abs(r[0][1] - 90) < 0.01 && r[0][2] === 1);
  assert.equal(p.e[0][0], 'r', "a waypoint's rotation comes just before its translation (reached there)");
  assert.equal(p.v, 4.5, 'no global limit: the config default');
  assert.throws(() => parseBLinePath({ path_elements: [] }));
  assert.throws(() => parseBLinePath({ waypoints: [] }));
  // export and re-import keeps the path
  const back = parseBLinePath(toBLineJSON(p));
  assert.equal(back.e.length, p.e.length);
  back.e.forEach((k, i) => k.forEach((v, j) => (j ? assert.ok(Math.abs(v - p.e[i][j]) < 2e-3, `${i}.${j}`) : assert.equal(v, p.e[i][j]))));
});

test("611's .auto routines map named path commands onto paths and drop ResetPose", () => {
  const auto = {
    version: '2025.0',
    command: {
      type: 'sequential',
      data: {
        commands: [
          { type: 'named', data: { name: 'OvenToCarrotResetPose' } },
          { type: 'named', data: { name: 'ScoreOven' } },
          {
            type: 'parallel',
            data: {
              commands: [
                { type: 'named', data: { name: 'OvenToCarrot' } },
                { type: 'named', data: { name: 'IntakeGround' } },
              ],
            },
          },
          { type: 'wait', data: { waitTime: 0.5 } },
        ],
      },
    },
  };
  const tree = parseRoutine(auto, ['s_OvenToCarrot']);
  assert.deepEqual(tree, {
    k: 'seq',
    c: [
      { k: 'cmd', n: 'ScoreOven' },
      {
        k: 'par',
        c: [
          { k: 'path', p: 's_OvenToCarrot' },
          { k: 'cmd', n: 'IntakeGround' },
        ],
      },
      { k: 'wait', s: 0.5 },
    ],
  });
});

test('every bundled 611 / 526 auto compiles with no missing paths and starts in its kitchen', () => {
  assert.equal(AUTO_PRESETS.filter((p) => p.team === '611').length, 6);
  assert.equal(AUTO_PRESETS.filter((p) => p.team === '526').length, 4);
  for (const P of AUTO_PRESETS)
    for (const al of F.ALLIANCES) {
      const A = compileAuto(P, al, {});
      assert.ok(A.ok, P.id);
      assert.deepEqual(
        A.warnings.filter((w) => /missing|no sim action/.test(w)),
        [],
        P.id,
      );
      assert.ok(Math.sign(A.start.x) === F.sideSign(al), `${P.id} starts on the ${al} side`);
    }
});

test('RED runs the mirror image of the blue-authored routine', () => {
  const P = AUTO_PRESETS.find((p) => p.id === '611:Oven Dump');
  const b = compileAuto(P, 'blue', {});
  const r = compileAuto(P, 'red', {});
  assert.ok(Math.abs(b.start.x + r.start.x) < 1e-9 && Math.abs(b.start.y - r.start.y) < 1e-9);
  assert.ok(Math.abs(Math.sin(b.start.th) - Math.sin(r.start.th)) < 1e-9 && Math.abs(Math.cos(b.start.th) + Math.cos(r.start.th)) < 1e-9);
  b.preview.forEach(([x, y], i) => assert.ok(Math.abs(x + r.preview[i][0]) < 1e-9 && Math.abs(y - r.preview[i][1]) < 1e-9));
});

test("in a match, 611's center auto scores its preload, grabs the center carrot, scores again and parks — alone", () => {
  for (const al of F.ALLIANCES) {
    const P = AUTO_PRESETS.find((p) => p.id === '611:Center Carrot Auto L2');
    const id = `${al}2`;
    const m = new Match({ slots: [{ id, alliance: al, station: 2, robot: 'team', auto: P }] });
    const r = m.robots[0];
    assert.ok(m.roster()[0].auto);
    assert.ok(validStartPose(r.cfg, al, r, []), 'starts legally');
    const labels = [];
    while (m.phase !== 'auto') m.step(TICK);
    while (m.phase === 'auto') {
      m.setInput(id, { mx: -1, my: 1, rot: 1 }); // the driver can't interfere during AUTO
      m.step(TICK);
      for (const e of m.drainEvents()) if (e.type === 'score' && e.alliance === al) labels.push(e.label);
    }
    assert.equal(labels.filter((l) => /L2 CARROT/.test(l)).length, 2, `${al}: ${labels}`);
    const end = compileAuto(P, al, {}).preview.at(-1);
    assert.ok(Math.hypot(r.x - end[0], r.y - end[1]) < 0.2, `${al} parks at the wait spot (${r.x.toFixed(2)}, ${r.y.toFixed(2)})`);
    m.setInput(id, { mx: 0, my: 1, rot: 0 });
    for (let i = 0; i < 30; i++) m.step(TICK);
    assert.ok(r.vy > 0.5, 'driver has control in TELEOP');
  }
});

test("526's Oven auto dumps both preloads into the oven", () => {
  const P = AUTO_PRESETS.find((p) => p.id === '526:Oven');
  const m = new Match({ slots: [{ id: 'red1', alliance: 'red', station: 1, robot: 'r526', auto: P }] });
  while (m.phase !== 'teleop') m.step(TICK);
  assert.equal(m.robots[0].held.length, 0);
  assert.ok(m.score.red.totals.total >= 4);
});

test('the follower honours handoff radii, rotation targets and a lower per-point speed limit', () => {
  // straight out of the blue kitchen, slow on the last leg, turning to face +y at the end
  const path = {
    e: [
      ['r', 0, 1],
      ['t', 0.75, 5.05, 0.45, 0],
      ['t', 3.0, 5.05, 0.5, 0],
      ['r', 90, 1],
      ['t', 4.0, 5.05, 0.45, 1.0],
    ],
    v: 3,
    a: 8,
    w: 360,
  };
  const m = new Match({ slots: [{ id: 'blue2', alliance: 'blue', station: 2, robot: 'kitbot', auto: { name: 'T', tree: { k: 'path', p: 'P' }, paths: { P: path } } }], preload: 0 });
  const r = m.robots[0];
  while (m.phase !== 'auto') m.step(TICK);
  let vmaxLast = 0;
  let vmax = 0;
  for (let i = 0; i < 60 * 8; i++) {
    m.step(TICK);
    const v = Math.hypot(r.vx, r.vy);
    vmax = Math.max(vmax, v);
    if (r.x > 3.4 - F.FIELD.halfL && r.x < 3.8 - F.FIELD.halfL) vmaxLast = Math.max(vmaxLast, v);
  }
  assert.ok(vmax <= 3.1, `path limit ${vmax}`);
  assert.ok(vmaxLast <= 1.15, `per-point limit ${vmaxLast}`);
  assert.ok(Math.hypot(r.x - (4.0 - F.FIELD.halfL), r.y - (5.05 - F.FIELD.halfW)) < 0.12);
  assert.ok(Math.abs(Math.sin(r.th) - 1) < 0.01, `faces +y (${r.th})`);
});

test('hostile routines are cut down', () => {
  assert.equal(sanitizeRoutine({ tree: { k: 'bogus' } }), null);
  assert.equal(sanitizeRoutine(null), null);
  let deep = { k: 'wait', s: 1 };
  for (let i = 0; i < 50; i++) deep = { k: 'seq', c: [deep] };
  const e = Array.from({ length: 500 }, (_, i) => ['t', i, NaN, 99, 1e9]);
  const r = sanitizeRoutine({ name: '<script>alert(1)</script>'.repeat(5), load: 'evil', tree: { k: 'seq', c: [deep, { k: 'path', p: 'p' }] }, paths: { p: { e, v: 1e9 } } });
  assert.equal(r.paths.p.e.length, 60);
  assert.ok(r.paths.p.e.every((k) => Number.isFinite(k[2]) && k[3] <= 3 && k[4] <= 8 && Math.abs(k[1]) <= 30));
  assert.ok(r.paths.p.v <= 8 && r.name.length <= 40 && !r.name.includes('<'));
  assert.equal(r.load, undefined);
});

test('builder round trips: path points and routine steps (timeouts, run-for, together)', () => {
  const p = parseBLinePath(OVEN_TO_CARROT);
  assert.deepEqual(pointsToPath(pathToPoints(p), p).e, p.e);
  const P = AUTO_PRESETS.find((x) => x.id === '526:Pantry 1');
  const steps = treeToSteps(P.tree);
  assert.equal(steps[0].timeout, 1);
  assert.equal(steps[2].k, 'path');
  assert.deepEqual(stepsToTree(steps), P.tree);
  const O = AUTO_PRESETS.find((x) => x.id === '526:Oven');
  assert.equal(treeToSteps(O.tree)[0].runFor, 5);
  assert.deepEqual(stepsToTree(treeToSteps(O.tree)), O.tree);
  const auto = toAutoFile(AUTO_PRESETS.find((x) => x.id === '611:Oven Dump').tree);
  assert.equal(auto.command.type, 'sequential');
  assert.ok(
    auto.command.data.commands.some((c) => c.data.name === 'OvenToWait'),
    's_ paths are named without the prefix, as 611 registers them',
  );
});
