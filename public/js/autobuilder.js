// AUTO BUILDER — make your own BLine auto: draw paths on the field (translation targets with handoff radii and
// rotation targets), string them together with named commands and waits, simulate it, save it, export it as
// BLine path files + a PathPlanner-style .auto (how 611 sequences its BLine paths).
// Coordinates are BLine's: metres from the BLUE driver-station corner, authored for BLUE (red runs the mirror).
import * as F from '../../shared/field.js';
import { Match, TICK } from '../../shared/sim.js';
import { COMMAND_LIST, DEFAULTS, parseBLinePath, parseRoutine as importTree, sanitizeRoutine, toBLineJSON, compileAuto } from '../../shared/bline.js';
import { ROBOTS, LOADS, hasRearTrader, getRobotConfig } from '../../shared/robots.js';

const $ = (id) => document.getElementById(id);
const L = F.FIELD.halfL * 2;
const W = F.FIELD.halfW * 2;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const r2 = (v) => Math.round(v * 100) / 100;
const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;
const wrapDeg = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
const bl = ([x, y]) => [x + F.FIELD.halfL, y + F.FIELD.halfW]; // field (centre origin) -> BLine corner origin

// ------------------------------------------------------------------ path <-> editable points
// point: { x, y, r (handoff), v (max vel to here, 0 = path default), rot (heading deg reached here) | null,
//          mid: { d, t } | null (a rotation target part-way along the segment that ends here) }
export function pathToPoints(p) {
  const pts = [];
  let pend = [];
  for (const k of p.e) {
    if (k[0] === 'r') pend.push(k);
    else {
      const end = pend.filter((q) => q[2] >= 0.999);
      const mid = pend.filter((q) => q[2] < 0.999);
      pts.push({ x: k[1], y: k[2], r: k[3], v: k[4] || 0, rot: end.length ? end[end.length - 1][1] : null, mid: mid.length ? { d: mid[0][1], t: mid[0][2] } : null });
      pend = [];
    }
  }
  if (pend.length && pts.length) pts[pts.length - 1].rot = pend[pend.length - 1][1];
  return pts;
}
export function pointsToPath(pts, lim) {
  const e = [];
  for (const q of pts) {
    if (q.mid) e.push(['r', q.mid.d, Math.min(0.99, Math.max(0, q.mid.t))]);
    if (q.rot !== null && q.rot !== undefined) e.push(['r', q.rot, 1]);
    e.push(['t', q.x, q.y, q.r, q.v || 0]);
  }
  return { e, v: lim.v, a: lim.a, w: lim.w };
}

// ------------------------------------------------------------------ routine tree <-> steps
// A step is a tree node; "race(x, wait s)" shows as x with a timeout, "deadline(wait s, x)" as x run for s.
const isWait = (n) => n?.k === 'wait';
export function toStep(n) {
  if (n.k === 'race' && n.c.length === 2 && n.c.some(isWait) && !n.c.every(isWait)) {
    const w = n.c.find(isWait);
    return { ...toStep(n.c.find((c) => c !== w)), timeout: w.s };
  }
  if (n.k === 'dl' && n.c.length === 2 && isWait(n.c[0])) return { ...toStep(n.c[1]), runFor: n.c[0].s };
  if (n.k === 'par') return { k: 'par', c: n.c.map(toStep) };
  return { ...n };
}
export function fromStep(s) {
  const { timeout, runFor, ...n } = s;
  let node = n.k === 'par' ? { k: 'par', c: n.c.map(fromStep) } : n;
  if (runFor > 0) node = { k: 'dl', c: [{ k: 'wait', s: runFor }, node] };
  else if (timeout > 0) node = { k: 'race', c: [node, { k: 'wait', s: timeout }] };
  return node;
}
export const treeToSteps = (t) => (t.k === 'seq' ? t.c.map(toStep) : [toStep(t)]);
export const stepsToTree = (steps) => ({ k: 'seq', c: steps.map(fromStep) });

// BLine paths + a PathPlanner-style .auto whose named commands are the path names (611's setup)
export function toAutoFile(tree) {
  const T = { seq: 'sequential', par: 'parallel', race: 'race', dl: 'deadline' };
  const conv = (n) =>
    T[n.k]
      ? { type: T[n.k], data: { commands: n.c.map(conv) } }
      : n.k === 'wait'
        ? { type: 'wait', data: { waitTime: n.s } }
        : { type: 'named', data: { name: n.k === 'path' ? n.p.replace(/^s_/, '') : n.n } };
  return { version: '2025.0', command: conv(tree), resetOdom: false, folder: null, choreoAuto: false };
}

function download(name, obj) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const fileSafe = (s) => String(s).replace(/[^\w .()+-]/g, '_') || 'auto';

