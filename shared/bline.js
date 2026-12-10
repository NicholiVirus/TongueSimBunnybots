// BLine autos (Team 611's path library): paths are ordered lists of TRANSLATION targets (with a handoff radius)
// and ROTATION targets (placed at a t-ratio along a segment). The follower drives straight at the current
// translation target with a speed profiled on the distance left along the whole path, hands off to the next
// target once inside its radius, and turns toward the rotation target that applies at its progress.
// A ROUTINE strings paths, named commands and waits together (sequence / parallel / race / deadline).
//
// Conventions (as in 611's code): field metres, origin at the BLUE driver-station corner (blue wall, +x toward
// red, +y toward the scoring table), headings in degrees CCW, authored for BLUE; RED runs the MIRROR image
// (x -> -x, heading -> 180° - heading). Used by the server, the browser sim and the tests.

import * as F from './field.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

// 611's deploy/autos/config.json
export const DEFAULTS = { maxVel: 4.5, maxAcc: 12, maxOmegaDeg: 720, maxAlphaDeg: 1500, endTol: 0.1, endRotTolDeg: 5, handoff: 0.45 };
export const LIMITS = { depth: 8, nodes: 200, paths: 24, elements: 60, name: 40 };
const PID = { kT: 2.0, kR: 5.0 }; // 611's translation / rotation P gains

