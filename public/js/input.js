// Keyboard + gamepad -> one compact input sample per 60 Hz tick (and controller menu navigation).
//
// Controllers can be COMBINED (every pad does everything) or SPLIT like a real drive team: pad 1 is the
// DRIVER (sticks + its buttons), pad 2 the OPERATOR (mechanisms). Button layouts come from the sim's own
// default or from teams' robot code (611: Saxon Robotics' RobotContainer, 526: their RobotContainer).

const SP_KEYS = { Digit1: 'l1', Digit2: 'l2', Digit3: 'l3', Digit4: 'oven', KeyR: 'stow', Numpad1: 'l1', Numpad2: 'l2', Numpad3: 'l3', Numpad4: 'oven' };
const DEAD = 0.12;

const dz = (v) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

// Standard gamepad (Xbox) button indices
export const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, MENU: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
const BTN_NAME = {
  0: 'A',
  1: 'B',
  2: 'X',
  3: 'Y',
  4: 'LB',
  5: 'RB',
  6: 'LT',
  7: 'RT',
  8: 'View',
  9: 'Menu',
  10: 'L-stick click',
  11: 'R-stick click',
  12: 'D-pad up',
  13: 'D-pad down',
  14: 'D-pad left',
  15: 'D-pad right',
};

// Actions: intake / align / score / slow / brake are held; eject, tongue, sp:* and the UI ones fire on press.
// `label` is what the help shows (null = not listed).
const A = (act, label) => ({ act, label });
export const LAYOUTS = {
  sim: {
    name: 'Sim default',
    driver: {
      [BTN.LT]: A('align', 'Auto-align (hold)'),
      [BTN.VIEW]: A('camera', 'Camera'),
      [BTN.L3]: A('orient', 'Field / robot oriented'),
      [BTN.UP]: A('minimap', 'Mini-map'),
    },
    op: {
      [BTN.RT]: A('intake', 'Intake (hold)'),
      [BTN.RB]: A('score', 'Score'),
      [BTN.DOWN]: A('eject', 'Eject'),
      [BTN.R3]: A('tongue', null),
      [BTN.A]: A('sp:l1', 'LEVEL 1'),
      [BTN.B]: A('sp:l2', 'LEVEL 2'),
      [BTN.Y]: A('sp:l3', 'LEVEL 3'),
      [BTN.X]: A('sp:oven', 'OVEN height'),
      [BTN.LB]: A('sp:stow', 'Stow'),
    },
  },
  // Saxon Robotics (611) Bunnybots-2026 RobotContainer: driver port 0, operator port 1
  611: {
    name: 'Team 611 (robot code)',
    driver: {
      [BTN.A]: A('align', 'Table align (hold)'),
      [BTN.LB]: A('align', 'Oven / ramp align (hold)'),
      [BTN.RB]: A('align', 'Pantry / depot align (hold)'),
      [BTN.B]: A('slow', 'Slow mode (hold)'),
      [BTN.X]: A('brake', 'Lock wheels (hold)'),
      [BTN.Y]: A('orient', 'Zero gyro → field / robot oriented'),
      [BTN.VIEW]: A('camera', 'Camera (sim)'),
    },
    op: {
      [BTN.RB]: A('intake', 'Ground intake (hold)'),
      [BTN.B]: A('intake', 'Gripper intake (hold)'),
      [BTN.Y]: A('score', 'Gripper eject → score'),
      [BTN.A]: A('score', 'Trader eject → oven'),
      [BTN.X]: A('eject', 'Trader reverse → eject'),
      [BTN.DOWN]: A('sp:stow', 'Ramp height (stow)'),
      [BTN.LEFT]: A('sp:l1', 'Elevator L1'),
      [BTN.RIGHT]: A('sp:l2', 'Elevator L2'),
      [BTN.UP]: A('sp:l3', 'Elevator L3'),
      [BTN.LB]: A('sp:stow', 'Elevator homing (stow)'),
      [BTN.LT]: A('tongue', null),
      [BTN.RT]: A('tongue', null),
    },
  },
  // Team 526's bindings (from the team): ONE controller does everything
  526: {
    name: 'Team 526',
    driver: {
      [BTN.LEFT]: A('orient', 'Zero gyro → field / robot oriented'),
      [BTN.VIEW]: A('camera', 'Camera (sim)'),
    },
    op: {
      [BTN.LT]: A('intake', 'Slapdown intake (hold)'),
      [BTN.RT]: A('score', 'Slapdown outtake → score'),
      [BTN.LB]: A('hp', 'Beltdexer intake: load from human player (hold)'),
      [BTN.RB]: A('score', 'Beltdexer outtake → score'),
      [BTN.B]: A('sp:stow', 'Stow'),
      [BTN.Y]: A('sp:l1', 'L1'),
      [BTN.X]: A('hp', 'Human player: line up at the depot / ramp (hold)'),
      [BTN.A]: A('sp:oven', 'Gtake (hand-off / oven feed)'),
    },
  },
};

