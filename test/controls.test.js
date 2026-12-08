import test from 'node:test';
import assert from 'node:assert/strict';
import { Room, mergeOperator } from '../server/room.js';
import { roleFields, layoutFor, LAYOUTS, BTN } from '../public/js/input.js';

const fake = (id, name) => ({
  id,
  name,
  team: '611',
  robot: 'team',
  mods: null,
  sent: [],
  send(o) {
    this.sent.push(o);
  },
  sendRaw(s) {
    this.sent.push(JSON.parse(s));
  },
});

test('a second player can OPERATE a robot someone else drives, from another connection', () => {
  const room = new Room('ABCD');
  const d = fake('p1', 'Driver');
  const o = fake('p2', 'Op');
  room.add(d);
  room.add(o);
  const seat = room.slotOf('p1');
  room.handle(o, { t: 'slot', slot: seat, role: 'op' });
  assert.equal(room.slots[seat].op, 'p2');
  assert.equal(room.slotOf('p2'), null);
  assert.deepEqual(room.view().slots[seat].op, { pid: 'p2', name: 'Op' });
  assert.ok(!room.view().spectators.some((s) => s.pid === 'p2'));
  // can't operate your own robot, or one that already has an operator
  room.handle(d, { t: 'slot', slot: seat, role: 'op' });
  assert.equal(room.slots[seat].op, 'p2');

  room.handle(d, { t: 'start' });
  room.stop();
  const start = o.sent.find((m) => m.t === 'start');
  assert.equal(start.you, seat);
  assert.equal(start.role, 'op');
  // the driver drives, the operator raises the elevator and runs the intake
  for (let i = 0; i < 4; i++) {
    room.handle(d, { t: 'in', i: [{ seq: i + 1, mx: 1, my: 0, rot: 0 }] });
    room.handle(o, { t: 'in', i: [{ seq: i + 1, mx: -1, my: -1, rot: 1, in: true, sp: 'l2' }] });
  }
  room.tick();
  room.tick();
  room.tick();
  const r = room.match.robotById(seat);
  assert.equal(r.input.mx, 1, "operator's sticks don't drive");
  assert.equal(r.input.rot, 0);
  assert.equal(r.input.intake, true);
  assert.equal(r.input.sp, 'l2');

  // the driver leaves: the operator takes over the whole robot
  room.remove(d);
  assert.equal(room.slots[seat].pid, 'p2');
  assert.equal(room.slots[seat].op, null);
});

test("operator buttons add to the driver's", () => {
  const m = mergeOperator({ mx: 0.5, my: 0, rot: 0.2, intake: false, score: true, eject: false, align: true, tongue: false, sp: null, seq: 7 }, { mx: 1, intake: true, sp: 'l1', seq: 99 });
  assert.equal(m.mx, 0.5);
  assert.equal(m.seq, 7);
  assert.ok(m.intake && m.score && m.align);
  assert.equal(m.sp, 'l1');
});

test('team layouts follow the robot code and split the controls by seat', () => {
  assert.equal(layoutFor('auto', 'team'), '611');
  assert.equal(layoutFor('auto', 'r526'), '526');
  assert.equal(layoutFor('auto', 'kitbot'), 'sim');
  assert.equal(layoutFor('sim', 'r526'), 'sim');
  // 611: driver aligns (A / LB / RB), operator runs the elevator on the D-pad and intakes on RB
  assert.equal(LAYOUTS[611].op[BTN.UP].act, 'sp:l3');
  assert.equal(LAYOUTS[611].op[BTN.RB].act, 'intake');
  assert.equal(LAYOUTS[611].driver[BTN.RB].act, 'align');
  assert.deepEqual([...roleFields('611', 'driver')].sort(), ['al', 'mx', 'my', 'rot']);
  assert.ok(['in', 'sc', 'ej', 'sp'].every((f) => roleFields('611', 'op').has(f)));
  assert.ok(!roleFields('611', 'op').has('mx'));
  // 526 (the team's own bindings): triggers = slapdown in/out, bumpers = beltdexer in/out,
  // B (right) stow, Y (top) L1, X (left) human player, A (bottom) gtake
  const o = LAYOUTS[526].op;
  assert.deepEqual(
    [BTN.LT, BTN.RT, BTN.LB, BTN.RB, BTN.B, BTN.Y, BTN.X, BTN.A].map((b) => o[b].act),
    ['intake', 'score', 'hp', 'score', 'sp:stow', 'sp:l1', 'hp', 'sp:oven'],
  );
  assert.ok(roleFields('526', 'op').has('al') && roleFields('526', 'op').has('sp'));
});

test('the host can restart an online match while it is running', () => {
  const room = new Room('RSTR');
  const h = fake('h1', 'Host');
  const g = fake('g1', 'Guest');
  room.add(h);
  room.add(g);
  room.handle(h, { t: 'start' });
  room.stop();
  for (let i = 0; i < 600; i++) room.tick();
  const old = room.match;
  assert.ok(old.time > 9);
  room.handle(g, { t: 'start' }); // not the host: ignored
  room.stop();
  assert.equal(room.match, old);
  room.handle(h, { t: 'start' });
  room.stop();
  assert.notEqual(room.match, old);
  assert.equal(room.match.time, 0);
  assert.equal(room.phase, 'match');
  assert.equal(g.sent.filter((m) => m.t === 'start').length, 2);
});

test('rooms seat you at your preferred driver station when it is free', () => {
  const room = new Room('DSTN');
  const a = Object.assign(fake('a', 'A'), { station: 3 });
  const b = Object.assign(fake('b', 'B'), { station: 3 });
  const c = Object.assign(fake('c', 'C'), { station: 3 });
  const d = fake('d', 'D');
  for (const p of [a, b, c, d]) room.add(p);
  assert.equal(room.slotOf('a'), 'red3');
  assert.equal(room.slotOf('b'), 'blue3');
  assert.equal(room.slotOf('c'), 'red1'); // both station 3s taken: next free
  assert.equal(room.slotOf('d'), 'blue1');
});