// ------------------------------------------------------------------ named commands -> sim actions
// Each runs until its job is done (or it times out), like the robot code's commands.
//  inp: inputs held while it runs; until(r, s): finished; max: timeout (s); min: shortest run (s)
const held = (r) => r.held.length;
const cmd = (inp, until, max, min = 0.15) => ({ inp, until, max, min });
const gotPiece = (r, s) => held(r) > s.held0 || held(r) >= F.MAX_HELD;
const lostPiece = (r, s) => held(r) < s.held0 || held(r) === 0;
const elevAt = (sp) => (r) => r.elevTarget === sp && Math.abs(r.elev - (r.cfg.elevator.setpoints[sp] ?? r.elev)) < 0.03;
export const NAMED = {
  // Saxon Robotics (611) NamedCommands
  scorepantry: cmd({ align: true, score: true }, lostPiece, 3),
  scorel1: cmd({ align: true, sp: 'l1', score: true }, lostPiece, 3.5),
  scorel2: cmd({ align: true, sp: 'l2', score: true }, lostPiece, 3.5),
  scorel3: cmd({ align: true, sp: 'l3', score: true }, lostPiece, 4),
  scoreoven: cmd({ align: true, score: true }, (r) => held(r) === 0, 4),
  intakeramp: cmd({ align: true, sp: 'l1' }, gotPiece, 4),
  intakeground: cmd({ intake: true }, gotPiece, 4),
  elevatorstow: cmd({ sp: 'stow' }, elevAt('stow'), 1.5, 0),
  elevatorramp: cmd({ sp: 'stow' }, elevAt('stow'), 1.5, 0),
  elevatorl1: cmd({ sp: 'l1' }, elevAt('l1'), 1.5, 0),
  elevatorl2: cmd({ sp: 'l2' }, elevAt('l2'), 1.5, 0),
  elevatorl3: cmd({ sp: 'l3' }, elevAt('l3'), 2, 0),
  // 526 (slapdown / beltdexer / gtake)
  slapdownintake: cmd({ intake: true }, gotPiece, 2.5),
  slapdownouttake: cmd({ score: true }, lostPiece, 2),
  beltdexerintake: cmd({ align: true, sp: 'stow' }, gotPiece, 4),
  beltdexerouttake: cmd({ align: true, score: true }, lostPiece, 3),
  stow: cmd({ sp: 'stow' }, elevAt('stow'), 1.5, 0),
  l1: cmd({ sp: 'l1' }, elevAt('l1'), 1.5, 0),
  gtake: cmd({ sp: 'oven' }, elevAt('oven'), 1.5, 0),
  humanplayer: cmd({ align: true, sp: 'stow' }, gotPiece, 4),
  // 526's Autos.java (slapdown.groundCommand / l1Command / rollerOutakeCommand, beltDexer.runDexer)
  ground: cmd({ intake: true }, gotPiece, 15),
  rundexer: cmd({ align: true, sp: 'oven', score: true }, (r) => held(r) === 0, 5),
  rollerouttake: cmd({ align: true, sp: 'l1', score: true }, (r) => held(r) === 0, 5),
  rolleroutake: cmd({ align: true, sp: 'l1', score: true }, (r) => held(r) === 0, 5),
  // generic
  intake: cmd({ intake: true }, gotPiece, 2.5),
  align: cmd({ align: true }, () => false, 1.5, 1.5),
  score: cmd({ score: true }, lostPiece, 1),
  eject: cmd({ eject: true }, lostPiece, 0.5),
  oven: cmd({ align: true, score: true }, (r) => held(r) === 0, 4),
};
// what the auto builder offers (display names)
export const COMMAND_LIST = [
  ['IntakeGround', 'Ground intake until it has a piece'],
  ['ScoreL1', 'Align to the pantry, L1, score'],
  ['ScoreL2', 'Align to the pantry, L2, score'],
  ['ScoreL3', 'Align to the pantry, L3, score'],
  ['ScorePantry', 'Align to the pantry and score at the current height'],
  ['ScoreOven', 'Align to the oven and empty into it'],
  ['IntakeRamp', 'Align to the ramp, take a cake'],
  ['HumanPlayer', 'Line up at the depot / ramp until loaded'],
  ['ElevatorStow', 'Elevator / intake to stow'],
  ['ElevatorL1', 'Elevator to L1'],
  ['ElevatorL2', 'Elevator to L2'],
  ['ElevatorL3', 'Elevator to L3'],
  ['Ground', '526: slapdown down, intake until it has a piece'],
  ['RunDexer', '526: run the beltdexer into the oven'],
  ['RollerOuttake', '526: roll pieces out onto the shelf'],
  ['L1', '526: slapdown to the LEVEL 1 pose'],
  ['Gtake', '526: gtake hand-off pose'],
  ['Eject', 'Drop a piece'],
];
export const normName = (n) =>
  String(n || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

// ------------------------------------------------------------------ BLine path JSON
// Accepts BLine's file format ("path_elements" of translation / rotation / waypoint elements) and returns the
// sim's compact form: { e: [[kind, ...]], v, a, w } with kinds
//   ['t', x, y, handoffRadius, maxVel|0]   ['r', headingDeg, tRatio]
// A rotation sits on the segment that ENDS at the next translation, at t-ratio along it (a waypoint's rotation
// is stored just before its translation with t = 1: reached at that point). Velocity constraints are ranges of
// translation ordinals ("start_ordinal".."end_ordinal"): the limit while driving TO those targets.
const num = (v, d = 0) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
export function parseBLinePath(json, name = 'path') {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const els = j?.path_elements || j?.pathElements || j?.elements;
  if (!Array.isArray(els)) throw new Error(`${name}: not a BLine path (no path_elements)`);
  const e = [];
  const tr = (o) => {
    const x = num(o.x_meters ?? o.x ?? o.translation?.x);
    const y = num(o.y_meters ?? o.y ?? o.translation?.y);
    e.push(['t', x, y, num(o.intermediate_handoff_radius_meters ?? o.handoff_radius_meters ?? o.handoffRadius, DEFAULTS.handoff), 0]);
  };
  const ro = (o, defT = 0.5) => {
    const d = o.rotation_radians !== undefined ? deg(num(o.rotation_radians)) : num(o.rotation_degrees ?? o.rotationDegrees ?? o.degrees ?? o.rotation);
    e.push(['r', d, clamp(num(o.t_ratio ?? o.tRatio, defT), 0, 1)]);
  };
  for (const el of els) {
    const type = String(el.type || '').toLowerCase();
    if (type === 'translation' || type === 'translation_target') tr(el);
    else if (type === 'rotation' || type === 'rotation_target') ro(el);
    else if (type === 'waypoint') {
      if (el.rotation_target) ro(el.rotation_target, 1);
      tr(el.translation_target || el);
    }
  }
  if (!e.some((k) => k[0] === 't')) throw new Error(`${name}: no translation targets`);
  const c = j.default_global_constraints || j.constraints || {};
  const ranges = (v) => (Array.isArray(v) ? v.filter((x) => num(x?.value, 0) > 0) : num(v, 0) > 0 ? [{ value: num(v) }] : []);
  const global = (v, d) => {
    const r = ranges(v).filter((x) => x.start_ordinal === undefined);
    return r.length ? num(r[0].value) : d;
  };
  // per-target velocity limits
  const tIdx = e.filter((k) => k[0] === 't');
  for (const rg of ranges(c.max_velocity_meters_per_sec)) {
    if (rg.start_ordinal === undefined) continue;
    for (let i = Math.max(0, num(rg.start_ordinal)); i <= Math.min(tIdx.length - 1, num(rg.end_ordinal, rg.start_ordinal)); i++) tIdx[i][4] = num(rg.value);
  }
  const firstAny = (v, d) => (ranges(v).length ? num(ranges(v)[0].value) : d);
  return {
    e,
    v: global(c.max_velocity_meters_per_sec, DEFAULTS.maxVel),
    a: firstAny(c.max_acceleration_meters_per_sec2, DEFAULTS.maxAcc),
    w: firstAny(c.max_velocity_deg_per_sec, DEFAULTS.maxOmegaDeg),
  };
}

// sim path -> BLine JSON (for export from the auto builder)
export function toBLineJSON(p) {
  return {
    path_elements: p.e.map((k) =>
      k[0] === 't'
        ? { type: 'translation', x_meters: +k[1].toFixed(3), y_meters: +k[2].toFixed(3), intermediate_handoff_radius_meters: +k[3].toFixed(3) }
        : { type: 'rotation', rotation_radians: +rad(k[1]).toFixed(4), t_ratio: +k[2].toFixed(3), profiled_rotation: true },
    ),
    tank_drive_direction: 'forward',
    constraints: {
      max_velocity_meters_per_sec: [{ value: p.v }, ...p.e.filter((k) => k[0] === 't').flatMap((k, i) => (k[4] > 0 ? [{ value: k[4], start_ordinal: i, end_ordinal: i }] : []))],
      max_acceleration_meters_per_sec2: p.a,
      max_velocity_deg_per_sec: p.w,
    },
  };
}

// PathPlanner-style .auto command trees (611 sequences its BLine paths with these) -> routine tree.
// A named command that matches a path name runs that path; "<name>ResetPose" is dropped (you start there).
export function parseRoutine(json, pathNames = [], warnings = []) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  if (j?.tree) return j.tree; // the sim's own routine format
  const root = j?.command || (Array.isArray(j?.commands) ? { type: 'sequential', data: { commands: j.commands } } : null);
  if (!root) throw new Error('not a routine (.auto) file');
  const paths = new Map(pathNames.map((p) => [normName(p.replace(/^s_/, '')), p]));
  const G = { sequential: 'seq', parallel: 'par', race: 'race', deadline: 'dl' };
  const conv = (n, depth) => {
    if (!n || depth > LIMITS.depth) return null;
    const d = n.data || {};
    if (G[n.type]) return { k: G[n.type], c: (d.commands || []).map((c) => conv(c, depth + 1)).filter(Boolean) };
    if (n.type === 'wait') return { k: 'wait', s: Math.max(0, num(d.waitTime)) };
    if (n.type === 'named' && d.name) {
      const nm = normName(d.name);
      if (nm.endsWith('resetpose')) return null;
      if (paths.has(nm)) return { k: 'path', p: paths.get(nm) };
      return { k: 'cmd', n: String(d.name) };
    }
    if (n.type === 'path' && d.pathName) return { k: 'path', p: String(d.pathName) };
    warnings.push(`'${n.type}' steps aren't supported — skipped`);
    return null;
  };
  return conv(root, 0) || { k: 'seq', c: [] };
}

