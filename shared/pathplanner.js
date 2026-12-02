// PathPlanner compatibility: import .auto / .path files, turn them into a timed trajectory + command
// timeline, and follow it in AUTO (shared by the server, the browser sim and the tests).
//
// Conventions (same as PathPlanner):
//  - paths are authored for the BLUE alliance; RED runs the mirror image (x -> -x, heading -> 180° - heading)
//  - field coordinates are metres; by default the origin is the field's bottom-left corner (blue wall, +x toward
//    red, +y toward the table) — routes drawn on a centre-origin field work too (`origin: 'center'`, auto-detected)
//  - headings are degrees, counter-clockwise, 0° = facing +x
// Named commands (PathPlanner's NamedCommands) map onto this sim's driver inputs (see NAMED below).

import * as F from './field.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rad = (d) => (d * Math.PI) / 180;
const DS = 0.04; // trajectory sample spacing (m)
const DEFAULTS = { maxVelocity: 3, maxAcceleration: 3, maxAngularVelocity: 540, maxAngularAcceleration: 720 }; // PathPlanner's defaults

// Limits on what we'll accept over the wire / from a file
export const LIMITS = { depth: 8, nodes: 200, paths: 16, waypoints: 40, markers: 24, rotTargets: 24, zones: 12, name: 40 };

// ------------------------------------------------------------------ named commands -> driver inputs
// Each runs for `dur` seconds (the sim has no robot code to wait on), setting these inputs while it runs.
// Names are matched case-insensitively with punctuation ignored ("Intake_Down" == "intakedown").
const cmd = (dur, inp) => ({ dur, inp });
export const NAMED = {
  // Saxon Robotics' Bunnybots-2026 NamedCommands (RobotContainer.configureAutoCommands)
  scorepantry: cmd(2.2, { align: true, score: true }),
  scorel1: cmd(2.8, { align: true, sp: 'l1', score: true }),
  scorel2: cmd(3.0, { align: true, sp: 'l2', score: true }),
  scorel3: cmd(3.2, { align: true, sp: 'l3', score: true }),
  scoreoven: cmd(2.0, { align: true, score: true }),
  intakeramp: cmd(2.0, { align: true, sp: 'l1' }),
  intakeground: cmd(2.0, { intake: true }),
  elevatorstow: cmd(0.8, { sp: 'stow' }),
  elevatorramp: cmd(0.8, { sp: 'stow' }),
  elevatorl1: cmd(1.0, { sp: 'l1' }),
  elevatorl2: cmd(1.2, { sp: 'l2' }),
  elevatorl3: cmd(1.4, { sp: 'l3' }),
  // generic aliases
  intake: cmd(1.5, { intake: true }),
  groundintake: cmd(1.5, { intake: true }),
  l1: cmd(1.0, { sp: 'l1' }),
  l2: cmd(1.2, { sp: 'l2' }),
  l3: cmd(1.4, { sp: 'l3' }),
  stow: cmd(0.8, { sp: 'stow' }),
  align: cmd(1.5, { align: true }),
  score: cmd(0.6, { score: true }),
  outtake: cmd(0.6, { eject: true }),
  eject: cmd(0.6, { eject: true }),
  ramp1: cmd(0.6, { align: true, sp: 'l1' }),
  ramp2: cmd(0.6, { align: true, sp: 'l2' }),
  ramp3: cmd(0.6, { align: true, sp: 'l3' }),
  oven: cmd(2.0, { align: true, score: true }),
};
export const normName = (n) =>
  String(n || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const lookup = (n) => NAMED[normName(n)] || (/resetpose$/.test(normName(n)) ? cmd(0, {}) : null); // *ResetPose: the sim already starts you on the path's start pose

// ------------------------------------------------------------------ parsing PathPlanner files
const num = (v, d = 0) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const pt = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? [p.x, p.y] : null);

