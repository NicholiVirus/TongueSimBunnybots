// Sessions feed the renderer/HUD with interpolated match state.
//   LocalSession — runs the shared Match in the browser (offline practice).
//   NetSession   — talks to the server; predicts your own drivetrain, interpolates the rest.

import { Match, TICK, driveStep, collideRobotStatic, assistInput, obbOverlap, rampPick, setupMove, applyPlacement } from '/shared/sim.js';
import { Bot } from '/shared/bot.js';
import { getRobotConfig, randomMods, pushForce } from '/shared/robots.js';

const lerp = (a, b, t) => a + (b - a) * t;
const lerpAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

function robotFromArr(e) {
  return {
    id: e[0],
    x: e[1],
    y: e[2],
    th: e[3],
    elev: e[4],
    held: e[5],
    flags: e[6],
    vx: e[7],
    vy: e[8],
    w: e[9],
    ack: e[10],
    elevTarget: e[11],
    rampWait: e[12] || 0,
    rampReq: e[13] || 0,
    arm: e[14] || 0,
  };
}
function pieceFromArr(e) {
  return { id: e[0], type: e[1] === 'k' ? 'cake' : 'carrot', st: e[2], x: e[3], y: e[4], z: e[5], th: e[6], roll: e[7] };
}

class Interp {
  constructor() {
    this.buf = [];
  }
  push(s) {
    this.buf.push(s);
    while (this.buf.length > 40) this.buf.shift();
  }
  get latest() {
    return this.buf[this.buf.length - 1];
  }
  sample(tk, maxExtrap = 0) {
    const b = this.buf;
    if (!b.length) return null;
    const last = b[b.length - 1];
    // late packet: briefly extrapolate robots with their velocity instead of freezing them
    if (maxExtrap > 0 && tk > last.tk) {
      const dt = Math.min(tk - last.tk, maxExtrap) / 60;
      const v = this.sample(last.tk);
      for (const r of v.robots.values()) {
        r.x += (r.vx || 0) * dt;
        r.y += (r.vy || 0) * dt;
        r.th += (r.w || 0) * dt;
      }
      return v;
    }
    let i = b.length - 1;
    while (i > 0 && b[i - 1].tk > tk) i--;
    const s1 = b[i];
    const s0 = i > 0 ? b[i - 1] : s1;
    const t = s1.tk === s0.tk ? 1 : Math.max(0, Math.min(1, (tk - s0.tk) / (s1.tk - s0.tk)));
    const robots = new Map();
    const r0 = new Map(s0.r.map((e) => [e[0], e]));
    for (const e of s1.r) {
      const a = r0.get(e[0]) || e;
      const r = robotFromArr(t > 0.5 ? e : a);
      r.x = lerp(a[1], e[1], t);
      r.y = lerp(a[2], e[2], t);
      r.th = lerpAngle(a[3], e[3], t);
      r.elev = lerp(a[4], e[4], t);
      r.arm = lerp(a[14] || 0, e[14] || 0, t);
      robots.set(e[0], r);
    }
    const p0 = new Map(s0.p.map((e) => [e[0], e]));
    const pieces = [];
    for (const e of s1.p) {
      const a = p0.get(e[0]);
      const p = pieceFromArr(e);
      if (a) {
        p.x = lerp(a[3], e[3], t);
        p.y = lerp(a[4], e[4], t);
        p.z = lerp(a[5], e[5], t);
        p.th = lerpAngle(a[6], e[6], t);
        p.roll = lerp(a[7], e[7], t);
      }
      pieces.push(p);
    }
    return { robots, pieces, snap: s1 };
  }
}

const toSimInput = (i) => ({
  seq: i.seq,
  mx: i.mx,
  my: i.my,
  rot: i.rot,
  intake: !!i.in,
  score: !!i.sc,
  eject: !!i.ej,
  align: !!i.al,
  tongue: !!i.tg,
  sp: i.sp || null,
  autoStow: i.as !== false,
  pl: i.pl || null,
});

// ------------------------------------------------------------------ offline
export class LocalSession {
  constructor({
    alliance = 'red',
    station = 2,
    robot = 'team',
    mods,
    name = 'You',
    team = '',
    allies = 2,
    opps = 3,
    skill = 0.85,
    autoRamp = false,
    officialRules = false,
    setup = false,
    load,
    pose,
    bots,
    auto,
  }) {
    this.opts = { alliance, station, robot, mods, name, team, allies, opps, skill, autoRamp, officialRules, setup, load, pose, bots, auto };
    this.local = true;
    this.reset();
  }

