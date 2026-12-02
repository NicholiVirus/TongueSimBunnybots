import test from 'node:test';
import assert from 'node:assert/strict';
import { Match, TICK } from '../shared/sim.js';
import * as F from '../shared/field.js';
import { importPathPlanner, compileAuto, sanitizeRoute, poseAt, parsePath } from '../shared/pathplanner.js';

// PathPlanner 2025 files (corner origin, authored for BLUE): start in the kitchen, curve out, rotate, stop
const path = (name, pts, extra = {}) => ({
  name,
  text: JSON.stringify({
    version: '2025.0',
    waypoints: pts.map(([x, y, px, py, nx, ny]) => ({
      anchor: { x, y },
      prevControl: px == null ? null : { x: px, y: py },
      nextControl: nx == null ? null : { x: nx, y: ny },
      isLocked: false,
      linkedName: null,
    })),
    rotationTargets: [],
    constraintZones: [],
    pointTowardsZones: [],
    eventMarkers: [],
    globalConstraints: { maxVelocity: 3, maxAcceleration: 3, maxAngularVelocity: 540, maxAngularAcceleration: 720, nominalVoltage: 12, unlimited: false },
    goalEndState: { velocity: 0, rotation: 90 },
    reversed: false,
    folder: null,
    idealStartingState: { velocity: 0, rotation: 0 },
    useDefaultConstraints: false,
    ...extra,
  }),
});
const S = [0.72, 5.055]; // blue station-2 start in corner coords
const P1 = path(
  'Out',
  [
    [S[0], S[1], null, null, 2.0, 5.055],
    [4.5, 3.2, 3.5, 3.2, null, null],
  ],
  {
    rotationTargets: [{ waypointRelativePos: 0.6, rotationDegrees: 45, rotateFast: false }],
    eventMarkers: [{ name: 'm', waypointRelativePos: 0.9, endWaypointRelativePos: null, command: { type: 'named', data: { name: 'ElevatorL1' } } }],
  },
);
const auto = {
  name: 'Test Auto.auto',
  text: JSON.stringify({
    version: '2025.0',
    command: {
      type: 'sequential',
      data: {
        commands: [
          { type: 'named', data: { name: 'IntakeGround' } },
          { type: 'path', data: { pathName: 'Out' } },
          { type: 'wait', data: { waitTime: 0.5 } },
          { type: 'named', data: { name: 'Mystery' } },
        ],
      },
    },
    resetOdom: true,
  }),
};

test('PathPlanner files import into one route (auto + the paths it uses)', () => {
  const { route, warnings, autos } = importPathPlanner([
    P1,
    auto,
    path('Unused', [
      [1, 1, null, null, 2, 1],
      [3, 1, 2, 1, null, null],
    ]),
  ]);
  assert.deepEqual(autos, ['Test Auto']);
  assert.equal(route.name, 'Test Auto');
  assert.deepEqual(Object.keys(route.paths), ['Out']);
  assert.equal(route.origin, 'corner');
  assert.equal(warnings.length, 0);
  assert.equal(route.tree.c.length, 4);
});

test('trajectory obeys the path limits and ends at the goal pose', () => {
  const { route } = importPathPlanner([P1, auto]);
  const A = compileAuto(route, 'blue', { maxSpeed: 5, accel: 10, maxOmega: 6 });
  assert.ok(A.ok);
  const tr = A.track[0].tr;
  let vmax = 0;
  let amax = 0;
  for (let i = 0; i < tr.t.length; i++) {
    vmax = Math.max(vmax, Math.hypot(tr.vx[i], tr.vy[i]));
    if (i) amax = Math.max(amax, Math.abs(Math.hypot(tr.vx[i], tr.vy[i]) - Math.hypot(tr.vx[i - 1], tr.vy[i - 1])) / (tr.t[i] - tr.t[i - 1]));
  }
  assert.ok(vmax <= 3.001, `speed ${vmax}`);
  assert.ok(amax <= 3.3, `accel ${amax}`);
  const end = poseAt(A, 999);
  assert.ok(Math.hypot(end.x - (4.5 - F.FIELD.halfL), end.y - (3.2 - F.FIELD.halfW)) < 1e-6);
  assert.ok(Math.abs(end.th - Math.PI / 2) < 1e-6);
  assert.deepEqual(A.warnings, ['no sim action for: Mystery (ignored)']);
  assert.ok(A.cmds.some((c) => c.name === 'IntakeGround' && c.t0 === 0) && A.cmds.some((c) => c.name === 'ElevatorL1' && c.t0 > 0.5));
});