export function parsePath(json, name = 'path') {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  if (!j || !Array.isArray(j.waypoints) || j.waypoints.length < 2) throw new Error(`${name}: needs at least 2 waypoints`);
  const gc = j.globalConstraints && !j.useDefaultConstraints ? j.globalConstraints : DEFAULTS;
  const mv = num(gc.maxVelocity, DEFAULTS.maxVelocity);
  const start = j.idealStartingState || j.previewStartingState || {};
  const wp = j.waypoints.map((w, i) => {
    const a = pt(w.anchor);
    if (!a) throw new Error(`${name}: waypoint ${i + 1} has no anchor`);
    const pc = pt(w.prevControl);
    const nc = pt(w.nextControl);
    return [a[0], a[1], pc ? pc[0] : null, pc ? pc[1] : null, nc ? nc[0] : null, nc ? nc[1] : null];
  });
  const markers = [];
  for (const m of j.eventMarkers || []) {
    for (const n of namedIn(m.command)) markers.push([num(m.waypointRelativePos ?? m.position), n, m.endWaypointRelativePos == null ? null : num(m.endWaypointRelativePos)]);
  }
  for (const m of j.markers || []) for (const n of m.names || []) markers.push([num(m.position), n, null]); // 2023 format
  return {
    w: wp,
    mv: mv > 0 ? mv : DEFAULTS.maxVelocity,
    ma: Math.max(0.1, num(gc.maxAcceleration, DEFAULTS.maxAcceleration)),
    mw: Math.max(10, num(gc.maxAngularVelocity, DEFAULTS.maxAngularVelocity)),
    s: [Math.max(0, num(start.velocity)), num(start.rotation)],
    e: [Math.max(0, num(j.goalEndState?.velocity)), num(j.goalEndState?.rotation)],
    rt: (j.rotationTargets || []).map((r) => [num(r.waypointRelativePos), num(r.rotationDegrees ?? r.rotation)]),
    mk: markers,
    cz: (j.constraintZones || [])
      .filter((z) => z.constraints && !z.constraints.unlimited && num(z.constraints.maxVelocity, 0) > 0)
      .map((z) => [num(z.minWaypointRelativePos), num(z.maxWaypointRelativePos), num(z.constraints.maxVelocity)]),
  };
}

// every named command inside a (possibly grouped) command node
function namedIn(node, out = [], depth = 0) {
  if (!node || depth > LIMITS.depth) return out;
  if (node.type === 'named' && node.data?.name) out.push(String(node.data.name));
  for (const c of node.data?.commands || []) namedIn(c, out, depth + 1);
  return out;
}

const GROUPS = { sequential: 'seq', parallel: 'par', race: 'race', deadline: 'dl' };

export function parseAuto(json, warnings = []) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const root = j?.command || (Array.isArray(j?.commands) ? { type: 'sequential', data: { commands: j.commands } } : null);
  if (!root) throw new Error('not a PathPlanner .auto file (no command tree)');
  const conv = (n, depth) => {
    if (!n || depth > LIMITS.depth) return null;
    const d = n.data || {};
    if (GROUPS[n.type]) return { k: GROUPS[n.type], c: (d.commands || []).map((c) => conv(c, depth + 1)).filter(Boolean) };
    if (n.type === 'path') return d.pathName ? { k: 'path', p: String(d.pathName) } : null;
    if (n.type === 'named') return d.name ? { k: 'cmd', n: String(d.name) } : null;
    if (n.type === 'wait') return { k: 'wait', s: Math.max(0, num(d.waitTime)) };
    warnings.push(`'${n.type}' commands aren't supported — skipped`);
    return null;
  };
  return conv(root, 0) || { k: 'seq', c: [] };
}