// ------------------------------------------------------------------ validating untrusted routines
export function sanitizeRoutine(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const f = (v, lim = 100) => (Number.isFinite(v) ? clamp(v, -lim, lim) : 0);
  const nm = (s) =>
    String(s ?? '')
      .replace(/[^\w .,\-()+]/g, '')
      .slice(0, LIMITS.name);
  let count = 0;
  const node = (n, depth) => {
    if (!n || typeof n !== 'object' || depth > LIMITS.depth || ++count > LIMITS.nodes) return null;
    if (['seq', 'par', 'race', 'dl'].includes(n.k)) return { k: n.k, c: (Array.isArray(n.c) ? n.c : []).map((c) => node(c, depth + 1)).filter(Boolean) };
    if (n.k === 'path') return { k: 'path', p: nm(n.p) };
    if (n.k === 'cmd') return { k: 'cmd', n: nm(n.n) };
    if (n.k === 'wait') return { k: 'wait', s: clamp(f(n.s), 0, 15) };
    return null;
  };
  const tree = node(raw.tree, 0);
  if (!tree) return null;
  const paths = {};
  for (const [k, p] of Object.entries(raw.paths || {}).slice(0, LIMITS.paths)) {
    if (!Array.isArray(p?.e)) continue;
    const e = p.e
      .slice(0, LIMITS.elements)
      .map((x) => (x?.[0] === 't' ? ['t', f(x[1], 30), f(x[2], 30), clamp(f(x[3]), 0.02, 3), clamp(f(x[4]), 0, 8)] : x?.[0] === 'r' ? ['r', f(x[1], 3600), clamp(f(x[2]), 0, 1)] : null))
      .filter(Boolean);
    if (!e.some((x) => x[0] === 't')) continue;
    paths[nm(k)] = { e, v: clamp(f(p.v), 0.2, 8) || DEFAULTS.maxVel, a: clamp(f(p.a), 0.5, 30) || DEFAULTS.maxAcc, w: clamp(f(p.w), 30, 1440) || DEFAULTS.maxOmegaDeg };
  }
  const out = { v: 2, name: nm(raw.name) || 'Auto', tree, paths };
  if (['trader2', 'split', 'claw2'].includes(raw.load)) out.load = raw.load; // 611's preload placement
  return out;
}