  reset() {
    const { alliance, station, robot, mods, name, team, allies, opps, skill } = this.opts;
    const other = alliance === 'red' ? 'blue' : 'red';
    const slots = [{ id: `${alliance}${station}`, alliance, station, robot, mods, name, team, load: this.opts.load, pose: this.opts.pose, auto: this.opts.auto }];
    const pool = ['kitbot', 'speedy', 'tank'];
    const allyStations = [1, 2, 3].filter((s) => s !== station).slice(0, allies);
    // per-bot robot + mechanisms from the practice menu; anything unset gets a random build (kept across restarts)
    const bots = (this.opts.bots ??= { ally: [], opp: [] });
    const cfg = (list, i, robot) => (list[i] ??= { robot, mods: randomMods() });
    allyStations.forEach((s, i) => {
      const c = cfg(bots.ally, i, pool[(i + 1) % 3]);
      slots.push({ id: `${alliance}${s}`, alliance, station: s, robot: c.robot, mods: c.mods, name: `Bot ${s}`, team: String(100 + s), bot: true });
    });
    [2, 1, 3].slice(0, opps).forEach((s, i) => {
      const c = cfg(bots.opp, i, pool[i % 3]);
      slots.push({ id: `${other}${s}`, alliance: other, station: s, robot: c.robot, mods: c.mods, name: `Bot ${s}`, team: String(900 + s), bot: true });
    });
    this.you = slots[0].id;
    this.match = new Match({ slots, autoRamp: this.opts.autoRamp, officialRules: this.opts.officialRules, setup: this.opts.setup });
    this.bots = slots.filter((s) => s.bot).map((s) => new Bot(s.id, { skill }));
    this.match.bots = this.bots;
    this.roster = this.match.roster();
    this.interp = new Interp();
    this.interp.push(this.match.snapshot());
    this.events = [];
  }

  tick(inp) {
    const m = this.match;
    if (m.phase === 'done') return;
    m.setInput(this.you, toSimInput(inp));
    for (const b of this.bots) b.update(m, TICK);
    m.step(TICK);
    this.interp.push(m.snapshot());
    this.events.push(...m.drainEvents());
  }

  // alpha: ticks since the last one was simulated (can be slightly negative or above 1)
  view(_now, alpha) {
    const latest = this.interp.latest;
    const v = this.interp.sample(latest.tk - 1 + Math.max(-2, Math.min(1, alpha)));
    return { ...v, snap: latest };
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  get result() {
    return this.match.phase === 'done' ? { result: this.match.result, score: this.match.score, roster: this.roster } : null;
  }
}

// ------------------------------------------------------------------ online
const MIN_DELAY = 3; // ticks of interpolation delay (adapts upward with network jitter)
const MAX_DELAY = 14;
const MAX_EXTRAP = 6; // ticks (100 ms) of extrapolation when a snapshot is late

export class NetSession {
  constructor(net, start) {
    this.net = net;
    this.local = false;
    this.roster = start.roster;
    this.you = start.you;
    this.me = this.roster.find((r) => r.id === this.you) || null;
    this.role = start.role || 'driver'; // 'op': you run the mechanisms of a robot a teammate drives
    this.cfg = this.me ? getRobotConfig(this.me.robot, this.me.mods) : null;
    this.cfgs = new Map(this.roster.map((r) => [r.id, getRobotConfig(r.robot, r.mods)]));
    this.interp = new Interp();
    this.events = [];
    this.seq = 0;
    this.pending = [];
    this.pred = null;
    this.off = { x: 0, y: 0, th: 0 };
    this.clock = null; // smoothed (server tick - local tick)
    this.jitter = 1; // smoothed |arrival deviation| in ticks
    this.delay = 5;
    this.full = null; // last full snapshot rebuilt from deltas
    if (start.snap) this.onSnap({ s: start.snap, ev: [] });
  }

  // Server sends deltas: rebuild the full snapshot the interpolator expects.
  rebuild(s) {
    const prev = this.full;
    let pieces;
    if (s.kf || !prev) pieces = new Map(s.p.map((e) => [e[0], e]));
    else {
      pieces = new Map(prev.pieces);
      for (const e of s.p) pieces.set(e[0], e);
      for (const id of s.pr || []) pieces.delete(id);
    }
    const full = { ...s, s: s.s ?? prev?.s, inv: s.inv ?? prev?.inv, p: [...pieces.values()], pieces };
    this.full = full;
    return full;
  }