// Bundle uploaded files into one route. files: [{ name, text }]; `which` picks the .auto (default: the first one).
// Returns { autos: [names], route } — route is the JSON we send to the server / feed to compileAuto.
export function importPathPlanner(files, which) {
  const paths = {};
  const autos = {};
  const warnings = [];
  for (const f of files) {
    const base = String(f.name || '')
      .split(/[\\/]/)
      .pop();
    const stem = base.replace(/\.(auto|path|json)$/i, '');
    let j;
    try {
      j = JSON.parse(f.text);
    } catch {
      warnings.push(`${base}: not valid JSON — skipped`);
      continue;
    }
    try {
      if (Array.isArray(j?.waypoints)) paths[stem] = parsePath(j, stem);
      else if (j?.command || j?.commands) autos[stem] = parseAuto(j, warnings);
    } catch (e) {
      warnings.push(String(e.message || e));
    }
  }
  const names = Object.keys(autos);
  let name = which && autos[which] ? which : names[0];
  let tree = name ? autos[name] : null;
  if (!tree) {
    // no .auto: a lone path (or the first one) runs as its own auto
    const pn = Object.keys(paths);
    if (!pn.length) throw new Error('No PathPlanner .auto or .path files found');
    name = pn[0];
    tree = { k: 'path', p: name };
  }
  const used = new Set();
  (function walk(n) {
    if (n.k === 'path') used.add(n.p);
    for (const c of n.c || []) walk(c);
  })(tree);
  for (const u of used) if (!paths[u]) warnings.push(`${name}: path '${u}' wasn't selected — add its .path file`);
  const keep = Object.fromEntries(Object.entries(paths).filter(([k]) => used.has(k)));
  const route = { v: 1, name, origin: detectOrigin(keep), tree, paths: keep };
  return { autos: names, route, warnings };
}

// corner origin (everything in the positive quadrant) vs centre origin (negative coordinates somewhere)
function detectOrigin(paths) {
  for (const p of Object.values(paths)) for (const w of p.w) if (w[0] < -0.05 || w[1] < -0.05) return 'center';
  return 'corner';
}

// ------------------------------------------------------------------ validating untrusted routes
export function sanitizeRoute(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const f = (v, lim = 100) => (Number.isFinite(v) ? clamp(v, -lim, lim) : 0);
  const nm = (s) =>
    String(s ?? '')
      .replace(/[^\w .\-()+]/g, '')
      .slice(0, LIMITS.name);
  let count = 0;
  const node = (n, depth) => {
    if (!n || typeof n !== 'object' || depth > LIMITS.depth || ++count > LIMITS.nodes) return null;
    if (['seq', 'par', 'race', 'dl'].includes(n.k)) return { k: n.k, c: (Array.isArray(n.c) ? n.c : []).map((c) => node(c, depth + 1)).filter(Boolean) };
    if (n.k === 'path') return { k: 'path', p: nm(n.p) };
    if (n.k === 'cmd') return { k: 'cmd', n: nm(n.n) };
    if (n.k === 'wait') return { k: 'wait', s: clamp(f(n.s), 0, 30) };
    return null;
  };
  const tree = node(raw.tree, 0);
  if (!tree) return null;
  const paths = {};
  for (const [k, p] of Object.entries(raw.paths || {}).slice(0, LIMITS.paths)) {
    if (!Array.isArray(p?.w) || p.w.length < 2) continue;
    const opt = (v) => (v === null || v === undefined ? null : f(v));
    paths[nm(k)] = {
      w: p.w.slice(0, LIMITS.waypoints).map((w) => [f(w[0]), f(w[1]), opt(w[2]), opt(w[3]), opt(w[4]), opt(w[5])]),
      mv: clamp(f(p.mv), 0.2, 12) || 3,
      ma: clamp(f(p.ma), 0.2, 30) || 3,
      mw: clamp(f(p.mw), 10, 1440) || 540,
      s: [clamp(f(p.s?.[0]), 0, 12), f(p.s?.[1], 3600)],
      e: [clamp(f(p.e?.[0]), 0, 12), f(p.e?.[1], 3600)],
      rt: (p.rt || []).slice(0, LIMITS.rotTargets).map((r) => [f(r[0], 100), f(r[1], 3600)]),
      mk: (p.mk || []).slice(0, LIMITS.markers).map((m) => [f(m[0], 100), nm(m[1]), m[2] == null ? null : f(m[2], 100)]),
      cz: (p.cz || []).slice(0, LIMITS.zones).map((z) => [f(z[0], 100), f(z[1], 100), clamp(f(z[2]), 0.1, 12)]),
    };
  }
  return { v: 1, name: nm(raw.name) || 'Auto', origin: raw.origin === 'center' ? 'center' : 'corner', tree, paths };
}

// ------------------------------------------------------------------ trajectory generation
const bez = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
};