// ------------------------------------------------------------------ the builder screen
export class AutoBuilder {
  /**
   * @param {{ show(id), back(), profile(): {robot, mods}, save(routine), use(routine), practice(routine) }} h
   */
  constructor(h) {
    this.h = h;
    this.canvas = $('ab-field');
    this.ctx = this.canvas.getContext('2d');
    this.sel = { path: null, pt: -1 };
    this.drag = null;
    this.sim = null;
    this.bind();
  }

  // routine: { id?, name, load?, tree, paths }
  open(routine) {
    const r = routine ? structuredClone(routine) : { name: 'My auto', tree: { k: 'seq', c: [] }, paths: {} };
    this.id = r.id || `m${Date.now().toString(36)}`;
    this.name = r.name || 'My auto';
    this.load = r.load || '';
    this.steps = treeToSteps(r.tree || { k: 'seq', c: [] });
    this.paths = {};
    for (const [k, p] of Object.entries(r.paths || {})) this.paths[k] = { pts: pathToPoints(p), lim: { v: p.v ?? DEFAULTS.maxVel, a: p.a ?? DEFAULTS.maxAcc, w: p.w ?? DEFAULTS.maxOmegaDeg } };
    this.sel = { path: Object.keys(this.paths)[0] || null, pt: -1 };
    this.sim = null;
    $('ab-name').value = this.name;
    this.h.show('builder');
    this.renderAll();
  }

  routine() {
    const paths = {};
    for (const [k, p] of Object.entries(this.paths)) if (p.pts.length) paths[k] = pointsToPath(p.pts, p.lim);
    const raw = { name: this.name, tree: stepsToTree(this.steps), paths };
    if (this.load) raw.load = this.load;
    const s = sanitizeRoutine(raw);
    return s && { ...s, id: this.id };
  }