  onSnap(msg) {
    const s = this.rebuild(msg.s);
    if (!s.s) return; // waiting for the first keyframe
    this.interp.push(s);
    if (msg.ev?.length) this.events.push(...msg.ev);
    const localTk = (performance.now() / 1000) * 60;
    const off = s.tk - localTk;
    // first snapshot, or the server clock jumped: resync at once
    if (this.clock === null || Math.abs(off - this.clock) > 30) this.clock = off;
    else {
      const dev = off - this.clock;
      this.jitter += (Math.abs(dev) - this.jitter) * 0.1;
      // follow the clock quickly when packets arrive early (less latency), slowly when late (jitter)
      this.clock += dev * (dev > 0 ? 0.2 : 0.02);
    }
    // server tick at which AUTO starts (robots enable), so prediction switches on at the same moment
    if (s.ph === 'countdown') this.enableAt = s.tk + Math.round((3 - s.pt) * 60);
    // keep enough buffered for the snapshot interval plus typical jitter
    const want = Math.max(MIN_DELAY, Math.min(MAX_DELAY, 2 + this.jitter * 2.5));
    this.delay += (want - this.delay) * 0.05;
    if (this.you) {
      const e = s.r.find((q) => q[0] === this.you);
      if (e) this.reconcile(e, s);
    }
  }

  reconcile(e, s) {
    const base = { cfg: this.cfg, alliance: this.me.alliance, ovenRear: !!(e[6] & 128), x: e[1], y: e[2], th: e[3], elev: e[4], elevTarget: e[11], vx: e[7], vy: e[8], w: e[9] };
    const ack = e[10];
    if (this.mechOnly(s)) {
      // Someone else moves the robot (your teammate drives, or a PathPlanner auto): it's drawn from the smooth
      // interpolated stream like every other robot. Only its ELEVATOR is predicted, from your own buttons that
      // the server can't have applied yet (the server acks the driver's inputs, not yours, so go by time).
      const horizon = performance.now() - (this.net.rtt + (this.delay / 60) * 1000 + 60);
      this.pending = this.pending.filter((p) => p.t > horizon);
      const prev = this.pred;
      if (prev && prev.cfg === base.cfg) {
        // keep our own elevator (it moves every tick in tick()); take the server's target once our presses have
        // reached it, and only jump when we're clearly wrong (e.g. the move was refused)
        const settled = !this.pending.length;
        const agree = base.elevTarget === prev.elevTarget && Math.abs(prev.elev - base.elev) < 0.3;
        if (!settled || agree) {
          base.elev = prev.elev;
          base.elevTarget = settled ? base.elevTarget : prev.elevTarget;
        }
      }
      this.off = { x: 0, y: 0, th: 0 };
      this.pred = base;
      return;
    }
    this.pending = this.pending.filter((p) => p.seq > ack);
    for (const p of this.pending) this.predictStep(base, p.inp, this.enabledFor(p.inp, s, e));
    if (this.pred) {
      const ex = this.pred.x + this.off.x - base.x;
      const ey = this.pred.y + this.off.y - base.y;
      const et = Math.atan2(Math.sin(this.pred.th + this.off.th - base.th), Math.cos(this.pred.th + this.off.th - base.th));
      if (Math.hypot(ex, ey) > 1.0) this.off = { x: 0, y: 0, th: 0 };
      else this.off = { x: ex, y: ey, th: et };
    }
    this.pred = base;
  }

  // Will the server have this robot enabled when this input is applied?
  enabledFor(inp, snap, me) {
    if (snap.ph === 'setup') return 'setup';
    if (me && me[6] & 32) return false; // stunned
    if (snap.ph === 'auto' || snap.ph === 'teleop') return true;
    return snap.ph === 'countdown' && this.enableAt !== undefined && inp.at >= this.enableAt;
  }

  tick(inp) {
    inp.seq = ++this.seq;
    // estimated server tick when this input gets applied: now + one round trip + input buffer
    inp.at = (performance.now() / 1000) * 60 + (this.clock ?? 0) + (this.net.rtt / 1000) * 60 + 2;
    this.net.send({ t: 'in', i: [inp] });
    const latest = this.interp.latest;
    if (this.pred && latest && this.mechOnly(latest)) {
      this.stepElev(this.pred, toSimInput(inp), this.enabledFor(inp, latest, null) === true);
      if (inp.sp) this.pending.push({ t: performance.now(), inp: { sp: inp.sp } });
      if (this.pending.length > 120) this.pending.shift();
    } else if (this.pred && latest) {
      const me = latest.r.find((q) => q[0] === this.you);
      this.predictStep(this.pred, inp, this.enabledFor(inp, latest, me));
      this.pending.push({ seq: inp.seq, inp });
      if (this.pending.length > 120) this.pending.shift();
    }
    const k = Math.exp(-TICK * 9);
    this.off.x *= k;
    this.off.y *= k;
    this.off.th *= k;
  }