// which layout a robot uses on "auto": Charles / Divebomb run 611's code, 526 runs 526's
export function layoutFor(choice, robot) {
  if (LAYOUTS[choice]) return choice;
  if (robot === 'team' || robot === 'divebomb') return '611';
  if (robot === 'r526') return '526';
  return 'sim';
}

// Inputs each seat owns. Driver: driving + its layout's buttons; operator: its layout's buttons.
const FIELD = { intake: 'in', score: 'sc', eject: 'ej', align: 'al', tongue: 'tg' };
export function roleFields(layoutId, role) {
  const L = LAYOUTS[layoutId] || LAYOUTS.sim;
  const map = role === 'driver' ? L.driver : L.op;
  const f = new Set(role === 'driver' ? ['mx', 'my', 'rot'] : []);
  for (const { act } of Object.values(map)) {
    if (act.startsWith('sp:')) f.add('sp');
    else if (act === 'hp') f.add('al').add('sp');
    else if (FIELD[act]) f.add(FIELD[act]);
  }
  return f;
}

// help rows for a layout: [[controller, button, label]]
export function layoutHelp(layoutId, split) {
  const L = LAYOUTS[layoutId] || LAYOUTS.sim;
  const rows = [
    [split ? 'Driver' : '', 'Left stick', 'Drive'],
    [split ? 'Driver' : '', 'Right stick', 'Rotate'],
  ];
  for (const [role, map] of [
    ['Driver', L.driver],
    ['Operator', L.op],
  ]) {
    for (const [i, { label }] of Object.entries(map)) if (label) rows.push([split ? role : '', BTN_NAME[i], label]);
  }
  rows.push(['', 'Menu', 'Pause / resume']);
  return rows;
}