test('RED runs the mirror image of the blue-authored route', () => {
  const { route } = importPathPlanner([P1, auto]);
  const b = compileAuto(route, 'blue', {});
  const r = compileAuto(route, 'red', {});
  const [pb, pr] = [poseAt(b, 2), poseAt(r, 2)];
  assert.ok(Math.abs(pb.x + pr.x) < 1e-9 && Math.abs(pb.y - pr.y) < 1e-9);
  assert.ok(Math.abs(Math.sin(pb.th) - Math.sin(pr.th)) < 1e-9);
  assert.ok(Math.abs(Math.cos(pb.th) + Math.cos(pr.th)) < 1e-9);
});

test('a centre-origin route is detected', () => {
  const { route } = importPathPlanner([
    path('C', [
      [-7.5, 0.9, null, null, -6, 0.9],
      [-4, 0, -5, 0, null, null],
    ]),
  ]);
  assert.equal(route.origin, 'center');
  const A = compileAuto(route, 'blue', {});
  assert.ok(Math.abs(A.start.x + 7.5) < 1e-6);
});

test('hostile routes are cut down', () => {
  assert.equal(sanitizeRoute({ tree: { k: 'bogus' } }), null);
  const wp = Array.from({ length: 500 }, (_, i) => [i, NaN, null, null, null, null]);
  const r = sanitizeRoute({ name: '<script>alert(1)</script>'.repeat(10), tree: { k: 'path', p: 'p' }, paths: { p: { w: wp, mv: 1e9 } } });
  assert.equal(r.paths.p.w.length, 40);
  assert.ok(r.paths.p.mv <= 12 && r.name.length <= 40 && !r.name.includes('<'));
  assert.throws(() => parsePath({ waypoints: [] }));
});

test('in a match, the robot drives its auto on its own, ignoring the driver, then gets control back', () => {
  const { route } = importPathPlanner([P1, auto]);
  const m = new Match({ slots: [{ id: 'blue2', alliance: 'blue', station: 2, robot: 'team', auto: route }], preload: 0 });
  const r = m.robots[0];
  assert.ok(m.roster()[0].auto);
  assert.ok(Math.hypot(r.x + F.FIELD.halfL - S[0], r.y + F.FIELD.halfW - S[1]) < 1e-6, 'starts on the path start');
  while (m.phase !== 'auto') m.step();
  for (let i = 0; i < 60 * 14; i++) {
    m.setInput('blue2', { mx: -1, my: 0, rot: 0 }); // the driver tries to drive away; AUTO ignores that
    m.step(TICK);
  }
  const goal = { x: 4.5 - F.FIELD.halfL, y: 3.2 - F.FIELD.halfW };
  assert.ok(Math.hypot(r.x - goal.x, r.y - goal.y) < 0.15, `ended ${r.x.toFixed(2)},${r.y.toFixed(2)}`);
  assert.ok(Math.abs(Math.sin(r.th - Math.PI / 2)) < 0.1);
  while (m.phase === 'auto') m.step(TICK);
  m.setInput('blue2', { mx: 0, my: 1, rot: 0 });
  for (let i = 0; i < 30; i++) m.step(TICK);
  assert.ok(r.vy > 0.5, 'driver has control in TELEOP');
});

test('a red robot runs the mirrored route', () => {
  const { route } = importPathPlanner([P1, auto]);
  const m = new Match({ slots: [{ id: 'red2', alliance: 'red', station: 2, robot: 'team', auto: route }], preload: 0 });
  while (m.phase !== 'teleop') m.step(TICK);
  const r = m.robots[0];
  assert.ok(Math.hypot(r.x - (F.FIELD.halfL - 4.5), r.y - (3.2 - F.FIELD.halfW)) < 0.2, `ended ${r.x.toFixed(2)},${r.y.toFixed(2)}`);
});