// Time-parameterised trajectory for one path, in the path's own (authored) frame, then `xf` maps it to the field.
// Limits come from the path, tightened to what the robot can really do. `xf(x, y, thRad) -> [x, y, th]`.
export function buildTrajectory(p, xf, { maxSpeed = Infinity, accel = Infinity, maxOmega = Infinity } = {}) {
  const mv = Math.min(p.mv, maxSpeed);
  const ma = Math.min(p.ma, accel);
  const mw = Math.min(rad(p.mw), maxOmega);
  // 1. fine sampling of the composite Bezier, tracking waypoint-relative position (segment + t)
  const fine = [];
  for (let i = 0; i < p.w.length - 1; i++) {
    const a = p.w[i];
    const b = p.w[i + 1];
    const p0 = [a[0], a[1]];
    const p3 = [b[0], b[1]];
    const p1 = a[4] == null ? p0 : [a[4], a[5]];
    const p2 = b[2] == null ? p3 : [b[2], b[3]];
    const N = 64;
    for (let k = i === 0 ? 0 : 1; k <= N; k++) fine.push({ rel: i + k / N, pos: bez(p0, p1, p2, p3, k / N) });
  }
  let len = 0;
  fine[0].s = 0;
  for (let i = 1; i < fine.length; i++) {
    len += Math.hypot(fine[i].pos[0] - fine[i - 1].pos[0], fine[i].pos[1] - fine[i - 1].pos[1]);
    fine[i].s = len;
  }
  const relToS = (rel) => {
    const r = clamp(rel, 0, p.w.length - 1);
    for (let i = 1; i < fine.length; i++) {
      if (fine[i].rel >= r) {
        const u = (r - fine[i - 1].rel) / (fine[i].rel - fine[i - 1].rel || 1);
        return fine[i - 1].s + u * (fine[i].s - fine[i - 1].s);
      }
    }
    return len;
  };
  // 2. uniform arclength resample
  const n = Math.max(2, Math.ceil(len / DS) + 1);
  const ds = len / (n - 1) || DS;
  const px = [];
  const py = [];
  let j = 1;
  for (let i = 0; i < n; i++) {
    const s = i * ds;
    while (j < fine.length - 1 && fine[j].s < s) j++;
    const a = fine[j - 1];
    const b = fine[j];
    const u = b.s > a.s ? clamp((s - a.s) / (b.s - a.s), 0, 1) : 0;
    px.push(a.pos[0] + u * (b.pos[0] - a.pos[0]));
    py.push(a.pos[1] + u * (b.pos[1] - a.pos[1]));
  }
  // 3. heading profile: keyframes (start, rotation targets, end), shortest-way unwrapped, eased between
  const keys = [{ s: 0, th: rad(p.s[1]) }];
  for (const [rel, deg] of [...p.rt].sort((a, b) => a[0] - b[0])) keys.push({ s: relToS(rel), th: rad(deg) });
  keys.push({ s: len, th: rad(p.e[1]) });
  for (let i = 1; i < keys.length; i++) keys[i].th = keys[i - 1].th + wrap(keys[i].th - keys[i - 1].th);
  const heading = (s) => {
    let i = 1;
    while (i < keys.length - 1 && keys[i].s < s) i++;
    const a = keys[i - 1];
    const b = keys[i];
    const u = b.s > a.s ? clamp((s - a.s) / (b.s - a.s), 0, 1) : 1;
    return a.th + (b.th - a.th) * (u * u * (3 - 2 * u));
  };
  const th = Array.from({ length: n }, (_, i) => heading(i * ds));
  // 4. speed limits: path max, constraint zones, corner (centripetal) and turn-rate limits
  const lim = new Array(n).fill(mv);
  for (const z of p.cz || []) {
    const lo = relToS(z[0]);
    const hi = relToS(z[1]);
    for (let i = 0; i < n; i++) if (i * ds >= lo && i * ds <= hi) lim[i] = Math.min(lim[i], z[2]);
  }
  const phi = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    phi.push(Math.atan2(py[b] - py[a], px[b] - px[a]));
  }
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 2);
    const b = Math.min(n - 1, i + 2);
    const kappa = Math.abs(wrap(phi[b] - phi[a])) / ((b - a) * ds || 1);
    if (kappa > 1e-6) lim[i] = Math.min(lim[i], Math.sqrt(ma / kappa));
    const dth = Math.abs(th[b] - th[a]) / ((b - a) * ds || 1);
    if (dth > 1e-6) lim[i] = Math.min(lim[i], mw / dth);
  }
  const v = lim.slice();
  v[0] = Math.min(p.s[0], lim[0], mv);
  v[n - 1] = Math.min(p.e[0], lim[n - 1], mv);
  for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * ma * ds));
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * ma * ds));
  // 5. times + states, mapped into the field frame
  const tr = { t: [], x: [], y: [], th: [], vx: [], vy: [], w: [], len };
  let t = 0;
  const [x0, y0] = xf(px[0], py[0], 0);
  void x0;
  void y0;
  for (let i = 0; i < n; i++) {
    if (i) t += (2 * ds) / Math.max(v[i - 1] + v[i], 2e-3);
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = px[b] - px[a];
    const dy = py[b] - py[a];
    const dd = Math.hypot(dx, dy) || 1;
    const vxa = (dx / dd) * v[i];
    const vya = (dy / dd) * v[i];
    const wz = ((th[b] - th[a]) / ((b - a) * ds || 1)) * v[i] || 0;
    const [fx, fy, fth] = xf(px[i], py[i], th[i]);
    const [vfx, vfy, vth] = xf(px[i] + vxa, py[i] + vya, th[i] + wz * 0.01); // velocity = difference of mapped points
    tr.t.push(t);
    tr.x.push(fx);
    tr.y.push(fy);
    tr.th.push(fth);
    tr.vx.push(vfx - fx);
    tr.vy.push(vfy - fy);
    tr.w.push(wrap(vth - fth) / 0.01);
  }
  // mapped velocity: xf maps points, so (p + v) - p gives v mapped (mirrors flip the sign correctly)
  tr.T = t;
  tr.timeAtS = (s) => {
    const idx = clamp(s / ds, 0, n - 1);
    const i = Math.floor(idx);
    return tr.t[i] + (idx - i) * ((tr.t[Math.min(n - 1, i + 1)] ?? tr.t[i]) - tr.t[i]);
  };
  tr.relToS = relToS;
  return tr;
}