  // you don't move this robot right now (operator seat, or your PathPlanner auto is running)
  mechOnly(snap) {
    return this.role === 'op' || (!!this.me?.auto && snap?.ph === 'auto');
  }

  // the elevator part of predictStep
  stepElev(r, si, en) {
    const e = this.cfg.elevator;
    if (en && si.sp && !rampPick(r, si, this.me.alliance) && e.setpoints[si.sp] !== undefined && e.setpoints[si.sp] <= e.max + 1e-6) r.elevTarget = si.sp;
    const target = Math.min(e.max, Math.max(e.min, e.setpoints[r.elevTarget] ?? e.min));
    r.elev += Math.max(-e.speed * TICK, Math.min(e.speed * TICK, target - r.elev));
  }

  // Same drivetrain + elevator model as the server, so your robot (and its elevator) respond instantly.
  predictStep(r, inp, en) {
    const si = toSimInput(inp);
    if (en === 'setup') {
      const others = (this.interp.latest?.r || []).filter((q) => q[0] !== this.you && this.cfgs.has(q[0])).map((q) => ({ x: q[1], y: q[2], th: q[3], cfg: this.cfgs.get(q[0]) }));
      applyPlacement(r, si.pl, others);
      return setupMove(r, si, TICK, others);
    }
    // (1/2/3 while aligned at the ramp ask for cakes instead of moving the elevator)
    this.stepElev(r, si, en);
    driveStep(r, assistInput(r, si, this.me.alliance), TICK, en);
    collideRobotStatic(r);
    this.collideOthers(r);
  }

  // Other robots at their latest server positions: bump off them like the server does (we only move
  // by our mass share), so pushing matches or getting hit doesn't snap your robot back afterwards.
  collideOthers(r) {
    const latest = this.interp.latest;
    if (!latest) return;
    const me = { cx: r.x, cy: r.y, hx: this.cfg.length / 2, hy: this.cfg.width / 2, th: r.th };
    for (const e of latest.r) {
      if (e[0] === this.you) continue;
      const oc = this.cfgs.get(e[0]);
      if (!oc) continue;
      const m = obbOverlap(me, { cx: e[1], cy: e[2], hx: oc.length / 2, hy: oc.width / 2, th: e[3] });
      if (!m) continue;
      const share = pushForce(oc) / (pushForce(oc) + pushForce(this.cfg));
      r.x += m.nx * m.depth * share;
      r.y += m.ny * m.depth * share;
      me.cx = r.x;
      me.cy = r.y;
      const vn = r.vx * m.nx + r.vy * m.ny;
      if (vn < 0) {
        r.vx -= vn * m.nx * share;
        r.vy -= vn * m.ny * share;
      }
    }
  }

  get stats() {
    return { rtt: Math.round(this.net.rtt), delayMs: Math.round((this.delay / 60) * 1000), jitterMs: Math.round((this.jitter / 60) * 1000) };
  }

  // alpha: ticks since your robot's last predicted tick (it's drawn moved on by its velocity for that
  // fraction, so it glides between 60 Hz steps instead of stepping)
  view(now, alpha = 0) {
    const latest = this.interp.latest;
    if (!latest) return null;
    const tk = now * 60 + (this.clock ?? 0) - this.delay;
    this.frames = (this.frames || 0) + 1;
    if (tk > latest.tk) this.lateFrames = (this.lateFrames || 0) + 1; // buffer ran dry (extrapolating)
    const v = this.interp.sample(tk, MAX_EXTRAP);
    if (this.you && this.pred && this.mechOnly(latest)) {
      // smooth interpolated position like the other robots; only the elevator is yours
      const me = v.robots.get(this.you);
      if (me) {
        me.elev = this.pred.elev;
        me.elevTarget = this.pred.elevTarget;
      }
    } else if (this.you && this.pred) {
      const me = v.robots.get(this.you);
      const le = latest.r.find((q) => q[0] === this.you);
      if (me && le) {
        Object.assign(me, robotFromArr(le));
        const dt = Math.max(-1, Math.min(1.5, alpha)) * TICK;
        me.x = this.pred.x + this.pred.vx * dt + this.off.x;
        me.y = this.pred.y + this.pred.vy * dt + this.off.y;
        me.th = this.pred.th + this.pred.w * dt + this.off.th;
        me.vx = this.pred.vx;
        me.vy = this.pred.vy;
        me.w = this.pred.w;
        me.elev = this.pred.elev;
        me.elevTarget = this.pred.elevTarget;
      }
    }
    return { ...v, snap: latest };
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}