// ------------------------------------------------------------------ compiling for one robot
// authored (blue, corner origin) -> field frame for `alliance`
export function toField(alliance) {
  const red = alliance === 'red';
  return (x, y, thDeg) => {
    const fx = x - F.FIELD.halfL;
    const fy = y - F.FIELD.halfW;
    const th = rad(thDeg);
    return red ? [-fx, fy, wrap(Math.PI - th)] : [fx, fy, wrap(th)];
  };
}

// A path in field coordinates: translation targets, and rotation targets placed by "position" along the path
// (segment j runs from target j-1 — or wherever the robot starts — to target j; position = j - 1 + t).
function fieldPath(p, xf) {
  const pts = [];
  const rots = [];
  let pend = [];
  for (const k of p.e) {
    if (k[0] === 't') {
      const [x, y] = xf(k[1], k[2], 0);
      pts.push({ x, y, r: k[3], v: k[4] || 0 });
      for (const q of pend) rots.push({ th: q.th, pos: pts.length - 2 + q.t });
      pend = [];
    } else pend.push({ th: xf(0, 0, k[1])[2], t: k[2] });
  }
  for (const q of pend) rots.push({ th: q.th, pos: pts.length - 1 }); // after the last point: at the end
  rots.sort((u, w) => u.pos - w.pos);
  return { pts, rots, startRot: rots.find((q) => q.pos <= 0)?.th };
}

/**
 * Turn a routine into a runnable program for one robot.
 * @returns {{ ok, err?, name, start:{x,y,th}|null, preview:number[][], warnings:string[], estimate:number, routine, alliance, cfg }}
 */