export class Input {
  constructor() {
    this.keys = new Set();
    this.spHold = 0;
    this.sp = null;
    this.ejectHold = 0;
    this.actions = []; // one-shot UI actions: camera, orient, pause, minimap, chat
    this.padPrev = [];
    this.enabled = true;
    this.padMode = 'combined'; // 'combined' | 'split'
    this.padSwap = false; // split: pad 2 drives, pad 1 operates
    this.layout = 'sim';
    this.padRoles = []; // [{ index, id, role }] for the settings readout
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.keys.clear());
  }

  onKey(e, down) {
    const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA');
    if (typing) return;
    if (!down) {
      this.keys.delete(e.code);
      return;
    }
    if (e.code === 'Escape') this.actions.push('pause');
    if (!this.enabled) return;
    if (['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (SP_KEYS[e.code]) this.setSp(SP_KEYS[e.code]);
    if (e.code === 'KeyG') this.ejectHold = 3;
    if (e.code === 'KeyK') this.tongueHold = 3;
    if (e.code === 'KeyF' || e.code === 'Enter') this.scoreHold = 6; // a quick tap still scores
    if (e.code === 'KeyC') this.actions.push('camera');
    if (e.code === 'KeyV') this.actions.push('orient');
    if (e.code === 'KeyM') this.actions.push('minimap');
    if (e.code === 'KeyT' && this.onChat) {
      e.preventDefault();
      this.onChat();
    }
  }

  setSp(sp) {
    this.sp = sp;
    this.spHold = 10; // repeat for a few ticks so it survives a dropped packet
  }

  // Read every connected controller once per frame. In a match the buttons drive the robot; while a menu is
  // open they navigate it instead (D-pad / left stick to move, A to press, B to go back). Menu = pause.
  pollPads(ui, dt) {
    const pads = (navigator.getGamepads ? [...navigator.getGamepads()] : []).filter((gp) => gp && gp.connected).sort((a, b) => a.index - b.index);
    const state = { lx: 0, ly: 0, rx: 0, intake: false, score: false, align: false, slow: false, brake: false };
    const L = LAYOUTS[this.layout] || LAYOUTS.sim;
    const split = this.padMode === 'split' && pads.length > 1;
    let any = false;
    const splitRole = (k) => (k > 1 ? 'spare' : (k === 0) !== this.padSwap ? 'driver' : 'op');
    this.padRoles = pads.map((gp, k) => ({ index: gp.index, id: gp.id, role: split ? splitRole(k) : 'both' }));
    pads.forEach((gp, k) => {
      const role = this.padRoles[k].role;
      const b = (i) => !!gp.buttons[i]?.pressed || (gp.buttons[i]?.value || 0) > 0.4;
      const prev = this.padPrev[gp.index] || [];
      const edge = (i) => b(i) && !prev[i];
      const lx = dz(gp.axes[0] || 0);
      const ly = dz(gp.axes[1] || 0);
      const rx = dz(gp.axes[2] || 0);
      if (gp.buttons.some((_, i) => b(i)) || lx || ly || rx) any = true;
      if (edge(BTN.MENU)) this.actions.push('pause');
      if (ui) {
        // menu navigation (any controller), with auto-repeat while a direction is held
        const dir = b(12) || ly < -0.6 ? 'up' : b(13) || ly > 0.6 ? 'down' : b(14) || lx < -0.6 ? 'left' : b(15) || lx > 0.6 ? 'right' : null;
        if (k === 0 || dir) {
          if (dir !== this.navDir) {
            this.navDir = dir;
            this.navT = 0.4;
            if (dir) this.actions.push(`ui:${dir}`);
          } else if (dir && (this.navT -= dt) <= 0) {
            this.navT = 0.12;
            this.actions.push(`ui:${dir}`);
          }
        }
        if (edge(0)) this.actions.push('ui:accept');
        if (edge(1)) this.actions.push('ui:back');
      } else if (this.enabled && role !== 'spare') {
        if (role !== 'op') {
          // the driver's sticks (combined: whichever pad is pushed hardest)
          if (Math.hypot(lx, ly) > Math.hypot(state.lx, state.ly)) {
            state.lx = lx;
            state.ly = ly;
          }
          if (Math.abs(rx) > Math.abs(state.rx)) state.rx = rx;
        }
        const maps = role === 'driver' ? [L.driver] : role === 'op' ? [L.op] : [L.driver, L.op];
        const done = new Set();
        for (const map of maps) {
          for (const [i, { act }] of Object.entries(map)) {
            const n = Number(i);
            if (done.has(n)) continue; // combined: the driver's binding wins a shared button
            done.add(n);
            if (act === 'intake' || act === 'align' || act === 'slow' || act === 'brake') {
              if (b(n)) state[act] = true;
            } else if (act === 'hp') {
              // human player: stow the intake and hold auto-align to the DEPOT / RAMP so pieces load into the beltdexer
              if (b(n)) state.align = true;
              if (edge(n)) this.setSp('stow');
            } else if (act === 'score') {
              if (b(n)) state.score = true;
              if (edge(n)) this.scoreHold = 6;
            } else if (!edge(n)) continue;
            else if (act === 'eject') this.ejectHold = 3;
            else if (act === 'tongue') this.tongueHold = 3;
            else if (act.startsWith('sp:')) this.setSp(act.slice(3));
            else this.actions.push(act); // camera / orient / minimap
          }
        }
      }
      this.padPrev[gp.index] = gp.buttons.map((_, i) => b(i));
    });
    if (any) this.usingPad = true;
    this.pad = ui ? null : state;
  }

  takeActions() {
    const a = this.actions;
    this.actions = [];
    return a;
  }

  // forward: unit field vector "away from the driver"; heading: robot heading (robot-oriented mode)
  // role: 'both' (you control everything), 'driver' or 'op' (online, sharing the robot with a teammate)
  sample({ forward, heading, fieldOriented, autoStow, role = 'both' }) {
    const k = this.enabled ? this.keys : new Set();
    let fwd = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    let strafe = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    let rot = (k.has('KeyQ') || k.has('ArrowLeft') || k.has('KeyJ') ? 1 : 0) - (k.has('KeyE') || k.has('ArrowRight') || k.has('KeyL') ? 1 : 0);
    let intake = k.has('ShiftLeft') || k.has('ShiftRight');
    let align = k.has('Space');
    let score = k.has('KeyF') || k.has('Enter') || this.scoreHold > 0;
    if (this.scoreHold > 0) this.scoreHold--;
    const kbd = Math.hypot(fwd, strafe);
    if (kbd > 1) {
      fwd /= kbd;
      strafe /= kbd;
    }

    // controller (polled once per frame in pollPads)
    const p = this.pad;
    let scale = 1;
    if (this.enabled && p) {
      if (Math.hypot(p.lx, p.ly) > 0) {
        fwd = -p.ly;
        strafe = p.lx;
      }
      if (p.rx) rot = -p.rx;
      intake ||= p.intake;
      score ||= p.score;
      align ||= p.align;
      if (p.slow) scale = 0.4;
      if (p.brake) scale = 0;
    }

    let fx;
    let fy;
    if (fieldOriented) {
      fx = forward[0];
      fy = forward[1];
    } else {
      fx = Math.cos(heading);
      fy = Math.sin(heading);
    }
    // right-hand vector = forward x up
    const rx2 = fy;
    const ry2 = -fx;
    const mx = (fx * fwd + rx2 * strafe) * scale;
    const my = (fy * fwd + ry2 * strafe) * scale;

    const out = { mx: round(mx), my: round(my), rot: round(rot * scale), in: intake, sc: score, ej: this.ejectHold > 0, al: align, tg: this.tongueHold > 0, as: autoStow };
    if (this.tongueHold > 0) this.tongueHold--;
    if (this.spHold > 0) {
      out.sp = this.sp;
      this.spHold--;
    }
    if (this.ejectHold > 0) this.ejectHold--;
    if (role !== 'both') {
      // sharing the robot: only send what this seat controls (the server adds the two together)
      const keep = roleFields(this.layout, role);
      for (const f of ['mx', 'my', 'rot']) if (!keep.has(f)) out[f] = 0;
      for (const f of ['in', 'sc', 'ej', 'al', 'tg']) if (!keep.has(f)) out[f] = false;
      if (!keep.has('sp')) delete out.sp;
    }
    return out;
  }
}

const round = (v) => Math.round(v * 1000) / 1000;