  // ------------------------------------------------------------ DOM
  bind() {
    const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
    on('ab-name', 'input', (e) => (this.name = e.target.value.slice(0, 40) || 'My auto'));
    on('ab-close', 'click', () => this.h.back());
    on('ab-save', 'click', () => this.withRoutine((r) => (this.h.save(r), this.status(`Saved “${r.name}” to My autos.`))));
    on('ab-use', 'click', () => this.withRoutine((r) => (this.h.save(r), this.h.use(r), this.h.back())));
    on('ab-try', 'click', () => this.withRoutine((r) => (this.h.save(r), this.h.use(r), this.h.practice(r))));
    on('ab-sim', 'click', () => this.simulate());
    on('ab-export', 'click', () => this.exportFiles());
    on('ab-load', 'change', (e) => (this.load = e.target.value));
    for (const b of document.querySelectorAll('[data-ab-add]')) b.addEventListener('click', () => this.addStep(b.dataset.abAdd));
    on('ab-path', 'change', (e) => ((this.sel = { path: e.target.value || null, pt: -1 }), this.renderAll()));
    on('ab-path-new', 'click', () => this.newPath());
    on('ab-path-ren', 'click', () => this.renamePath());
    on('ab-path-del', 'click', () => this.deletePath());
    on('ab-path-rev', 'click', () => this.reversePath());
    for (const k of ['v', 'a', 'w'])
      on(`ab-lim-${k}`, 'change', (e) => {
        const p = this.paths[this.sel.path];
        if (p) p.lim[k] = Math.max(0.1, Number(e.target.value) || p.lim[k]);
        this.changed();
      });
    // canvas editing
    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', () => {
      if (this.drag) this.changed();
      this.drag = null;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if ($('builder').classList.contains('hidden') || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel.pt >= 0) {
        this.deletePoint();
        e.preventDefault();
      }
    });
    window.addEventListener('resize', () => !$('builder').classList.contains('hidden') && this.draw());
  }

  withRoutine(fn) {
    const r = this.routine();
    if (!r || !r.tree.c.length) return this.status('Add at least one step to the routine first.', true);
    fn(r);
  }

  status(msg, bad) {
    $('ab-status').textContent = msg;
    $('ab-status').classList.toggle('bad', !!bad);
  }

  changed() {
    this.sim = null;
    this.renderAll();
  }

  renderAll() {
    this.renderSteps();
    this.renderPaths();
    this.renderPoint();
    this.renderInfo();
    this.draw();
  }

  pathNames() {
    return Object.keys(this.paths);
  }

  newPath(from) {
    let i = 1;
    while (this.paths[`Path${i}`]) i++;
    const name = `Path${i}`;
    // start where the last path in the routine ends, so paths chain
    const last = from || this.lastEnd();
    this.paths[name] = {
      pts: last ? [{ x: last.x, y: last.y, r: DEFAULTS.handoff, v: 0, rot: last.rot ?? null, mid: null }] : [],
      lim: { v: DEFAULTS.maxVel, a: DEFAULTS.maxAcc, w: DEFAULTS.maxOmegaDeg },
    };
    this.sel = { path: name, pt: last ? 0 : -1 };
    return name;
  }

  lastEnd() {
    const walk = (s, out) => {
      if (s.k === 'path' && this.paths[s.p]?.pts.length) out.push(this.paths[s.p].pts[this.paths[s.p].pts.length - 1]);
      for (const c of s.c || []) walk(c, out);
      return out;
    };
    const ends = this.steps.flatMap((s) => walk(s, []));
    const e = ends[ends.length - 1];
    if (!e) return null;
    let rot = null;
    const p = this.paths[this.steps.flatMap((s) => (s.k === 'path' ? [s.p] : (s.c || []).filter((c) => c.k === 'path').map((c) => c.p))).pop()];
    for (const q of p?.pts || []) if (q.rot !== null) rot = q.rot;
    return { x: e.x, y: e.y, rot };
  }

  renamePath() {
    const old = this.sel.path;
    if (!old) return;
    const name = (prompt('Path name', old) || '').replace(/[^\w.\-()+]/g, '').slice(0, 40);
    if (!name || name === old || this.paths[name]) return;
    this.paths[name] = this.paths[old];
    delete this.paths[old];
    const fix = (s) => {
      if (s.k === 'path' && s.p === old) s.p = name;
      (s.c || []).forEach(fix);
    };
    this.steps.forEach(fix);
    this.sel.path = name;
    this.changed();
  }

  deletePath() {
    const p = this.sel.path;
    if (!p || !confirm(`Delete path ${p}? Steps that run it are removed too.`)) return;
    delete this.paths[p];
    const keep = (s) => !(s.k === 'path' && s.p === p);
    this.steps = this.steps.filter(keep).map((s) => (s.c ? { ...s, c: s.c.filter(keep) } : s));
    this.sel = { path: this.pathNames()[0] || null, pt: -1 };
    this.changed();
  }

  reversePath() {
    const p = this.paths[this.sel.path];
    if (!p || p.pts.length < 2) return;
    const rots = p.pts.map((q) => q.rot);
    p.pts.reverse();
    p.pts.forEach((q, i) => ((q.rot = rots[rots.length - 1 - i]), (q.mid = null)));
    this.changed();
  }

  addStep(kind) {
    if (kind === 'path') {
      const name = this.newPath();
      this.steps.push({ k: 'path', p: name });
      this.status('New path: click the field to add points (the first point is where it starts).');
    } else if (kind === 'cmd') this.steps.push({ k: 'cmd', n: COMMAND_LIST[0][0] });
    else if (kind === 'wait') this.steps.push({ k: 'wait', s: 0.5 });
    else if (kind === 'par') {
      const name = this.newPath();
      this.steps.push({
        k: 'par',
        c: [
          { k: 'path', p: name },
          { k: 'cmd', n: 'IntakeGround' },
        ],
      });
      this.status('Drive + intake together: click the field to draw the path.');
    }
    this.changed();
  }

  // one step's editor (also used for the members of a "together" step)
  stepHTML(s, path) {
    const id = path.join('.');
    const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
    let body = '';
    if (s.k === 'path') {
      const names = this.pathNames().map((n) => [n, n]);
      if (!this.paths[s.p]) names.push([s.p, `${s.p} (missing)`]);
      body = `<b>Drive</b> <select data-f="p">${opts(names, s.p)}</select><button class="btn tiny ghost" data-do="edit" title="Edit this path on the field">✎</button>`;
    } else if (s.k === 'cmd') {
      const known = COMMAND_LIST.some(([n]) => n === s.n);
      body = `<b>Do</b> <select data-f="n">${opts([...COMMAND_LIST.map(([n, d]) => [n, `${n} — ${d}`]), ...(known ? [] : [[s.n, `${s.n} (no sim action)`]])], s.n)}</select>`;
    } else if (s.k === 'wait') body = `<b>Wait</b> <input data-f="s" type="number" min="0" max="15" step="0.1" value="${s.s}"> s`;
    else if (s.k === 'par')
      body = `<b>Together</b> (ends when all finish)<ol class="ab-sub">${s.c.map((c, i) => `<li>${this.stepHTML(c, [...path, i])}</li>`).join('')}</ol>
        <span class="ab-subadd"><button class="btn tiny ghost" data-do="sub-path">+ path</button><button class="btn tiny ghost" data-do="sub-cmd">+ command</button></span>`;
    else body = `<b>${esc(s.k)}</b> group (from an imported file)`;
    const extra =
      s.k === 'wait' || s.k === 'par'
        ? ''
        : `<label class="ab-to" title="Stop this step after this many seconds (0 = no limit)">timeout <input data-f="timeout" type="number" min="0" max="15" step="0.5" value="${s.timeout || 0}"></label>`;
    return `<div class="ab-step" data-id="${id}">${body}${extra}<span class="ab-step-btns"><button class="btn tiny ghost" data-do="up" title="Move up">↑</button><button class="btn tiny ghost" data-do="down" title="Move down">↓</button><button class="btn tiny ghost" data-do="del" title="Remove">✕</button></span></div>`;
  }

  stepAt(id) {
    const ix = id.split('.').map(Number);
    let list = this.steps;
    for (let i = 0; i < ix.length - 1; i++) list = list[ix[i]].c;
    return { list, i: ix[ix.length - 1] };
  }

  renderSteps() {
    const box = $('ab-steps');
    box.innerHTML = this.steps.length ? this.steps.map((s, i) => `<li>${this.stepHTML(s, [i])}</li>`).join('') : '<li class="muted small">No steps yet — add one below.</li>';
    for (const el of box.querySelectorAll('[data-f]'))
      el.addEventListener('change', () => {
        const { list, i } = this.stepAt(el.closest('.ab-step').dataset.id);
        const f = el.dataset.f;
        list[i][f] = el.type === 'number' ? Math.max(0, Math.min(15, Number(el.value) || 0)) : el.value;
        if (f === 'p') this.sel = { path: el.value, pt: -1 };
        this.changed();
      });
    for (const b of box.querySelectorAll('[data-do]'))
      b.addEventListener('click', () => {
        const { list, i } = this.stepAt(b.closest('.ab-step').dataset.id);
        const d = b.dataset.do;
        if (d === 'del') list.splice(i, 1);
        else if (d === 'up' && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
        else if (d === 'down' && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
        else if (d === 'edit') this.sel = { path: list[i].p, pt: -1 };
        else if (d === 'sub-path') list[i].c.push({ k: 'path', p: this.newPath() });
        else if (d === 'sub-cmd') list[i].c.push({ k: 'cmd', n: 'IntakeGround' });
        this.changed();
      });
  }

  renderPaths() {
    const names = this.pathNames();
    $('ab-path').innerHTML = names.length ? names.map((n) => `<option${n === this.sel.path ? ' selected' : ''}>${esc(n)}</option>`).join('') : '<option value="">(no paths)</option>';
    const p = this.paths[this.sel.path];
    for (const k of ['v', 'a', 'w']) {
      $(`ab-lim-${k}`).value = p ? p.lim[k] : '';
      $(`ab-lim-${k}`).disabled = !p;
    }
    for (const id of ['ab-path-ren', 'ab-path-del', 'ab-path-rev']) $(id).disabled = !p;
    const robot = this.h.profile().robot;
    $('ab-load-row').classList.toggle('hidden', !hasRearTrader(getRobotConfig(robot, this.h.profile().mods).mods));
    $('ab-load').innerHTML = `<option value="">As set in the menu</option>${Object.entries(LOADS)
      .map(([k, t]) => `<option value="${k}"${k === this.load ? ' selected' : ''}>${esc(t)}</option>`)
      .join('')}`;
  }

  renderPoint() {
    const box = $('ab-point');
    const p = this.paths[this.sel.path];
    const q = p?.pts[this.sel.pt];
    if (!q) {
      box.innerHTML = p
        ? `<p class="muted small">Click the field to add a point to <b>${esc(this.sel.path)}</b>, drag points to move them, click one to edit it. The first point is where the path starts.</p>`
        : '<p class="muted small">Add a <b>Drive</b> step to start drawing a path.</p>';
      return;
    }
    const n = this.sel.pt;
    box.innerHTML = `
      <div class="ab-grid">
        <label>x (m)<input type="number" step="0.05" data-q="x" value="${r2(q.x)}"></label>
        <label>y (m)<input type="number" step="0.05" data-q="y" value="${r2(q.y)}"></label>
        <label title="Hand off to the next point once the robot is this close">handoff radius<input type="number" step="0.05" min="0.02" max="3" data-q="r" value="${q.r}"></label>
        <label title="Max speed while driving TO this point (0 = the path's)">max speed to here<input type="number" step="0.1" min="0" max="8" data-q="v" value="${q.v || 0}"></label>
      </div>
      <label class="check"><input type="checkbox" data-q="hasRot"${q.rot !== null ? ' checked' : ''}> Rotation target here</label>
      <label class="ab-inline${q.rot === null ? ' hidden' : ''}">heading (°, 0 = toward red)<input type="number" step="5" data-q="rot" value="${q.rot === null ? 0 : Math.round(q.rot)}"></label>
      ${
        n > 0
          ? `<label class="check"><input type="checkbox" data-q="hasMid"${q.mid ? ' checked' : ''}> Rotation target part-way along the segment to here</label>
      <div class="ab-grid${q.mid ? '' : ' hidden'}"><label>heading (°)<input type="number" step="5" data-q="midd" value="${q.mid ? Math.round(q.mid.d) : 0}"></label><label>at (0–1 of the segment)<input type="number" step="0.05" min="0" max="0.99" data-q="midt" value="${q.mid ? q.mid.t : 0.5}"></label></div>`
          : ''
      }
      <div class="row"><button class="btn tiny ghost" id="ab-pt-ins">Insert point before</button><button class="btn tiny ghost" id="ab-pt-del">Delete point</button></div>
      <p class="muted small">Point ${n + 1} of ${p.pts.length} in ${esc(this.sel.path)}. Drag the small handle to aim the heading.</p>`;
    for (const el of box.querySelectorAll('[data-q]'))
      el.addEventListener('change', () => {
        const k = el.dataset.q;
        const v = Number(el.value);
        if (k === 'hasRot') q.rot = el.checked ? (q.rot ?? 0) : null;
        else if (k === 'hasMid') q.mid = el.checked ? { d: q.rot ?? 0, t: 0.5 } : null;
        else if (k === 'rot') q.rot = wrapDeg(v || 0);
        else if (k === 'midd' && q.mid) q.mid.d = wrapDeg(v || 0);
        else if (k === 'midt' && q.mid) q.mid.t = Math.max(0, Math.min(0.99, v || 0));
        else if (k === 'x') q.x = Math.max(0, Math.min(L, v));
        else if (k === 'y') q.y = Math.max(0, Math.min(W, v));
        else if (k === 'r') q.r = Math.max(0.02, Math.min(3, v || DEFAULTS.handoff));
        else if (k === 'v') q.v = Math.max(0, Math.min(8, v || 0));
        this.changed();
      });
    $('ab-pt-del').addEventListener('click', () => this.deletePoint());
    $('ab-pt-ins').addEventListener('click', () => {
      const prev = p.pts[n - 1];
      const at = prev ? { x: (prev.x + q.x) / 2, y: (prev.y + q.y) / 2 } : { x: q.x - 0.5, y: q.y };
      p.pts.splice(n, 0, { ...at, r: DEFAULTS.handoff, v: 0, rot: null, mid: null });
      this.changed();
    });
  }

  deletePoint() {
    const p = this.paths[this.sel.path];
    if (!p || this.sel.pt < 0) return;
    p.pts.splice(this.sel.pt, 1);
    this.sel.pt = Math.min(this.sel.pt, p.pts.length - 1);
    this.changed();
  }

  renderInfo() {
    const r = this.routine();
    const prof = this.h.profile();
    const A = r ? compileAuto(r, 'blue', getRobotConfig(prof.robot, prof.mods)) : null;
    const notes = [];
    if (A?.ok) notes.push(`About ${A.estimate.toFixed(1)} s (AUTO is ${F.TIMING.auto} s).`, ...A.warnings);
    if (this.sim) notes.push(this.sim.summary);
    $('ab-info').textContent = notes.join(' ');
  }

  // ------------------------------------------------------------ simulate (headless match, blue, your robot)
  simulate() {
    const r = this.routine();
    if (!r || !r.tree.c.length) return this.status('Add some steps first.', true);
    const prof = this.h.profile();
    const m = new Match({ slots: [{ id: 'blue2', alliance: 'blue', station: 2, robot: prof.robot, mods: prof.mods, load: prof.load, auto: r }] });
    const bot = m.robots[0];
    const trace = [];
    const scores = [];
    let k = 0;
    while (m.phase !== 'auto' && k++ < 1000) m.step(TICK);
    for (let i = 0; m.phase === 'auto' && i < 60 * 16; i++) {
      m.step(TICK);
      if (i % 3 === 0) trace.push(bl([bot.x, bot.y]).concat(bot.th));
      for (const e of m.drainEvents()) if (e.type === 'score' && e.alliance === 'blue') scores.push(`${e.label} +${e.pts}`);
    }
    const pts = m.score.blue.totals.total;
    this.sim = { trace, t0: performance.now(), summary: `Simulated with ${ROBOTS[prof.robot]?.name || prof.robot}: ${pts} pts${scores.length ? ` (${scores.join(', ')})` : ''}.` };
    this.renderInfo();
    const anim = () => {
      if (!this.sim || $('builder').classList.contains('hidden')) return;
      this.draw();
      if ((performance.now() - this.sim.t0) / 1000 < trace.length / 20 + 1) requestAnimationFrame(anim);
    };
    anim();
  }

  exportFiles() {
    this.withRoutine((r) => {
      const base = fileSafe(r.name);
      download(`${base}.auto`, toAutoFile(r.tree));
      for (const [k, p] of Object.entries(r.paths)) download(`${fileSafe(k)}.json`, toBLineJSON(p));
      download(`${base}.bline.json`, { name: r.name, load: r.load, tree: r.tree, paths: Object.fromEntries(Object.entries(r.paths).map(([k, p]) => [k, toBLineJSON(p)])) });
      this.status(`Downloaded ${base}.auto, ${Object.keys(r.paths).length} BLine path file(s) and ${base}.bline.json (re-importable here). Put the paths in deploy/autos/paths/.`);
    });
  }

  // ------------------------------------------------------------ field canvas
  view() {
    const cw = this.canvas.clientWidth || 900;
    const dpr = window.devicePixelRatio || 1;
    const ch = Math.round((cw * W) / L);
    if (this.canvas.width !== Math.round(cw * dpr)) {
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
    }
    this.canvas.style.height = `${ch}px`;
    const sc = (cw / L) * dpr;
    return { sc, dpr, px: (x) => x * sc, py: (y) => (W - y) * sc };
  }

  toField(e) {
    const b = this.canvas.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * L, y: W - ((e.clientY - b.top) / b.height) * W };
  }

  hit(f) {
    const p = this.paths[this.sel.path];
    if (!p) return null;
    const tol = (12 * L) / Math.max(300, this.canvas.clientWidth); // 12 px
    for (let i = p.pts.length - 1; i >= 0; i--) {
      const q = p.pts[i];
      if (q.rot !== null) {
        const hx = q.x + 0.75 * Math.cos(rad(q.rot));
        const hy = q.y + 0.75 * Math.sin(rad(q.rot));
        if (Math.hypot(f.x - hx, f.y - hy) < tol * 0.8) return { i, handle: true };
      }
      if (Math.hypot(f.x - q.x, f.y - q.y) < tol) return { i, handle: false };
    }
    return null;
  }

  down(e) {
    const f = this.toField(e);
    if (!this.sel.path) {
      const name = this.newPath();
      this.steps.push({ k: 'path', p: name });
    }
    const p = this.paths[this.sel.path];
    const h = this.hit(f);
    if (h) {
      this.sel.pt = h.i;
      this.drag = h;
      this.canvas.setPointerCapture?.(e.pointerId);
      this.renderPoint();
      this.draw();
      return;
    }
    if (e.button !== 0) return;
    const at = { x: r2(Math.max(0, Math.min(L, f.x))), y: r2(Math.max(0, Math.min(W, f.y))) };
    p.pts.push({ ...at, r: DEFAULTS.handoff, v: 0, rot: p.pts.length ? null : 0, mid: null });
    this.sel.pt = p.pts.length - 1;
    this.drag = { i: this.sel.pt, handle: false };
    this.changed();
  }

  move(e) {
    const f = this.toField(e);
    $('ab-xy').textContent = `x ${f.x.toFixed(2)} · y ${f.y.toFixed(2)} m`;
    if (!this.drag) return;
    const q = this.paths[this.sel.path]?.pts[this.drag.i];
    if (!q) return;
    if (this.drag.handle) q.rot = Math.round(deg(Math.atan2(f.y - q.y, f.x - q.x)) / 5) * 5;
    else {
      q.x = r2(Math.max(0, Math.min(L, f.x)));
      q.y = r2(Math.max(0, Math.min(W, f.y)));
    }
    this.sim = null;
    this.draw();
  }

  draw() {
    const c = this.ctx;
    const { sc, dpr, px, py } = this.view();
    const poly = (pts, fill, stroke) => {
      c.beginPath();
      pts.map(bl).forEach(([x, y], k) => (k ? c.lineTo(px(x), py(y)) : c.moveTo(px(x), py(y))));
      c.closePath();
      if (fill) (c.fillStyle = fill), c.fill();
      if (stroke) (c.strokeStyle = stroke), (c.lineWidth = 1.5 * dpr), c.stroke();
    };
    const box = (b, fill, label) => {
      const [x0, y0] = bl([b.x0, b.y0]);
      const [x1, y1] = bl([b.x1, b.y1]);
      c.fillStyle = fill;
      c.fillRect(px(x0), py(y1), (x1 - x0) * sc, (y1 - y0) * sc);
      if (label) {
        c.fillStyle = '#c9d3e6';
        c.font = `600 ${10 * dpr}px Inter, sans-serif`;
        c.textAlign = 'center';
        c.fillText(label, px((x0 + x1) / 2), py((y0 + y1) / 2) + 4 * dpr);
      }
    };
    c.fillStyle = '#10151f';
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // grid every metre
    c.strokeStyle = 'rgba(255,255,255,0.05)';
    c.lineWidth = 1;
    for (let x = 1; x < L; x++) c.beginPath(), c.moveTo(px(x), 0), c.lineTo(px(x), this.canvas.height), c.stroke();
    for (let y = 1; y < W; y++) c.beginPath(), c.moveTo(0, py(y)), c.lineTo(this.canvas.width, py(y)), c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.beginPath();
    c.moveTo(px(L / 2), 0);
    c.lineTo(px(L / 2), this.canvas.height);
    c.stroke();
    for (const a of F.ALLIANCES) {
      const blue = a === 'blue';
      poly(F.kitchenPoly(a), blue ? 'rgba(47,115,238,0.16)' : 'rgba(229,56,59,0.08)', blue ? '#2f73ee' : 'rgba(229,56,59,0.5)');
      poly(F.farmPoly(a), blue ? 'rgba(47,115,238,0.07)' : 'rgba(229,56,59,0.05)', null);
      box(F.pantryBox(a), '#5b4a2f', blue ? 'PANTRY' : '');
      box(F.ovenBox(a), '#7a4f1f', blue ? 'OVEN' : '');
      for (const s of F.PRESTAGED_CARROT_SPOTS) {
        const [x, y] = bl([s.x * F.sideSign(a), s.y]);
        c.fillStyle = '#ff8a1f';
        c.fillRect(px(x) - 2 * dpr, py(y) - 7 * dpr, 4 * dpr, 14 * dpr);
      }
    }
    poly(
      [
        [F.TABLE.baseHalfDiag, 0],
        [0, F.TABLE.baseHalfDiag],
        [-F.TABLE.baseHalfDiag, 0],
        [0, -F.TABLE.baseHalfDiag],
      ],
      '#3a3f4b',
      null,
    );
    c.fillStyle = '#8f9bb0';
    c.font = `600 ${11 * dpr}px Inter, sans-serif`;
    c.textAlign = 'left';
    c.fillText('BLUE DRIVER STATIONS', 6 * dpr, 14 * dpr);
    c.textAlign = 'right';
    c.fillText('(red runs the mirror image) RED', this.canvas.width - 6 * dpr, 14 * dpr);
    // paths: others dim, the selected one bright
    const prof = this.h.profile();
    const cfg = getRobotConfig(prof.robot, prof.mods);
    for (const [name, p] of Object.entries(this.paths)) {
      const on = name === this.sel.path;
      c.beginPath();
      p.pts.forEach((q, k) => (k ? c.lineTo(px(q.x), py(q.y)) : c.moveTo(px(q.x), py(q.y))));
      c.strokeStyle = on ? '#5ad16a' : 'rgba(90,209,106,0.35)';
      c.lineWidth = (on ? 2.5 : 1.5) * dpr;
      c.stroke();
      if (!on) continue;
      p.pts.forEach((q, i) => {
        c.beginPath();
        c.arc(px(q.x), py(q.y), q.r * sc, 0, Math.PI * 2);
        c.strokeStyle = 'rgba(90,209,106,0.25)';
        c.lineWidth = 1 * dpr;
        c.setLineDash([4 * dpr, 4 * dpr]);
        if (i < p.pts.length - 1) c.stroke();
        c.setLineDash([]);
        if (q.rot !== null || i === 0) this.robotAt(c, px(q.x), py(q.y), rad(q.rot ?? 0), cfg, sc, i === this.sel.pt ? 'rgba(255,138,31,0.55)' : 'rgba(255,255,255,0.12)');
        if (q.mid && i > 0) {
          const a = p.pts[i - 1];
          const mx = a.x + (q.x - a.x) * q.mid.t;
          const my = a.y + (q.y - a.y) * q.mid.t;
          c.strokeStyle = '#c792ea';
          c.lineWidth = 2 * dpr;
          c.beginPath();
          c.moveTo(px(mx), py(my));
          c.lineTo(px(mx + 0.5 * Math.cos(rad(q.mid.d))), py(my + 0.5 * Math.sin(rad(q.mid.d))));
          c.stroke();
        }
        c.beginPath();
        c.arc(px(q.x), py(q.y), 7 * dpr, 0, Math.PI * 2);
        c.fillStyle = i === this.sel.pt ? '#ff8a1f' : i === 0 ? '#2f73ee' : '#5ad16a';
        c.fill();
        c.fillStyle = '#0a0e16';
        c.font = `700 ${9 * dpr}px Inter, sans-serif`;
        c.textAlign = 'center';
        c.fillText(String(i + 1), px(q.x), py(q.y) + 3 * dpr);
        if (q.rot !== null) {
          const hx = q.x + 0.75 * Math.cos(rad(q.rot));
          const hy = q.y + 0.75 * Math.sin(rad(q.rot));
          c.strokeStyle = '#ffd166';
          c.lineWidth = 1.5 * dpr;
          c.beginPath();
          c.moveTo(px(q.x), py(q.y));
          c.lineTo(px(hx), py(hy));
          c.stroke();
          c.beginPath();
          c.arc(px(hx), py(hy), 5 * dpr, 0, Math.PI * 2);
          c.fillStyle = '#ffd166';
          c.fill();
        }
      });
    }
    // simulated run
    if (this.sim?.trace.length) {
      const tr = this.sim.trace;
      c.beginPath();
      tr.forEach(([x, y], k) => (k ? c.lineTo(px(x), py(y)) : c.moveTo(px(x), py(y))));
      c.strokeStyle = 'rgba(255,209,102,0.8)';
      c.lineWidth = 1.5 * dpr;
      c.setLineDash([3 * dpr, 3 * dpr]);
      c.stroke();
      c.setLineDash([]);
      const i = Math.min(tr.length - 1, Math.floor(((performance.now() - this.sim.t0) / 1000) * 20));
      this.robotAt(c, px(tr[i][0]), py(tr[i][1]), tr[i][2], cfg, sc, 'rgba(47,115,238,0.85)');
      c.fillStyle = '#eef2f8';
      c.font = `700 ${12 * dpr}px Inter, sans-serif`;
      c.textAlign = 'right';
      c.fillText(`${((i * 3) / 60).toFixed(1)} s`, this.canvas.width - 8 * dpr, this.canvas.height - 8 * dpr);
    }
  }

  robotAt(c, x, y, th, cfg, sc, fill) {
    c.save();
    c.translate(x, y);
    c.rotate(-th);
    c.fillStyle = fill;
    c.fillRect((-cfg.length / 2) * sc, (-cfg.width / 2) * sc, cfg.length * sc, cfg.width * sc);
    c.strokeStyle = 'rgba(255,255,255,0.6)';
    c.lineWidth = 1;
    c.strokeRect((-cfg.length / 2) * sc, (-cfg.width / 2) * sc, cfg.length * sc, cfg.width * sc);
    c.beginPath();
    c.moveTo((cfg.length / 2) * sc, 0);
    c.lineTo((cfg.length / 2) * sc - 6, -5);
    c.lineTo((cfg.length / 2) * sc - 6, 5);
    c.fillStyle = '#fff';
    c.fill();
    c.restore();
  }
}