export function compileAuto(rawRoutine, alliance, cfg = {}) {
  const routine = sanitizeRoutine(rawRoutine);
  const out = { ok: false, name: routine?.name || 'Auto', start: null, preview: [], warnings: [], estimate: 0 };
  if (!routine) return { ...out, err: 'Invalid auto' };
  const xf = toField(alliance);
  const unknown = new Set();
  const missing = new Set();
  const paths = {};
  for (const [k, p] of Object.entries(routine.paths)) paths[k] = fieldPath(p, xf);
  // walk the tree: first path's start pose, preview, rough duration
  const vmax = Math.min(DEFAULTS.maxVel, cfg.maxSpeed ?? Infinity);
  const est = (n) => {
    if (n.k === 'wait') return n.s;
    if (n.k === 'cmd') {
      if (!NAMED[normName(n.n)]) unknown.add(n.n);
      return NAMED[normName(n.n)]?.max ? Math.min(1.5, NAMED[normName(n.n)].max) : 0;
    }
    if (n.k === 'path') {
      const fp = paths[n.p];
      if (!fp) {
        missing.add(n.p);
        return 0;
      }
      if (!out.start && fp.pts.length) out.start = { x: fp.pts[0].x, y: fp.pts[0].y, th: fp.startRot ?? fp.rots[0]?.th ?? (alliance === 'red' ? Math.PI : 0) };
      let len = 0;
      for (let i = 0; i < fp.pts.length; i++) {
        out.preview.push([fp.pts[i].x, fp.pts[i].y]);
        if (i) len += Math.hypot(fp.pts[i].x - fp.pts[i - 1].x, fp.pts[i].y - fp.pts[i - 1].y);
      }
      return len / (vmax * 0.7) + 0.5;
    }
    const d = (n.c || []).map(est);
    if (!d.length) return 0;
    return n.k === 'seq' ? d.reduce((a, b) => a + b, 0) : n.k === 'par' ? Math.max(...d) : n.k === 'race' ? Math.min(...d) : d[0];
  };
  out.estimate = est(routine.tree);
  if (missing.size) out.warnings.push(`missing path${missing.size > 1 ? 's' : ''}: ${[...missing].join(', ')}`);
  if (unknown.size) out.warnings.push(`no sim action for: ${[...unknown].join(', ')} (skipped)`);
  if (out.estimate > F.TIMING.auto + 0.05) out.warnings.push(`about ${out.estimate.toFixed(1)} s long — AUTO lasts ${F.TIMING.auto} s`);
  Object.assign(out, { ok: true, routine, paths, alliance, cfg });
  return out;
}

// ------------------------------------------------------------------ running it (one per robot, deterministic)
export function startAuto(A) {
  return { A, root: makeRunner(A, A.routine.tree), t: 0, endTol: DEFAULTS.endTol, endRotTolDeg: DEFAULTS.endRotTolDeg };
}

function makeRunner(A, n) {
  if (n.k === 'seq') return { n, kids: n.c.map((c) => makeRunner(A, c)), i: 0 };
  if (['par', 'race', 'dl'].includes(n.k)) return { n, kids: n.c.map((c) => makeRunner(A, c)) };
  return { n };
}

// Advance the routine one tick and return the driver inputs for it.
export function autoInput(R, r, dt = 1 / 60) {
  const inp = { mx: 0, my: 0, rot: 0, intake: false, score: false, eject: false, align: false, tongue: false, sp: null, autoStow: true, pl: null };
  R.t += dt;
  if (R.root && !R.root.done) step(R, R.root, r, dt, inp);
  if (!inp._drive && R.hold) holdPose(R.hold, r, inp); // nothing driving: keep the last pose
  delete inp._drive;
  return inp;
}

function step(R, u, r, dt, inp) {
  const n = u.n;
  if (u.done) return;
  if (n.k === 'seq') {
    while (u.i < u.kids.length) {
      step(R, u.kids[u.i], r, dt, inp);
      if (!u.kids[u.i].done) return;
      u.i++;
      dt = 0; // the next step starts this same tick
    }
    u.done = true;
    return;
  }
  if (n.k === 'par' || n.k === 'race' || n.k === 'dl') {
    for (const k of u.kids) step(R, k, r, dt, inp);
    const done = u.kids.map((k) => !!k.done);
    u.done = !done.length || (n.k === 'par' ? done.every(Boolean) : n.k === 'race' ? done.some(Boolean) : done[0]);
    if (u.done) for (const k of u.kids) k.done = true; // the others are interrupted
    return;
  }
  u.t = (u.t || 0) + dt;
  if (n.k === 'wait') {
    if (u.t >= n.s) u.done = true;
    return;
  }
  if (n.k === 'cmd') {
    const c = NAMED[normName(n.n)];
    if (!c) return void (u.done = true);
    if (u.held0 === undefined) u.held0 = r.held.length;
    for (const [k, v] of Object.entries(c.inp)) if (v) inp[k] = v;
    if (c.inp.align) inp._drive = true; // auto-align steers
    if ((u.t >= c.min && c.until(r, u)) || u.t >= c.max) u.done = true;
    return;
  }
  if (n.k === 'path') {
    const fp = R.A.paths[n.p];
    if (!fp || !fp.pts.length) return void (u.done = true);
    followPath(R, u, fp, R.A.routine.paths[n.p], r, dt, inp);
  }
}