function sampleTraj(tr, t) {
  const n = tr.t.length;
  if (t <= 0) return { x: tr.x[0], y: tr.y[0], th: tr.th[0], vx: tr.vx[0], vy: tr.vy[0], w: tr.w[0] };
  if (t >= tr.T) return { x: tr.x[n - 1], y: tr.y[n - 1], th: tr.th[n - 1], vx: 0, vy: 0, w: 0 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (tr.t[mid] <= t) lo = mid;
    else hi = mid;
  }
  const u = (t - tr.t[lo]) / (tr.t[hi] - tr.t[lo] || 1);
  const L = (a) => a[lo] + (a[hi] - a[lo]) * u;
  return { x: L(tr.x), y: L(tr.y), th: L(tr.th), vx: L(tr.vx), vy: L(tr.vy), w: L(tr.w) };
}

// ------------------------------------------------------------------ compiling a route for one robot
// authored (blue) frame -> field frame for `alliance`
function frame(route, alliance) {
  const ox = route.origin === 'center' ? 0 : F.FIELD.halfL;
  const oy = route.origin === 'center' ? 0 : F.FIELD.halfW;
  const red = alliance === 'red';
  return (x, y, th) => (red ? [-(x - ox), y - oy, wrap(Math.PI - th)] : [x - ox, y - oy, wrap(th)]);
}

/**
 * @returns {{ ok:boolean, err?:string, name:string, duration:number, start:{x,y,th}|null, track:Array, cmds:Array,
 *   warnings:string[], preview:number[][] }}
 */