// ------------------------------------------------------------------ importing files (menu + builder)
// BLine paths (*.json with path_elements), PathPlanner-style .auto routines naming those paths, and this
// builder's own *.bline.json bundles. Returns routines.
export function importFiles(files) {
  const paths = {};
  const autos = [];
  const bundles = [];
  const warnings = [];
  for (const f of files) {
    const base = f.name.replace(/^.*[\\/]/, '');
    let j;
    try {
      j = JSON.parse(f.text);
    } catch {
      warnings.push(`${base}: not JSON`);
      continue;
    }
    if (/\.auto$/i.test(base)) autos.push({ name: base.replace(/\.auto$/i, ''), j });
    else if (j?.tree && j?.paths) bundles.push(j);
    else if (j?.path_elements)
      try {
        paths[base.replace(/\.json$/i, '')] = parseBLinePath(j, base);
      } catch (e) {
        warnings.push(String(e.message || e));
      }
  }
  const out = [];
  for (const b of bundles) {
    const ps = {};
    for (const [k, p] of Object.entries(b.paths)) ps[k] = p?.path_elements ? parseBLinePath(p, k) : p;
    const r = sanitizeRoutine({ ...b, paths: ps });
    if (r) out.push(r);
  }
  for (const a of autos) {
    const w = [];
    const tree = importTree(a.j, Object.keys(paths), w);
    warnings.push(...w.map((x) => `${a.name}: ${x}`));
    const used = new Set();
    const walk = (n) => (n.k === 'path' && used.add(n.p), (n.c || []).forEach(walk));
    walk(tree);
    const r = sanitizeRoutine({ name: a.name, tree, paths: Object.fromEntries([...used].filter((p) => paths[p]).map((p) => [p, paths[p]])) });
    if (r) out.push(r);
  }
  // paths with no routine: one routine each
  if (!autos.length && !bundles.length) for (const [k, p] of Object.entries(paths)) out.push(sanitizeRoutine({ name: k, tree: { k: 'seq', c: [{ k: 'path', p: k }] }, paths: { [k]: p } }));
  return { routines: out.filter(Boolean), warnings };
}