// BLine's follower: chase the current translation target, hand off inside its radius; speed profiled on the
// distance left (and slowing ahead of lower per-target limits); heading profiled toward the NEXT rotation target.
function followPath(R, u, fp, p, r, dt, inp) {
  const c = r.cfg;
  const amax = Math.min(p.a, c.accel * 0.9);
  const wmax = Math.min(rad(p.w), c.maxOmega);
  const pts = fp.pts;
  if (u.seg === undefined) {
    u.seg = 0;
    u.from = { x: r.x, y: r.y };
    u.th = r.th; // profiled rotation setpoint
    u.thGoal = r.th;
  }
  let tgt = pts[u.seg];
  // hand off to the next target inside the radius (never off the last one)
  while (u.seg < pts.length - 1 && Math.hypot(tgt.x - r.x, tgt.y - r.y) <= tgt.r) {
    u.from = { x: tgt.x, y: tgt.y };
    u.seg++;
    tgt = pts[u.seg];
  }
  const d = Math.hypot(tgt.x - r.x, tgt.y - r.y) || 1e-9;
  const last = u.seg === pts.length - 1;
  const lim = (q) => Math.min(q.v > 0 ? q.v : p.v, c.maxSpeed);
  // speed: this target's limit; brake for the end of the path and for slower targets further on
  let speed = lim(tgt);
  let ahead = d;
  for (let i = u.seg + 1; i < pts.length; i++) {
    speed = Math.min(speed, Math.sqrt(lim(pts[i]) ** 2 + 2 * amax * ahead));
    ahead += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  speed = Math.min(speed, Math.sqrt(2 * amax * ahead));
  if (last) speed = Math.min(speed, PID.kT * d + (d > R.endTol ? 0.05 : 0));
  const vx = ((tgt.x - r.x) / d) * speed;
  const vy = ((tgt.y - r.y) / d) * speed;
  // rotation goal: the next rotation target ahead of the robot's position along the path
  const segLen = Math.hypot(tgt.x - u.from.x, tgt.y - u.from.y);
  const prog = segLen > 1e-6 ? clamp(1 - d / segLen, 0, 1) : 1;
  const pos = u.seg - 1 + prog;
  const next = fp.rots.find((q) => q.pos > pos + 1e-6) || fp.rots[fp.rots.length - 1];
  if (next) u.thGoal = next.th;
  const stepTh = clamp(wrap(u.thGoal - u.th), -wmax * dt, wmax * dt);
  u.th = wrap(u.th + stepTh);
  const w = clamp(PID.kR * wrap(u.th - r.th) + stepTh / Math.max(dt, 1e-6), -wmax, wmax);
  inp.mx = clamp(vx / c.maxSpeed, -1, 1);
  inp.my = clamp(vy / c.maxSpeed, -1, 1);
  inp.rot = clamp(w / c.maxOmega, -1, 1);
  inp._drive = true;
  u.t2 = (u.t2 || 0) + dt;
  const atEnd = last && d <= R.endTol && Math.abs(wrap(u.thGoal - r.th)) <= rad(R.endRotTolDeg);
  if (atEnd || u.t2 > 8) {
    u.done = true;
    R.hold = { x: tgt.x, y: tgt.y, th: u.thGoal };
  }
}

function holdPose(h, r, inp) {
  const c = r.cfg;
  inp.mx = clamp((PID.kT * (h.x - r.x)) / c.maxSpeed, -1, 1);
  inp.my = clamp((PID.kT * (h.y - r.y)) / c.maxSpeed, -1, 1);
  inp.rot = clamp((PID.kR * wrap(h.th - r.th)) / c.maxOmega, -1, 1);
}