export function compileAuto(rawRoute, alliance, cfg = {}) {
  const route = sanitizeRoute(rawRoute);
  const out = { ok: false, name: route?.name || 'Auto', duration: 0, start: null, track: [], cmds: [], warnings: [], preview: [] };
  if (!route) return { ...out, err: 'Invalid auto' };
  const xf = frame(route, alliance);
  const lim = { maxSpeed: (cfg.maxSpeed ?? Infinity) * 0.92, accel: (cfg.accel ?? Infinity) * 0.8, maxOmega: (cfg.maxOmega ?? Infinity) * 0.85 };
  const cache = new Map();
  const unknown = new Set();
  const addCmd = (name, t0, t1) => {
    const c = lookup(name);
    if (!c) return unknown.add(name);
    out.cmds.push({ t0, t1: t1 ?? t0 + c.dur, name, inp: c.inp });
  };
  const build = (n, t0) => {
    if (n.k === 'wait') return n.s;
    if (n.k === 'cmd') {
      const c = lookup(n.n);
      addCmd(n.n, t0);
      return c ? c.dur : 0;
    }
    if (n.k === 'path') {
      const p = route.paths[n.p];
      if (!p) {
        out.warnings.push(`path '${n.p}' is missing`);
        return 0;
      }
      let tr = cache.get(n.p);
      if (!tr) cache.set(n.p, (tr = buildTrajectory(p, xf, lim)));
      out.track.push({ t0, t1: t0 + tr.T, tr });
      for (const [rel, name, endRel] of p.mk) {
        const ts = tr.timeAtS(tr.relToS(rel));
        addCmd(name, t0 + ts, endRel == null ? undefined : t0 + tr.timeAtS(tr.relToS(endRel)));
      }
      return tr.T;
    }
    const kids = n.c || [];
    if (n.k === 'seq') {
      let t = t0;
      for (const c of kids) t += build(c, t);
      return t - t0;
    }
    const durs = kids.map((c) => build(c, t0));
    if (!durs.length) return 0;
    const dur = n.k === 'par' ? Math.max(...durs) : n.k === 'race' ? Math.min(...durs) : durs[0];
    if (n.k !== 'par') {
      for (const c of out.cmds) if (c.t0 >= t0 && c.t1 > t0 + dur) c.t1 = Math.max(c.t0, t0 + dur); // losers are cut off
      out.track = out.track.filter((tk) => tk.t0 < t0 + dur - 1e-6 || tk.t0 < t0);
    }
    return dur;
  };
  out.duration = build(route.tree, 0);
  out.track.sort((a, b) => a.t0 - b.t0);
  if (out.track.length) {
    const s = sampleTraj(out.track[0].tr, 0);
    out.start = { x: s.x, y: s.y, th: s.th };
    for (const tk of out.track) for (let i = 0; i < tk.tr.t.length; i += 3) out.preview.push([tk.tr.x[i], tk.tr.y[i]]);
  }
  if (unknown.size) out.warnings.push(`no sim action for: ${[...unknown].join(', ')} (ignored)`);
  if (out.duration > F.TIMING.auto + 0.05) out.warnings.push(`auto is ${out.duration.toFixed(1)} s but AUTO lasts ${F.TIMING.auto} s — it gets cut off`);
  out.ok = true;
  return out;
}

// desired pose at auto time t (holds the last/first pose while waiting)
export function poseAt(A, t) {
  let cur = null;
  for (const tk of A.track) if (tk.t0 <= t) cur = tk;
  if (!cur) return A.track.length ? sampleTraj(A.track[0].tr, 0) : null;
  return sampleTraj(cur.tr, t - cur.t0);
}

// Driver inputs for this tick: feed-forward velocity + position correction, plus the active named commands.
export function autoInput(A, r, t) {
  const inp = { mx: 0, my: 0, rot: 0, intake: false, score: false, eject: false, align: false, tongue: false, sp: null, autoStow: true, pl: null };
  const d = poseAt(A, t);
  if (d) {
    const c = r.cfg;
    let vx = d.vx + 5 * (d.x - r.x);
    let vy = d.vy + 5 * (d.y - r.y);
    const sp = Math.hypot(vx, vy);
    if (sp > c.maxSpeed) {
      vx *= c.maxSpeed / sp;
      vy *= c.maxSpeed / sp;
    }
    inp.mx = vx / c.maxSpeed;
    inp.my = vy / c.maxSpeed;
    inp.rot = clamp((d.w + 6 * wrap(d.th - r.th)) / c.maxOmega, -1, 1);
  }
  for (const k of A.cmds) {
    if (t < k.t0 || t >= k.t1) continue;
    for (const [key, val] of Object.entries(k.inp)) if (val) inp[key] = val;
  }
  return inp;
}
