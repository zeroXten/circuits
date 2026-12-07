'use strict';
/*
 * Component library for Circuit Playground.
 *
 * Every component type describes:
 *   label, icon, cat, color, w, h, desc   – how it looks in the palette / on the board
 *   inputs, outputs                        – ports: { id, type: 'sig'|'keys'|'num', label?, y? }
 *   init()                                 – starting state (saved with the circuit)
 *   eval(c, inputs, ctx)  -> outputs       – pure-ish: called repeatedly until the circuit settles
 *   commit(c, inputs, ctx)                 – once per tick after settling (edge detection, sound)
 *   draw(c, io, ctx)      -> svg string    – inside of the component body
 *   onClick(c, ctx)                        – tap on the body (without dragging)
 *   onAct(c, act, data, ctx) / onActUp     – press on an element marked data-act="..."
 *   onKey(c, port, key, ctx)               – a key event arrives on a 'keys' input
 */

const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// The palette, grouped by what each part does. Parts appear in the order listed.
const CATEGORIES = [
  { id: 'power', name: 'Power', color: '#f5a000', items: ['battery'] },
  { id: 'inputs', name: 'Inputs', color: '#ff8a3d', items: ['onoff', 'switch', 'button', 'key', 'selector2', 'selector', 'selector4', 'keypad', 'dial'] },
  { id: 'sensors', name: 'Sensors', color: '#00a99d', items: ['lightsensor', 'doorsensor'] },
  { id: 'outputs', name: 'Outputs', color: '#ffc83d', items: ['bulb', 'buzzer', 'lcd', 'dicescreen', 'chest'] },
  { id: 'logic', name: 'Logic Gates', color: '#3dbbff', items: ['and', 'or', 'xor', 'not', 'nand', 'nor'] },
  { id: 'timing', name: 'Timing', color: '#e86a92', items: ['clock', 'ticker', 'timer', 'delay', 'seq3', 'seq4', 'stopwatch'] },
  { id: 'chips', name: 'Chips', color: '#8a63ff', items: ['calculator', 'memory', 'adder', 'compare', 'counter', 'toggle', 'random', 'codelock'] },
  { id: 'wiring', name: 'Converters & Wiring', color: '#2bb673', items: ['bits2num', 'num2bits', 'crossover'] },
  { id: 'kit', name: 'Robot Kit', color: '#e8590c', items: ['chassis2', 'chassis4', 'chassisCar', 'kitBattery', 'driver', 'motor', 'wheel', 'servo', 'kitBump', 'kitLine', 'kitLight', 'kitDist'] },
  { id: 'robots', name: 'Ready-made Robots', color: '#0a8fd1', items: ['bot', 'car'] },
  { id: 'computer', name: 'Computer Parts', color: '#d9480f', items: ['program', 'pc', 'decoder', 'register', 'alu', 'picker'] },
  { id: 'layout', name: 'Labels, Notes & Boxes', color: '#5b6b8c', items: ['label', 'note', 'box', 'pcb'] },
];

/* ---------- helpers ---------- */

// Format a number so it fits on an 8-digit screen.
function fmtNum(n) {
  if (n === null || n === undefined) return '';
  if (typeof n !== 'number' || !isFinite(n)) return 'Err';
  const fits = s => !s.includes('e') && s.replace('.', '').length <= 8;
  let s = String(parseFloat(n.toPrecision(10)));
  if (fits(s)) return s;
  for (let p = 8; p >= 1; p--) {
    s = String(parseFloat(n.toPrecision(p)));
    if (fits(s)) return s;
  }
  return 'Err';
}

const SEGS = {
  '0': 'abcdef', '1': 'bc', '2': 'abdeg', '3': 'abcdg', '4': 'bcfg', '5': 'acdfg', '6': 'acdefg',
  '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', '-': 'g', 'E': 'adefg', 'r': 'eg', ' ': '',
};

// Draw a string as seven-segment digits, right aligned in `cells` cells.
function sevenSeg(str, x, y, cells = 8) {
  const cw = 16, ch = 30, gap = 6, t = 3.5, h2 = ch / 2;
  const on = '#1f2d12', off = 'rgba(31,45,18,.08)';
  const items = [];
  for (const chr of str) {
    if (chr === '.') {
      if (items.length) items[items.length - 1].dp = true; else items.push({ c: '0', dp: true });
    } else items.push({ c: chr, dp: false });
  }
  while (items.length < cells) items.unshift({ c: ' ', dp: false });
  let out = '';
  items.slice(-cells).forEach((it, i) => {
    const ox = x + i * (cw + gap), oy = y, lit = SEGS[it.c] ?? '';
    const seg = {
      a: [ox + 2, oy, cw - 4, t], b: [ox + cw - t, oy + 2, t, h2 - 3], c: [ox + cw - t, oy + h2 + 1, t, h2 - 3],
      d: [ox + 2, oy + ch - t, cw - 4, t], e: [ox, oy + h2 + 1, t, h2 - 3], f: [ox, oy + 2, t, h2 - 3],
      g: [ox + 2, oy + h2 - t / 2, cw - 4, t],
    };
    for (const k in seg) {
      const [sx, sy, sw, sh] = seg[k];
      out += `<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="1.5" fill="${lit.includes(k) ? on : off}"/>`;
    }
    out += `<circle cx="${ox + cw + 3}" cy="${oy + ch - 2}" r="2" fill="${it.dp ? on : off}"/>`;
  });
  return out;
}

// A little press-able button inside a component.
function btn(act, label, x, y, w, h = 26, fill = '#fff') {
  return `<g data-act="${act}" class="key"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${fill}" stroke="#2e3150" stroke-width="2"/>` +
    `<text x="${x + w / 2}" y="${y + h / 2 + 5}" text-anchor="middle" class="t-key">${label}</text></g>`;
}

/* ---------- calculator brain ---------- */

function calcReset() { return { entry: '0', acc: null, op: null, typing: false, fresh: false }; }

function calcApply(a, op, b) {
  switch (op) {
    case '+': return a + b;
    case '−': return a - b;
    case '×': return a * b;
    case '÷': return b === 0 ? NaN : a / b;
  }
  return b;
}

function calcFinish(s) {
  s.entry = fmtNum(s.acc);
  s.typing = false;
  s.fresh = false;
  if (s.entry === 'Err') { s.acc = null; s.op = null; }
}

// A number arriving on the recall plug is used as if it had been typed.
function calcLoad(s, v) { s.entry = fmtNum(v); s.typing = false; s.fresh = true; }

function calcKey(s, key) {
  if (key === 'C') { Object.assign(s, calcReset()); return; }
  if (/^[0-9.]$/.test(key)) {
    if (!s.typing) { s.entry = key === '.' ? '0.' : key; s.typing = true; s.fresh = true; return; }
    if (key === '.' && s.entry.includes('.')) return;
    if (s.entry.replace(/[-.]/g, '').length >= 8) return;
    s.entry = (s.entry === '0' && key !== '.') ? key : s.entry + key;
    return;
  }
  if (s.entry === 'Err') return;
  if ('+−×÷'.includes(key)) {
    const v = parseFloat(s.entry);
    if (s.op && s.fresh) s.acc = calcApply(s.acc, s.op, v);
    else if (!s.op) s.acc = v;
    s.op = key;
    calcFinish(s);
    return;
  }
  if (key === '=' && s.op) {
    const v = s.fresh ? parseFloat(s.entry) : s.acc;
    s.acc = calcApply(s.acc, s.op, v);
    s.op = null;
    calcFinish(s);
  }
}

/* ---------- gates ---------- */

function gate(name, color, fn, two, desc) {
  return {
    label: name + ' gate', icon: name, iconText: true, color, w: 96, h: 64, desc,
    inputs: two ? [{ id: 'a', type: 'sig' }, { id: 'b', type: 'sig' }] : [{ id: 'a', type: 'sig' }],
    outputs: [{ id: 'out', type: 'sig' }],
    eval: (c, i) => ({ out: fn(!!i.a, !!i.b) }),
    draw: () => `<text x="48" y="41" class="t-big" text-anchor="middle">${name}</text>`,
  };
}

const KEY_ROWS = [['7', '8', '9', '÷'], ['4', '5', '6', '×'], ['1', '2', '3', '−'], ['C', '0', '.', '+'], ['=']];
const BULB_COLORS = ['#ffd93d', '#ff5c5c', '#4dd86b', '#4db8ff', '#c77dff'];
const sig = (id, label, y) => ({ id, type: 'sig', label, y });
const num = (id, label, y) => ({ id, type: 'num', label, y });

/* ---------- selectors and sequencers come in sizes ---------- */

const range = n => Array.from({ length: n }, (_, k) => k);

// Seconds from a number plug, or a default when nothing sensible is plugged in.
const secsOf = (v, def) => (typeof v === 'number' && isFinite(v) && v > 0 ? Math.min(v, 99) : def);

function selectorType(n) {
  const h = n === 4 ? 120 : 100;
  return {
    label: `${n}-Way Selector`, icon: '🔀', color: '#ff8a3d', w: 100, h,
    desc: `Tap to turn the knob. Power coming in goes out of the one plug (of ${n}) the knob points at.`,
    inputs: [sig('in')], outputs: range(n).map(k => sig('o' + (k + 1), String(k + 1))),
    init: () => ({ pos: 0 }),
    eval: (c, i) => {
      const o = {};
      range(n).forEach(k => { o['o' + (k + 1)] = !!i.in && c.state.pos % n === k; });
      return o;
    },
    onClick: c => { c.state.pos = (c.state.pos + 1) % n; },
    draw: (c, io) => {
      const cx = 44, cy = h / 2, ty = h * ((c.state.pos % n) + 1) / (n + 1);
      const a = Math.atan2(ty - cy, 100 - cx), live = io.in.in;
      const ex = cx + Math.cos(a) * 18, ey = cy + Math.sin(a) * 18;
      return `<circle cx="${cx}" cy="${cy}" r="24" fill="#2e3150"/>` +
        `<circle cx="${cx}" cy="${cy}" r="19" fill="#fff"/>` +
        `<line x1="${cx}" y1="${cy}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${live ? '#ffb800' : '#2e3150'}" stroke-width="6" stroke-linecap="round"/>` +
        `<circle cx="${cx}" cy="${cy}" r="5" fill="#2e3150"/>` +
        `<text x="${cx}" y="${h - 8}" class="t-tiny" text-anchor="middle">tap to turn</text>`;
    },
  };
}

function sequencerType(n) {
  const h = n * 26 + 24;
  return {
    label: `${n}-Step Sequencer`, icon: n === 3 ? '1→2→3' : '1→2→3→4', iconText: true, color: '#e86a92', w: 110, h,
    desc: `Each time its step plug turns ON, it moves to the next of its ${n} outputs, then starts again. Reset goes back to 1.`,
    inputs: [sig('step', 'step', h / 3), sig('reset', 'reset', 2 * h / 3)],
    outputs: range(n).map(k => sig('s' + (k + 1), String(k + 1))),
    init: () => ({ pos: 0, prev: false }),
    eval: c => {
      const o = {};
      range(n).forEach(k => { o['s' + (k + 1)] = c.state.pos === k; });
      return o;
    },
    commit: (c, i) => {
      const v = !!i.step;
      if (i.reset) c.state.pos = 0;
      else if (v && !c.state.prev) c.state.pos = (c.state.pos + 1) % n;
      c.state.prev = v;
    },
    draw: c => range(n).map(k => {
      const y = h * (k + 1) / (n + 1), on = c.state.pos === k;
      return `<circle cx="72" cy="${y}" r="8" fill="${on ? '#ffcf33' : 'rgba(255,255,255,.3)'}" stroke="#fff" stroke-width="2"/>`;
    }).join(''),
  };
}

// Little drawing of a progress bar for the timing chips.
function bar(x, y, w, frac) {
  const f = Math.max(0, Math.min(1, frac));
  return `<rect x="${x}" y="${y}" width="${w}" height="8" rx="4" fill="rgba(255,255,255,.3)"/>` +
    (f > 0 ? `<rect x="${x}" y="${y}" width="${(w * f).toFixed(1)}" height="8" rx="4" fill="#fff"/>` : '');
}

// The numbers a Random chip can pick: from, from+step, … up to `to` (1 to 6 when nothing is plugged in).
function randomRange(i) {
  const n = v => (typeof v === 'number' && isFinite(v) ? v : null);
  let from = n(i.from) ?? 1, to = n(i.to) ?? 6, step = n(i.step) ?? 1;
  if (to < from) [from, to] = [to, from];
  if (step <= 0) step = 1;
  return { from, to, step };
}

function randomPick({ from, to, step }) {
  const count = Math.min(10000, Math.floor((to - from) / step + 1e-9) + 1);
  return parseFloat((from + step * Math.floor(Math.random() * count)).toPrecision(10));
}

/* ---------- robots ---------- */

// Two kinds of wire just for robot kits: power (from a battery pack, through a motor driver, to a
// motor) and axles (a motor's spinning shaft, to a wheel).
const pwr = (id, label, y) => ({ id, type: 'pwr', label, y });
const axle = (id, label, y) => ({ id, type: 'axle', label, y });
// A steering rod: from a steering servo to a car's front wheels. It carries how far to turn (-1 to 1).
const rod = (id, label, y) => ({ id, type: 'rod', label, y });

// Mounting spots on a robot chassis, in the chassis's own coordinates (the front of the robot is at
// the top). `pos` and `dir` say where that spot is on the real robot: pos is [forwards, rightwards]
// from the centre in tiles, and dir is which way a sensor there faces (radians, 0 = straight ahead).
const KIT_COLS = [[20, 190], [200, 400], [410, 580]], KIT_ROWS = [[40, 170], [180, 310], [320, 450]];
const zone = (col, row, name, label, pos, dir, wheel) => ({
  name, label, x0: KIT_COLS[col][0], x1: KIT_COLS[col][1], y0: KIT_ROWS[row][0], y1: KIT_ROWS[row][1], pos, dir, wheel,
});
const half = (z, side, name, label, pos) => ({ ...z, name, label, pos, x0: side ? z.x0 + 102 : z.x0, x1: side ? z.x1 : z.x0 + 98 });
const UNDER = zone(1, 1, 'under', '', [0.3, 0], 0);
const CHASSIS_ZONES = {
  chassis2: [
    zone(0, 0, 'frontL', 'Front left', [0.27, -0.27], -0.6), zone(1, 0, 'front', 'Front', [0.38, 0], 0), zone(2, 0, 'frontR', 'Front right', [0.27, 0.27], 0.6),
    zone(0, 1, 'wheelL', 'Left wheel', [0, -0.38], 0, 'L'), half(UNDER, 0, 'underL', 'Under left', [0.3, -0.21]),
    half(UNDER, 1, 'underR', 'Under right', [0.3, 0.21]), zone(2, 1, 'wheelR', 'Right wheel', [0, 0.38], 0, 'R'),
    zone(0, 2, 'sideL', 'Left side', [0, -0.38], -Math.PI / 2), zone(1, 2, 'back', 'Back', [-0.38, 0], Math.PI), zone(2, 2, 'sideR', 'Right side', [0, 0.38], Math.PI / 2),
  ],
  chassis4: [
    zone(0, 0, 'wheelFL', 'Front left wheel', [0.28, -0.38], 0, 'L'), zone(1, 0, 'front', 'Front', [0.38, 0], 0), zone(2, 0, 'wheelFR', 'Front right wheel', [0.28, 0.38], 0, 'R'),
    zone(0, 1, 'sideL', 'Left side', [0, -0.38], -Math.PI / 2), half(UNDER, 0, 'underL', 'Under left', [0.3, -0.21]),
    half(UNDER, 1, 'underR', 'Under right', [0.3, 0.21]), zone(2, 1, 'sideR', 'Right side', [0, 0.38], Math.PI / 2),
    zone(0, 2, 'wheelBL', 'Back left wheel', [-0.28, -0.38], 0, 'L'), zone(1, 2, 'back', 'Back', [-0.38, 0], Math.PI), zone(2, 2, 'wheelBR', 'Back right wheel', [-0.28, 0.38], 0, 'R'),
  ],
};
// A car: sensors along the front, steerable front wheels either side of the steering spot, and
// driven back wheels. `steer: true` marks the front wheel spots.
CHASSIS_ZONES.chassisCar = [
  zone(0, 0, 'frontL', 'Front left', [0.27, -0.27], -0.6), zone(1, 0, 'front', 'Front', [0.38, 0], 0), zone(2, 0, 'frontR', 'Front right', [0.27, 0.27], 0.6),
  { ...zone(0, 1, 'wheelFL', 'Front left wheel (steers)', [0.25, -0.38], 0, 'L'), steer: true }, zone(1, 1, 'steer', 'Steering', [0.2, 0], 0),
  { ...zone(2, 1, 'wheelFR', 'Front right wheel (steers)', [0.25, 0.38], 0, 'R'), steer: true },
  zone(0, 2, 'wheelBL', 'Back left wheel', [-0.25, -0.38], 0, 'L'), half(zone(1, 2, 'under', '', [0, 0], 0), 0, 'underL', 'Under left', [-0.1, -0.21]),
  half(zone(1, 2, 'under', '', [0, 0], 0), 1, 'underR', 'Under right', [-0.1, 0.21]), zone(2, 2, 'wheelBR', 'Back right wheel', [-0.25, 0.38], 0, 'R'),
];

// Which mounting spot (if any) a part sits in: the zone its middle is over.
function mountZone(chassis, part) {
  const T = TYPES[part.type], cx = part.x - chassis.x + T.w / 2, cy = part.y - chassis.y + T.h / 2;
  return (CHASSIS_ZONES[chassis.type] || []).find(z => cx >= z.x0 && cx < z.x1 && cy >= z.y0 && cy < z.y1) || null;
}

function chassisType(kind) {
  const four = kind === 'chassis4', car = kind === 'chassisCar';
  return {
    label: car ? 'Car Chassis' : four ? 'Four-Wheel Chassis' : 'Two-Wheel Chassis', icon: car ? '🚗' : four ? '🚙' : '🛞',
    color: '#e8590c', w: 600, h: 670, frameless: true, container: true,
    desc: car
      ? 'The body of a car. The back wheels drive it (join them to a motor), and the front wheels steer (join them to a Steering Servo on the steering spot). It can\'t spin on the spot: it turns in a curve.'
      : four
      ? 'The body of a four-wheel robot. Drop wheels on the four wheel spots and sensors on the others. Wheels on each side work together, like a tank.'
      : 'The body of a two-wheel robot (with a little ball wheel at the back). Drop wheels on the wheel spots, sensors where you want them to look, and motors and electronics in the bay.',
    inputs: [], outputs: [],
    init: () => ({ members: [] }),
    draw: (c, io, ctx) => {
      const W = 600, H = 670, zones = CHASSIS_ZONES[kind], filled = ctx.mounted(c);
      let out = `<rect class="boxfill" width="${W}" height="${H}" rx="16"/><rect class="boxframe" width="${W}" height="${H}" rx="16"/>` +
        `<path class="boxtitle kit" d="M0,16 a16,16 0 0 1 16,-16 h${W - 32} a16,16 0 0 1 16,16 v14 h-${W} z"/>` +
        `<text x="14" y="21" class="t-tag" data-rename="1">${esc(c.name || TYPES[kind].label)} · front ▲</text>`;
      // The robot's body seen from above, behind the mounting spots.
      out += car
        ? `<path d="M110,40 Q300,10 490,40 L540,440 Q300,470 60,440 Z" class="kit-body"/>`
        : four
        ? `<rect x="60" y="36" width="480" height="418" rx="40" class="kit-body"/>`
        : `<ellipse cx="300" cy="245" rx="250" ry="212" class="kit-body"/><circle cx="300" cy="430" r="16" class="kit-caster"/>`;
      for (const z of zones) {
        const used = filled.has(z.name);
        out += `<rect x="${z.x0}" y="${z.y0}" width="${z.x1 - z.x0}" height="${z.y1 - z.y0}" rx="10" class="kit-zone${z.wheel || z.name === 'steer' ? ' wheel' : ''}${used ? ' used' : ''}"/>` +
          `<text x="${(z.x0 + z.x1) / 2}" y="${z.y1 - 8}" class="t-zone" text-anchor="middle">${z.label}</text>`;
      }
      out += `<rect x="20" y="460" width="560" height="190" rx="10" class="kit-zone bay"/>` +
        `<text x="300" y="642" class="t-zone" text-anchor="middle">Electronics bay: battery, motor driver, motors</text>`;
      return out;
    },
  };
}

// The sensor plugs every robot chassis has (the Arena works out their values; see arena.js).
const ROBOT_SENSORS = [
  sig('bumpL', 'bump L', 20), sig('bumpR', 'bump R', 42), sig('lineL', 'line L', 64), sig('lineR', 'line R', 86),
  sig('light', 'light', 108), sig('wallL', 'wall L', 130), sig('wallR', 'wall R', 152), num('dist', 'dist', 174),
];
function robotSenses(c, ctx) {
  const s = ctx.rt(c).sense || {};
  return {
    bumpL: !!s.bumpL, bumpR: !!s.bumpR, lineL: !!s.lineL, lineR: !!s.lineR,
    light: !!s.light, wallL: !!s.wallL, wallR: !!s.wallR, dist: typeof s.dist === 'number' ? s.dist : null,
  };
}

/* ---------- the 4-bit computer ---------- */

// The instructions a Program Card can hold. `n` says whether the instruction uses a number.
const OPS = [
  { name: 'HALT', n: false, help: 'stop' },
  { name: 'LOAD', n: true, help: 'put the number in the register' },
  { name: 'ADD', n: true, help: 'add the number' },
  { name: 'SUB', n: true, help: 'take away the number' },
  { name: 'OUT', n: false, help: 'show the register on the screen' },
  { name: 'JUMP', n: true, help: 'go to that line' },
  { name: 'JUMP IF 0', n: true, help: 'go to that line if the register is 0' },
  { name: 'NOTHING', n: false, help: 'do nothing' },
];

const PROGRAMS = {
  countdown: { name: 'Countdown 9 to 0', rows: [[1, 9], [4], [3, 1], [6, 5], [5, 1], [4], [0]] },
  add: { name: 'Add 3 + 4', rows: [[1, 3], [2, 4], [4], [0]] },
  count: { name: 'Count up forever', rows: [[1, 0], [4], [2, 1], [5, 1]] },
  threes: { name: 'Three times table', rows: [[1, 0], [2, 3], [4], [5, 1]] },
  // Light shows: with the output wired to lights through Number → Bits, each OUT is a pattern.
  bounce: { name: 'Lights: bouncing light', rows: [[1, 1], [4], [1, 2], [4], [1, 4], [4], [1, 8], [4], [1, 4], [4], [1, 2], [4], [5, 0]] },
  fill: { name: 'Lights: fill up and empty', rows: [[1, 1], [4], [2, 2], [4], [2, 4], [4], [2, 8], [4], [1, 0], [4], [5, 0]] },
  flash: { name: 'Lights: flash all on and off', rows: [[1, 15], [4], [1, 0], [4], [5, 0]] },
  wigwag: { name: 'Lights: wig-wag', rows: [[1, 5], [4], [1, 10], [4], [5, 0]] },
  blank: { name: 'Empty card', rows: [] },
};

function programRows(key) {
  const rows = PROGRAMS[key].rows.map(([op, n = 0]) => ({ op, n }));
  while (rows.length < 16) rows.push({ op: 0, n: 0 });
  return rows;
}

// The icons a note can show; tapping the icon moves to the next one.
const NOTE_ICONS = ['', '❓', 'ℹ️', '💡', '👉', '⚠️', '⭐'];

const nib = v => (typeof v === 'number' && isFinite(v) ? ((Math.floor(v) % 16) + 16) % 16 : 0);

const PIPS = { 1: [[1, 1]], 2: [[0, 0], [2, 2]], 3: [[0, 0], [1, 1], [2, 2]], 4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]], 6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]] };

/* ---------- the library ---------- */

const TYPES = {
  /* Power & switches */
  battery: {
    label: 'Battery', icon: '🔋', color: '#f5a000', w: 90, h: 56,
    desc: 'Gives power to your circuit.',
    inputs: [], outputs: [sig('out')],
    eval: () => ({ out: true }),
    draw: () => `<rect x="14" y="17" width="52" height="22" rx="5" fill="#2e3150"/><rect x="66" y="23" width="6" height="10" rx="2" fill="#2e3150"/>` +
      `<rect x="17" y="20" width="16" height="16" rx="3" fill="#7dff8a"/><rect x="35" y="20" width="14" height="16" rx="3" fill="#7dff8a" opacity=".7"/>` +
      `<text x="58" y="33" class="t-tag" text-anchor="middle">+</text>`,
  },
  switch: {
    label: 'Switch', icon: '🎚️', color: '#ff8a3d', w: 100, h: 60,
    desc: 'Tap it to turn it ON or OFF. Power only gets through when it is ON.',
    inputs: [sig('in')], outputs: [sig('out')],
    init: () => ({ on: false }),
    eval: (c, i) => ({ out: !!i.in && c.state.on }),
    onClick: c => { c.state.on = !c.state.on; },
    draw: (c, io) => {
      const on = c.state.on, col = on && io.in.in ? '#ffcf33' : '#2e3150';
      return `<circle cx="24" cy="40" r="6" fill="#2e3150"/><circle cx="76" cy="40" r="6" fill="#2e3150"/>` +
        `<line x1="24" y1="40" x2="${on ? 76 : 66}" y2="${on ? 40 : 14}" stroke="${col}" stroke-width="7" stroke-linecap="round"/>` +
        `<text x="10" y="18" class="t-tag">${on ? 'ON' : 'OFF'}</text>`;
    },
  },
  // A key on the real keyboard: ON while it's held. Several can be held at once (F and J together).
  key: {
    label: 'Keyboard Key', icon: '⌨️', color: '#ff8a3d', w: 96, h: 70,
    desc: 'ON while you hold its key down on your keyboard. Tap it, then press the key you want it to use. It has its own power, and you can hold several keys at once.',
    inputs: [], outputs: [sig('out')],
    init: () => ({ code: 'KeyF', label: 'F' }),
    eval: (c, i, ctx) => ({ out: ctx.keyHeld(c.state.code) }),
    onClick: (c, ctx) => ctx.chooseKey(c),
    draw: (c, io, ctx) => {
      const listening = ctx.choosingKey(c), down = io.out.out, label = esc(c.state.label);
      return `<rect x="22" y="${down ? 12 : 8}" width="52" height="${down ? 40 : 44}" rx="9" fill="${down ? '#ffcf33' : '#fff'}" stroke="#2e3150" stroke-width="3"/>` +
        `<text x="48" y="${down ? 40 : 38}" text-anchor="middle" class="t-keycap" style="font-size:${label.length > 2 ? 12 : 22}px">${listening ? '?' : label}</text>` +
        `<text x="48" y="64" class="t-tiny" text-anchor="middle">${listening ? 'press a key…' : 'tap to change'}</text>`;
    },
  },
  // A switch with its own power, so circuits with lots of inputs don't need a battery wire to each one.
  onoff: {
    label: 'On/Off Switch', icon: '🔛', color: '#ff8a3d', w: 90, h: 56,
    desc: 'A switch with its own little battery inside. Tap it to turn it ON or OFF. Handy when you need lots of inputs.',
    inputs: [], outputs: [sig('out')],
    init: () => ({ on: false }),
    eval: c => ({ out: c.state.on }),
    onClick: c => { c.state.on = !c.state.on; },
    draw: c => {
      const on = c.state.on;
      return `<rect x="14" y="16" width="50" height="26" rx="13" fill="${on ? '#ffcf33' : '#2e3150'}"/>` +
        `<circle cx="${on ? 51 : 27}" cy="29" r="10" fill="#fff"/>` +
        `<text x="39" y="54" class="t-tiny" text-anchor="middle">${on ? 'ON' : 'OFF'}</text>`;
    },
  },
  button: {
    label: 'Push Button', icon: '🔴', color: '#ff8a3d', w: 80, h: 72,
    desc: 'Power gets through only while you hold it down.',
    inputs: [sig('in')], outputs: [sig('out')],
    // Even a very quick tap stays pressed for a moment, so the rest of the circuit sees it.
    eval: (c, i, ctx) => { const r = ctx.rt(c); return { out: !!i.in && (!!r.pressed || ctx.now - (r.pressedAt || -1e9) < 150) }; },
    onAct: (c, act, d, ctx) => { const r = ctx.rt(c); r.pressed = true; r.pressedAt = performance.now(); },
    onActUp: (c, act, d, ctx) => { ctx.rt(c).pressed = false; },
    draw: (c, io, ctx) => {
      const r = ctx.rt(c), p = r.pressed || ctx.now - (r.pressedAt || -1e9) < 150;
      return `<g data-act="hold" class="key"><circle cx="40" cy="38" r="25" fill="#2e3150"/>` +
        `<circle cx="40" cy="${p ? 39 : 34}" r="19" fill="${p ? '#d93636' : '#ff4d4d'}" stroke="#fff" stroke-width="3"/></g>`;
    },
  },
  selector2: selectorType(2),
  selector: selectorType(3),
  selector4: selectorType(4),
  clock: {
    label: 'Blinker', icon: '⏱️', color: '#e86a92', w: 100, h: 64,
    desc: 'Turns ON and OFF by itself, over and over. Tap to change the speed.',
    inputs: [], outputs: [sig('out')],
    init: () => ({ speed: 1 }),
    eval: (c, i, ctx) => { const period = [1600, 1000, 500][c.state.speed]; return { out: (ctx.now % period) < period / 2 }; },
    onClick: c => { c.state.speed = (c.state.speed + 1) % 3; },
    draw: (c, io) => {
      const on = io.out.out;
      return (on ? '<circle cx="32" cy="32" r="22" fill="#ff4d4d" opacity=".3"/>' : '') +
        `<circle cx="32" cy="32" r="14" fill="${on ? '#ff4d4d' : '#6b2a2a'}" stroke="#fff" stroke-width="3"/>` +
        `<text x="70" y="30" class="t-tag" text-anchor="middle">${['slow', 'mid', 'fast'][c.state.speed]}</text>` +
        `<text x="70" y="45" class="t-tiny" text-anchor="middle">tap me</text>`;
    },
  },

  /* Lights & sounds */
  bulb: {
    label: 'Light Bulb', icon: '💡', color: '#4a4e75', w: 76, h: 84,
    desc: 'Lights up when power reaches it. Tap to change its colour.',
    inputs: [sig('in')], outputs: [],
    init: () => ({ color: 0 }),
    onClick: c => { c.state.color = (c.state.color + 1) % BULB_COLORS.length; },
    draw: (c, io) => {
      const on = io.in.in, col = BULB_COLORS[c.state.color];
      return (on ? `<circle cx="38" cy="34" r="36" fill="${col}" opacity=".3"/>` : '') +
        `<circle cx="38" cy="34" r="20" fill="${on ? col : '#e4e6ef'}" stroke="${on ? '#fff' : col}" stroke-width="3"/>` +
        `<rect x="29" y="55" width="18" height="14" rx="3" fill="#9aa0b8"/><path d="M31 60h14M31 65h14" stroke="#6d7290" stroke-width="2"/>`;
    },
  },
  buzzer: {
    label: 'Buzzer', icon: '🔔', color: '#4a4e75', w: 84, h: 64,
    desc: 'Beeps when power reaches it.',
    inputs: [sig('in')], outputs: [],
    commit: (c, i, ctx) => ctx.tone(c, !!i.in),
    draw: (c, io) => `<text x="36" y="43" font-size="28" text-anchor="middle">🔔</text>` +
      (io.in.in ? '<path d="M58 22q8 10 0 20M66 16q12 16 0 32" stroke="#ffcf33" stroke-width="3" fill="none" stroke-linecap="round"/>' : ''),
  },
  lcd: {
    label: 'Number Screen', icon: '📟', color: '#4a4e75', w: 210, h: 70,
    desc: 'Shows the number on its wire.',
    inputs: [num('in')], outputs: [],
    draw: (c, io) => `<rect x="12" y="12" width="186" height="46" rx="6" fill="#b9d98b" stroke="#2e3150" stroke-width="2"/>` +
      sevenSeg(fmtNum(io.in.in), 20, 20),
  },

  /* Logic gates */
  and: gate('AND', '#2f9be0', (a, b) => a && b, true, 'ON only when BOTH inputs are ON.'),
  or: gate('OR', '#25b7a8', (a, b) => a || b, true, 'ON when EITHER input is ON (or both).'),
  xor: gate('XOR', '#6a7cff', (a, b) => a !== b, true, 'ON when the two inputs are DIFFERENT.'),
  not: gate('NOT', '#e0559b', a => !a, false, 'Flips it! ON becomes OFF, OFF becomes ON.'),
  nand: gate('NAND', '#1f7fbf', (a, b) => !(a && b), true, 'NOT-AND: OFF only when BOTH inputs are ON. Every other gate can be built from NANDs!'),
  nor: gate('NOR', '#1c9488', (a, b) => !(a || b), true, 'NOT-OR: ON only when BOTH inputs are OFF.'),

  /* Smart chips */
  keypad: {
    label: 'Keypad', icon: '🔢', color: '#ff8a3d', w: 186, h: 198,
    desc: 'Press the keys to send them down the green keys wire. Your keyboard works too!',
    inputs: [], outputs: [{ id: 'keys', type: 'keys' }],
    onAct: (c, act, d, ctx) => { if (act === 'key') ctx.pressKey(c, d.key); },
    draw: (c, io, ctx) => {
      const f = ctx.rt(c).flash, lit = f && ctx.now - f.t < 160 ? f.key : null;
      let s = '';
      KEY_ROWS.forEach((row, ri) => {
        const kw = (162 - (row.length - 1) * 6) / row.length;
        row.forEach((k, ki) => {
          const x = 12 + ki * (kw + 6), y = 12 + ri * 36;
          const fill = k === lit ? '#ffe066' : '÷×−+='.includes(k) ? '#ffb13d' : k === 'C' ? '#ff7b7b' : '#fff';
          s += btn('key" data-key="' + k, k, x, y, kw, 30, fill);
        });
      });
      return s;
    },
  },
  calculator: {
    label: 'Calculator Chip', icon: '🧮', color: '#8a63ff', w: 140, h: 110,
    desc: 'The brain! Send it keys and it works out the answer. A number arriving on its recall plug is used as if you typed it.',
    inputs: [{ id: 'keys', type: 'keys', label: 'keys', y: 32 }, num('recall', 'recall', 80)],
    outputs: [num('out', 'answer', 56)],
    init: calcReset,
    eval: c => ({ out: c.state.entry === 'Err' ? NaN : parseFloat(c.state.entry) }),
    onKey: (c, port, key) => calcKey(c.state, key),
    commit: (c, i, ctx) => {
      const r = ctx.rt(c), v = i.recall;
      if (typeof v === 'number' && isFinite(v) && !Object.is(v, r.lastRecall)) calcLoad(c.state, v);
      r.lastRecall = v;
    },
    draw: c => {
      const s = c.state, pend = s.op ? `${fmtNum(s.acc)} ${s.op}` : '';
      return `<text x="64" y="66" font-size="34" text-anchor="middle">🧮</text>` +
        `<text x="70" y="100" class="t-tiny" text-anchor="middle">${esc(pend)}</text>`;
    },
  },
  memory: {
    label: 'Memory Chip', icon: '💾', color: '#8a63ff',
    desc: 'Remembers a number. Turn its plugs ON to control it: save copies the number coming in, load sends the remembered number out, clear forgets it.',
    w: 130, h: 130,
    inputs: [num('in', 'in', 30), sig('save', 'save', 62), sig('load', 'load', 88), sig('clear', 'clear', 114)],
    outputs: [num('out', 'out', 30)],
    init: () => ({ value: null }),
    // Only puts its number on the out wire while load is ON.
    eval: (c, i) => ({ out: i.load ? c.state.value : null }),
    commit: (c, i) => {
      if (i.clear) c.state.value = null;
      else if (i.save && typeof i.in === 'number' && isFinite(i.in)) c.state.value = i.in;
    },
    draw: (c, io) => {
      const doing = io.in.clear ? 'clearing…' : io.in.save ? 'saving…' : io.in.load ? 'loading…' : '';
      return `<text x="65" y="18" class="t-tiny" text-anchor="middle">remembers a number</text>` +
        `<rect x="46" y="56" width="72" height="28" rx="6" fill="${doing ? '#ffe680' : '#b9d98b'}" stroke="#2e3150" stroke-width="2"/>` +
        `<text x="82" y="76" class="t-lcd" text-anchor="middle">${c.state.value === null ? '—' : esc(fmtNum(c.state.value))}</text>` +
        `<text x="82" y="102" class="t-tag" text-anchor="middle">${doing}</text>`;
    },
  },
  dial: {
    label: 'Number Dial', icon: '🎛️', color: '#ff8a3d', w: 110, h: 72,
    desc: 'Pick a number with the arrows.',
    inputs: [], outputs: [num('out')],
    init: () => ({ value: 0 }),
    eval: c => ({ out: c.state.value }),
    onAct: (c, act) => {
      if (act === 'up') c.state.value = Math.min(99, c.state.value + 1);
      if (act === 'down') c.state.value = Math.max(0, c.state.value - 1);
    },
    draw: c => btn('up', '▲', 10, 8, 30, 26) + btn('down', '▼', 10, 38, 30, 26) +
      `<text x="70" y="47" class="t-huge" text-anchor="middle">${c.state.value}</text>`,
  },
  adder: {
    label: 'Adder Chip', icon: '➕', color: '#8a63ff', w: 96, h: 72,
    desc: 'Adds two numbers together.',
    inputs: [num('a'), num('b')], outputs: [num('out')],
    eval: (c, i) => ({ out: i.a === null && i.b === null ? null : (i.a ?? 0) + (i.b ?? 0) }),
    draw: () => `<text x="48" y="48" class="t-huge" text-anchor="middle">+</text>`,
  },
  counter: {
    label: 'Counter', icon: '🔁', color: '#8a63ff', w: 110, h: 84,
    desc: 'Adds one every time its count plug turns ON. Turn its reset plug ON to go back to 0. Try a Blinker!',
    inputs: [sig('clk', 'count', 30), sig('reset', 'reset', 60)], outputs: [num('out')],
    init: () => ({ count: 0, prev: false }),
    eval: c => ({ out: c.state.count }),
    commit: (c, i) => {
      const v = !!i.clk;
      if (i.reset) c.state.count = 0;
      else if (v && !c.state.prev) c.state.count = (c.state.count + 1) % 100;
      c.state.prev = v;
    },
    draw: c => `<text x="68" y="54" class="t-huge" text-anchor="middle">${c.state.count}</text>`,
  },

  /* Converters */
  bits2num: {
    label: 'Bits → Number', icon: '0101→5', iconText: true, color: '#2bb673', w: 110, h: 120,
    desc: 'Four on/off wires become one number. Each wire is worth 1, 2, 4 or 8.',
    inputs: [1, 2, 4, 8].map(v => sig('b' + v, String(v))), outputs: [num('out')],
    eval: (c, i) => ({ out: [1, 2, 4, 8].reduce((s, v) => s + (i['b' + v] ? v : 0), 0) }),
    draw: (c, io) => `<text x="58" y="62" class="t-huge" text-anchor="middle">${io.out.out ?? 0}</text>` +
      `<text x="58" y="86" class="t-tiny" text-anchor="middle">bits → number</text>`,
  },
  crossover: {
    label: 'Crossover', icon: '✖️', color: '#5b6b8c', w: 70, h: 60,
    desc: 'Lets two wires swap sides without tangling. A wire going into one corner comes out of the opposite corner. Works both ways, with any kind of wire.',
    inputs: [], outputs: [],
    // Two-way plugs on the top and bottom. Each one takes on the kind and direction of the wire plugged into it.
    io: [{ id: 'tl', side: 'top', x: 20 }, { id: 'tr', side: 'top', x: 50 }, { id: 'bl', side: 'bottom', x: 20 }, { id: 'br', side: 'bottom', x: 50 }],
    partner: { tl: 'br', br: 'tl', tr: 'bl', bl: 'tr' },
    eval: (c, i) => {
      const o = {};
      for (const [p, q] of [['tl', 'br'], ['tr', 'bl']]) {
        if (p in i) o[q] = i[p];
        if (q in i) o[p] = i[q];
      }
      return o;
    },
    onKey: (c, port, key, ctx) => ctx.sendKeys(c, TYPES.crossover.partner[port], key),
    draw: (c, io, ctx) => {
      const lane = (p, q) => {
        const t = ctx.laneType(c.id, p), v = p in io.in ? io.in[p] : io.in[q];
        return t === 'sig' ? (v ? '#ffb800' : '#8d96ad') : t === 'num' ? '#7c5cff' : t === 'keys' ? '#2bb673' : 'rgba(255,255,255,.55)';
      };
      return `<line x1="50" y1="2" x2="20" y2="58" stroke="${lane('tr', 'bl')}" stroke-width="6" stroke-linecap="round"/>` +
        `<line x1="20" y1="2" x2="50" y2="58" stroke="#5b6b8c" stroke-width="14"/>` +
        `<line x1="20" y1="2" x2="50" y2="58" stroke="${lane('tl', 'br')}" stroke-width="6" stroke-linecap="round"/>`;
    },
  },
  num2bits: {
    label: 'Number → Bits', icon: '5→0101', iconText: true, color: '#2bb673', w: 110, h: 120,
    desc: 'One number becomes four on/off wires, worth 1, 2, 4 and 8.',
    inputs: [num('in')], outputs: [1, 2, 4, 8].map(v => sig('b' + v, String(v))),
    eval: (c, i) => {
      const n = typeof i.in === 'number' && isFinite(i.in) ? Math.floor(Math.abs(i.in)) : 0;
      return { b1: !!(n & 1), b2: !!(n & 2), b4: !!(n & 4), b8: !!(n & 8) };
    },
    draw: (c, io) => {
      const bits = [8, 4, 2, 1].map(v => io.out['b' + v] ? '1' : '0').join('');
      return `<text x="54" y="62" class="t-big" text-anchor="middle">${bits}</text>` +
        `<text x="54" y="86" class="t-tiny" text-anchor="middle">number → bits</text>`;
    },
  },

  /* Sensors */
  lightsensor: {
    label: 'Light Sensor', icon: '🌞', color: '#00a99d', w: 90, h: 70,
    desc: 'ON when it is light, OFF when it is dark. Tap it to make it day or night.',
    inputs: [], outputs: [sig('out')],
    init: () => ({ day: true }),
    eval: c => ({ out: c.state.day }),
    onClick: c => { c.state.day = !c.state.day; },
    draw: c => `<rect x="12" y="10" width="58" height="46" rx="10" fill="${c.state.day ? '#8fd3ff' : '#1d2350'}"/>` +
      `<text x="41" y="43" font-size="26" text-anchor="middle">${c.state.day ? '☀️' : '🌙'}</text>` +
      `<text x="41" y="66" class="t-tiny" text-anchor="middle">tap me</text>`,
  },
  doorsensor: {
    label: 'Door Sensor', icon: '🚪', color: '#00a99d', w: 90, h: 80,
    desc: 'ON when the door is open. Tap the door to open or close it.',
    inputs: [], outputs: [sig('out')],
    init: () => ({ open: false }),
    eval: c => ({ out: c.state.open }),
    onClick: c => { c.state.open = !c.state.open; },
    draw: c => `<rect x="22" y="10" width="38" height="56" rx="3" fill="#2e3150"/>` +
      (c.state.open
        ? `<path d="M22 10 L40 16 L40 72 L22 66 Z" fill="#c98a4b" stroke="#8a5a2b" stroke-width="2"/><circle cx="36" cy="42" r="2.5" fill="#ffcf33"/>`
        : `<rect x="22" y="10" width="38" height="56" rx="3" fill="#c98a4b" stroke="#8a5a2b" stroke-width="2"/><circle cx="53" cy="40" r="3" fill="#ffcf33"/>`) +
      `<text x="41" y="78" class="t-tiny" text-anchor="middle">${c.state.open ? 'open' : 'closed'}</text>`,
  },

  /* More outputs */
  dicescreen: {
    label: 'Dice Screen', icon: '⚀', color: '#4a4e75', w: 90, h: 90,
    desc: 'Shows a number from 1 to 6 as dots, like a dice.',
    inputs: [num('in')], outputs: [],
    draw: (c, io) => {
      const v = io.in.in, pips = PIPS[v];
      let s = `<rect x="17" y="13" width="64" height="64" rx="12" fill="#fff" stroke="#2e3150" stroke-width="3"/>`;
      if (pips) for (const [px, py] of pips) s += `<circle cx="${31 + px * 18}" cy="${27 + py * 18}" r="6" fill="#2e3150"/>`;
      else s += `<text x="49" y="55" class="t-big" text-anchor="middle" style="fill:#c2c6d6">?</text>`;
      return s;
    },
  },
  chest: {
    label: 'Treasure Chest', icon: '💰', color: '#4a4e75', w: 110, h: 90,
    desc: 'Opens to show the treasure when its wire turns ON.',
    inputs: [sig('in')], outputs: [],
    draw: (c, io) => {
      const box = `<rect x="22" y="44" width="72" height="34" rx="4" fill="#a8652d" stroke="#5e3410" stroke-width="3"/><rect x="52" y="50" width="12" height="14" rx="2" fill="#ffcf33" stroke="#5e3410" stroke-width="2"/>`;
      if (!io.in.in) return `<path d="M22 46 Q58 18 94 46 Z" fill="#b8743a" stroke="#5e3410" stroke-width="3"/>` + box;
      return `<circle cx="58" cy="40" r="30" fill="#ffe066" opacity=".35"/>` +
        `<path d="M22 44 L30 10 L102 10 L94 44" fill="#b8743a" stroke="#5e3410" stroke-width="3"/>` +
        `<circle cx="42" cy="44" r="8" fill="#ffcf33" stroke="#c99400" stroke-width="2"/><circle cx="58" cy="40" r="8" fill="#ffcf33" stroke="#c99400" stroke-width="2"/><circle cx="74" cy="44" r="8" fill="#ffcf33" stroke="#c99400" stroke-width="2"/>` +
        box + `<text x="98" y="30" font-size="14">✨</text>`;
    },
  },

  /* Timing */
  ticker: {
    label: 'Ticker', icon: '⏲️', color: '#e86a92', w: 110, h: 80,
    desc: 'Gives a short tick every few seconds, all by itself. Plug a number into "every" to choose how many seconds (it starts at 1).',
    inputs: [num('secs', 'every')], outputs: [sig('out')],
    eval: (c, i, ctx) => {
      const r = ctx.rt(c), p = secsOf(i.secs, 1) * 1000;
      if (r.t0 === undefined) r.t0 = ctx.now;
      return { out: (ctx.now - r.t0) % p < 150 };
    },
    draw: (c, io, ctx) => {
      const r = ctx.rt(c), secs = secsOf(io.in.secs, 1), p = secs * 1000;
      const frac = r.t0 === undefined ? 0 : ((ctx.now - r.t0) % p) / p;
      return `<text x="62" y="38" class="t-big" text-anchor="middle">${fmtNum(secs)}s</text>` +
        bar(42, 52, 46, frac) + (io.out.out ? `<text x="96" y="22" font-size="14" text-anchor="middle">⚡</text>` : '');
    },
  },
  timer: {
    label: 'Timer Chip', icon: '⏳', color: '#e86a92', w: 120, h: 84,
    desc: 'Turns its output ON when start is ON, and keeps it on for some seconds after start goes OFF. Plug a number into secs to choose (it starts at 5).',
    inputs: [sig('start', 'start', 30), num('secs', 'secs', 60)], outputs: [sig('out')],
    eval: (c, i, ctx) => { const r = ctx.rt(c); return { out: !!i.start || (r.until !== undefined && ctx.now < r.until) }; },
    commit: (c, i, ctx) => { if (i.start) ctx.rt(c).until = ctx.now + secsOf(i.secs, 5) * 1000; },
    draw: (c, io, ctx) => {
      const r = ctx.rt(c), secs = secsOf(io.in.secs, 5);
      const left = io.in.start ? secs : r.until !== undefined && ctx.now < r.until ? (r.until - ctx.now) / 1000 : 0;
      return `<text x="70" y="40" class="t-big" text-anchor="middle">${left > 0 ? Math.ceil(left) : fmtNum(secs)}s</text>` +
        bar(46, 54, 48, left / secs);
    },
  },
  delay: {
    label: 'Delay Chip', icon: '🐌', color: '#e86a92', w: 120, h: 84,
    desc: 'Whatever goes in comes out a little later. Plug a number into secs to choose how many seconds (it starts at 1).',
    inputs: [sig('in', 'in', 30), num('secs', 'secs', 60)], outputs: [sig('out')],
    eval: (c, i, ctx) => {
      const hist = ctx.rt(c).hist || [], d = secsOf(i.secs, 1) * 1000;
      let v = false;
      for (const e of hist) { if (e.t <= ctx.now - d) v = e.v; else break; }
      return { out: v };
    },
    commit: (c, i, ctx) => {
      const r = ctx.rt(c), v = !!i.in, d = secsOf(i.secs, 1) * 1000;
      r.hist ||= [];
      const last = r.hist[r.hist.length - 1];
      if (!last || last.v !== v) r.hist.push({ t: ctx.now, v });
      while (r.hist.length > 1 && r.hist[1].t <= ctx.now - d) r.hist.shift();
    },
    draw: (c, io, ctx) => {
      // Show the signal travelling through: a strip of what is on its way out.
      const hist = ctx.rt(c).hist || [], d = secsOf(io.in.secs, 1) * 1000;
      let s = `<text x="70" y="36" class="t-big" text-anchor="middle">${fmtNum(secsOf(io.in.secs, 1))}s</text>` +
        `<rect x="44" y="50" width="52" height="10" rx="5" fill="rgba(255,255,255,.3)"/>`;
      hist.forEach((e, k) => {
        if (!e.v) return;
        const end = k + 1 < hist.length ? hist[k + 1].t : ctx.now;
        const x1 = 44 + 52 * Math.min(1, (ctx.now - e.t) / d), x0 = 44 + 52 * Math.min(1, (ctx.now - end) / d);
        if (x1 > x0) s += `<rect x="${x0.toFixed(1)}" y="50" width="${(x1 - x0).toFixed(1)}" height="10" rx="5" fill="#ffcf33"/>`;
      });
      return s;
    },
  },
  seq3: sequencerType(3),
  seq4: sequencerType(4),
  stopwatch: {
    label: 'Stopwatch Chip', icon: '⏱', color: '#e86a92', w: 130, h: 110,
    desc: 'Measures time. When start turns ON it starts counting seconds, stop freezes it, and reset goes back to 0.',
    inputs: [sig('start', 'start', 28), sig('reset', 'reset', 56), sig('stop', 'stop', 84)], outputs: [num('out')],
    eval: (c, i, ctx) => {
      const r = ctx.rt(c), ms = r.running ? ctx.now - r.startedAt : (r.elapsed || 0);
      return { out: Math.floor(ms / 10) / 100 };
    },
    commit: (c, i, ctx) => {
      const r = ctx.rt(c), go = !!i.start, halt = !!i.stop;
      if (i.reset) { r.running = false; r.elapsed = 0; }
      else {
        if (go && !r.prevStart && !r.running) { r.running = true; r.startedAt = ctx.now - (r.elapsed || 0); }
        if (halt && !r.prevStop && r.running) { r.running = false; r.elapsed = ctx.now - r.startedAt; }
      }
      r.prevStart = go;
      r.prevStop = halt;
    },
    draw: (c, io, ctx) => `<text x="72" y="52" class="t-big" text-anchor="middle">${io.out.out.toFixed(2)}</text>` +
      `<text x="72" y="74" class="t-tiny" text-anchor="middle">${ctx.rt(c).running ? 'counting…' : 'seconds'}</text>`,
  },

  /* More smart chips */
  toggle: {
    label: 'Toggle Chip', icon: '🔃', color: '#8a63ff', w: 110, h: 96,
    desc: 'Remembers ON or OFF. Each time flip turns ON it swaps over. The on and off plugs force it ON or OFF.',
    inputs: [sig('flip', 'flip', 26), sig('set', 'on', 52), sig('clr', 'off', 78)], outputs: [sig('out')],
    init: () => ({ on: false, prev: false }),
    eval: c => ({ out: c.state.on }),
    commit: (c, i) => {
      const v = !!i.flip;
      if (i.clr) c.state.on = false;
      else if (i.set) c.state.on = true;
      else if (v && !c.state.prev) c.state.on = !c.state.on;
      c.state.prev = v;
    },
    draw: c => `<rect x="44" y="34" width="44" height="28" rx="14" fill="${c.state.on ? '#ffcf33' : 'rgba(255,255,255,.3)'}"/>` +
      `<text x="66" y="53" class="t-tag" text-anchor="middle" style="fill:${c.state.on ? '#2e3150' : '#fff'}">${c.state.on ? 'ON' : 'OFF'}</text>`,
  },
  random: {
    label: 'Random Chip', icon: '🎲', color: '#8a63ff', w: 140, h: 124,
    desc: 'Each time go turns ON it picks a random number. Plug numbers into from, to and step to choose which numbers it can pick (it starts at 1 to 6, like a dice). Its done plug is OFF while it is rolling and ON when the number is ready.',
    inputs: [sig('roll', 'go', 22), num('from', 'from', 50), num('to', 'to', 76), num('step', 'step', 102)],
    outputs: [num('out', 'number', 50), sig('done', 'done', 90)],
    init: () => ({ value: 1, prev: false }),
    eval: (c, i, ctx) => {
      const r = ctx.rt(c), rolling = !!r.rollUntil && ctx.now < r.rollUntil;
      return { out: rolling ? r.shuffle : c.state.value, done: !rolling };
    },
    commit: (c, i, ctx) => {
      const r = ctx.rt(c), v = !!i.roll, pick = () => randomPick(randomRange(i));
      if (v && !c.state.prev) { r.rollUntil = ctx.now + 600; c.state.value = pick(); }
      if (r.rollUntil && ctx.now < r.rollUntil && !(ctx.now - (r.lastShuffle || 0) < 70)) {
        r.shuffle = pick();
        r.lastShuffle = ctx.now;
      }
      c.state.prev = v;
    },
    draw: (c, io) => {
      const { from, to, step } = randomRange(io.in);
      return `<text x="64" y="42" font-size="22" text-anchor="middle">🎲</text>` +
        `<text x="64" y="74" class="t-big" text-anchor="middle">${esc(fmtNum(io.out.out))}</text>` +
        `<text x="64" y="104" class="t-tiny" text-anchor="middle">${esc(fmtNum(from))} to ${esc(fmtNum(to))}${step !== 1 ? ' by ' + esc(fmtNum(step)) : ''}</text>`;
    },
  },
  codelock: {
    label: 'Code Lock Chip', icon: '🔐', color: '#8a63ff', w: 130, h: 100,
    desc: 'Type the secret code and its open plug turns ON. C or the lock plug locks it again. The code is 123 unless you plug a number into code.',
    inputs: [{ id: 'keys', type: 'keys', label: 'keys', y: 26 }, num('code', 'code', 56), sig('lock', 'lock', 84)],
    outputs: [sig('out', 'open', 50)],
    init: () => ({ typed: '', open: false }),
    eval: c => ({ out: c.state.open }),
    onKey: (c, port, key, ctx) => {
      const s = c.state, v = ctx.rt(c).in.code;
      const code = typeof v === 'number' && isFinite(v) ? String(Math.floor(Math.abs(v))) : '123';
      if (key === 'C') { s.typed = ''; s.open = false; return; }
      if (/^[0-9]$/.test(key)) {
        s.typed = (s.typed + key).slice(-code.length);
        if (s.typed === code) s.open = true;
      }
    },
    commit: (c, i) => { if (i.lock) { c.state.open = false; c.state.typed = ''; } },
    draw: (c, io) => {
      const v = io.in.code, len = typeof v === 'number' && isFinite(v) ? String(Math.floor(Math.abs(v))).length : 3;
      const dots = range(len).map(k => k < c.state.typed.length ? '●' : '○').join(' ');
      return `<text x="68" y="44" font-size="24" text-anchor="middle">${c.state.open ? '🔓' : '🔒'}</text>` +
        `<text x="68" y="66" class="t-tag" text-anchor="middle">${dots}</text>` +
        (typeof v === 'number' ? '' : `<text x="68" y="94" class="t-tiny" text-anchor="middle">code is 123</text>`);
    },
  },

  /* Computer parts */
  program: {
    label: 'Program Card', icon: '📜', color: '#ff8a3d', w: 220, h: 270,
    desc: 'Holds a program of 16 lines. Tap it to write the program. Put an address (line number) in, and that line\'s instruction comes out: op (which instruction) and number.',
    inputs: [num('address', 'line', 135)],
    outputs: [num('op', 'op', 100), num('value', 'number', 170)],
    init: () => ({ rows: programRows('countdown') }),
    eval: (c, i) => {
      const row = c.state.rows[nib(i.address)] || { op: 0, n: 0 };
      return { op: row.op, value: row.n };
    },
    onClick: (c, ctx) => ctx.editProgram(c),
    draw: (c, io) => {
      const at = typeof io.in.address === 'number' ? nib(io.in.address) : -1;
      let s = `<rect x="40" y="10" width="112" height="250" rx="8" fill="#fff8ea" stroke="#2e3150" stroke-width="2"/>`;
      c.state.rows.forEach((r, k) => {
        const y = 12 + k * 15.5, op = OPS[r.op];
        if (k === at) s += `<rect x="42" y="${y}" width="108" height="15" rx="4" fill="#ffcf33"/>`;
        s += `<text x="46" y="${y + 11.5}" class="t-code" style="opacity:.5">${k}</text>` +
          `<text x="62" y="${y + 11.5}" class="t-code">${op.name}${op.n ? ' ' + r.n : ''}</text>`;
      });
      return s + `<text x="96" y="268" class="t-tiny" text-anchor="middle" style="fill:#2e3150">tap to edit</text>`;
    },
  },
  pc: {
    label: 'Program Counter', icon: '👉', color: '#d9480f', w: 130, h: 130,
    desc: 'Points at the line of the program to run. When step turns OFF (at the end of each tick) it moves to the next line, or, if jump is turning off too, to the line on its "to" plug. Reset goes back to line 0.',
    inputs: [sig('step', 'step', 26), sig('jump', 'jump', 52), num('to', 'to', 78), sig('reset', 'reset', 104)],
    outputs: [num('out', 'line')],
    init: () => ({ count: 0, prevStep: false, prevJump: false }),
    eval: c => ({ out: c.state.count }),
    commit: (c, i) => {
      const s = c.state, stepNow = !!i.step, jumpNow = !!i.jump;
      if (i.reset) {
        // After a reset, wait for a fresh tick to begin, so a tick that was already
        // under way can't move us off line 0 before line 0 has run.
        s.count = 0;
        s.waiting = true;
      } else if (s.waiting) {
        if (stepNow && !s.prevStep) s.waiting = false;
      } else if (s.prevJump && !jumpNow) s.count = nib(i.to);
      else if (s.prevStep && !stepNow) s.count = (s.count + 1) % 16;
      s.prevStep = stepNow;
      s.prevJump = jumpNow;
    },
    draw: c => `<text x="74" y="70" class="t-huge" text-anchor="middle">${c.state.count}</text>`,
  },
  decoder: {
    label: 'Decoder Chip', icon: '🔀', color: '#d9480f', w: 100, h: 196,
    desc: 'Turns a number from 0 to 7 into one ON wire: put 2 in and only output 2 turns ON.',
    inputs: [num('in', 'in')], outputs: range(8).map(k => sig('d' + k, String(k), 20 + k * 22)),
    eval: (c, i) => {
      const o = {}, v = typeof i.in === 'number' ? Math.floor(i.in) : -1;
      range(8).forEach(k => { o['d' + k] = v === k; });
      return o;
    },
    draw: (c, io) => `<text x="48" y="104" class="t-big" text-anchor="middle">${typeof io.in.in === 'number' ? io.in.in : '–'}</text>`,
  },
  register: {
    label: 'Register Chip', icon: '🗄️', color: '#d9480f', w: 130, h: 100,
    desc: 'Remembers a number, like a memory chip, but only grabs it at the instant store turns ON (not the whole time it is on). Always shows its number on out; "is 0" is ON when that number is 0.',
    inputs: [num('in', 'in', 26), sig('store', 'store', 52), sig('clear', 'clear', 78)],
    outputs: [num('out', 'out', 34), sig('zero', 'is 0', 70)],
    init: () => ({ value: 0, prev: false }),
    eval: c => ({ out: c.state.value, zero: c.state.value === 0 }),
    commit: (c, i) => {
      const v = !!i.store;
      if (i.clear) c.state.value = 0;
      else if (v && !c.state.prev) c.state.value = nib(i.in);
      c.state.prev = v;
    },
    draw: c => `<text x="66" y="62" class="t-huge" text-anchor="middle">${c.state.value}</text>`,
  },
  alu: {
    label: 'ALU Chip', icon: '➗', color: '#d9480f', w: 110, h: 96,
    desc: 'The maths part of a computer. Adds A and B, or takes B away from A when subtract is ON. It works with 0 to 15 and wraps round, like a clock: 15 + 1 = 0.',
    inputs: [num('a', 'A', 24), num('b', 'B', 48), sig('sub', 'subtract', 72)], outputs: [num('out')],
    eval: (c, i) => ({ out: nib(i.sub ? nib(i.a) - nib(i.b) : nib(i.a) + nib(i.b)) }),
    draw: (c, io) => `<text x="80" y="58" class="t-huge" text-anchor="middle">${io.in.sub ? '−' : '+'}</text>`,
  },
  picker: {
    label: 'Number Picker', icon: '🔢', color: '#d9480f', w: 110, h: 90,
    desc: 'Lets one of two numbers through: A normally, B while pick B is ON.',
    inputs: [num('a', 'A', 22), num('b', 'B', 45), sig('pick', 'pick B', 68)], outputs: [num('out')],
    eval: (c, i) => ({ out: i.pick ? i.b : i.a }),
    draw: (c, io) => `<text x="84" y="52" class="t-big" text-anchor="middle">${io.in.pick ? 'B' : 'A'}</text>`,
  },

  /* Robots */
  bot: {
    label: 'Two-Wheel Robot', icon: '🤖', color: '#0a8fd1', w: 160, h: 190,
    desc: 'A robot that drives around the Arena. Each wheel has a forward plug and a back plug: both wheels forward drives straight, one forward and one back spins on the spot. Its sensors come out on the right: bumpers, two line sensors underneath, a light sensor, side whiskers that feel walls beside it, and dist (how many tiles to the wall ahead).',
    inputs: [sig('lf', 'left fwd', 26), sig('lb', 'left back', 52), sig('rf', 'right fwd', 78), sig('rb', 'right back', 104)],
    outputs: ROBOT_SENSORS,
    eval: (c, i, ctx) => robotSenses(c, ctx),
    // Shows the robot from above, with each wheel green going forward and red going back.
    draw: (c, io) => {
      const wheel = (f, b) => (f && !b ? '#4dd86b' : b && !f ? '#ff5c5c' : '#2e3150');
      const l = wheel(io.in.lf, io.in.lb), r = wheel(io.in.rf, io.in.rb);
      return `<g transform="translate(84,96)">` +
        `<rect x="-16" y="-34" width="32" height="11" rx="4" fill="${l}"/>` +
        `<rect x="-16" y="23" width="32" height="11" rx="4" fill="${r}"/>` +
        `<rect x="-20" y="-24" width="40" height="48" rx="12" fill="#fff"/>` +
        `<path d="M8,-8 L18,0 L8,8 Z" fill="#0a8fd1"/>` +
        `<text x="-4" y="5" font-size="14" text-anchor="middle">🤖</text></g>`;
    },
  },

  car: {
    label: 'Car', icon: '🚗', color: '#0a8fd1', w: 160, h: 190,
    desc: 'A car for the Arena. "go" drives forwards, "reverse" backwards, and the steer plugs turn its front wheels. Unlike the two-wheel robot it can\'t spin on the spot, so it has to drive round corners. It has the same sensors as the robot.',
    inputs: [sig('go', 'go', 26), sig('rev', 'reverse', 52), sig('left', 'steer L', 78), sig('right', 'steer R', 104)],
    outputs: ROBOT_SENSORS,
    eval: (c, i, ctx) => robotSenses(c, ctx),
    draw: (c, io) => {
      const moving = io.in.go !== io.in.rev, body = moving ? (io.in.go ? '#4dd86b' : '#ff5c5c') : '#2e3150';
      const steer = (io.in.right ? 1 : 0) - (io.in.left ? 1 : 0);
      return `<g transform="translate(84,96)">` +
        `<rect x="-22" y="-30" width="12" height="7" rx="2" fill="${body}"/><rect x="-22" y="23" width="12" height="7" rx="2" fill="${body}"/>` +
        `<g transform="translate(16,-26) rotate(${steer * 25})"><rect x="-6" y="-4" width="12" height="7" rx="2" fill="#2e3150"/></g>` +
        `<g transform="translate(16,26) rotate(${steer * 25})"><rect x="-6" y="-3" width="12" height="7" rx="2" fill="#2e3150"/></g>` +
        `<rect x="-28" y="-22" width="56" height="44" rx="10" fill="#fff"/>` +
        `<text x="0" y="6" font-size="18" text-anchor="middle">🚗</text></g>`;
    },
  },
  compare: {
    label: 'Compare Chip', icon: '⚖️', color: '#8a63ff', w: 120, h: 96,
    desc: 'Compares two numbers. Exactly one of its outputs is ON: A is smaller than B, A equals B, or A is bigger than B.',
    inputs: [num('a', 'A', 30), num('b', 'B', 66)],
    outputs: [sig('lt', 'A < B', 24), sig('eq', 'A = B', 48), sig('gt', 'A > B', 72)],
    eval: (c, i) => {
      const a = typeof i.a === 'number' ? i.a : 0, b = typeof i.b === 'number' ? i.b : 0;
      return { lt: a < b, eq: a === b, gt: a > b };
    },
    draw: (c, io) => {
      const a = typeof io.in.a === 'number' ? io.in.a : 0, b = typeof io.in.b === 'number' ? io.in.b : 0;
      return `<text x="54" y="56" class="t-big" text-anchor="middle">${a < b ? '<' : a > b ? '>' : '='}</text>`;
    },
  },

  /* Robot kit */
  chassis2: chassisType('chassis2'),
  chassis4: chassisType('chassis4'),
  chassisCar: chassisType('chassisCar'),
  servo: {
    label: 'Steering Servo', icon: '🎡', color: '#e8590c', w: 130, h: 92,
    desc: 'A servo is a motor that turns to a position instead of spinning round and round. Mount it on a car\'s steering spot and join its "link" to the front wheels\' "steer" dots. Steer L / steer R turn the wheels, or plug a number (-5 to 5) into "turn".',
    inputs: [sig('left', 'steer L', 24), sig('right', 'steer R', 46), num('turn', 'turn', 70)], outputs: [rod('link', 'link', 46)],
    eval: (c, i) => {
      if (typeof i.turn === 'number' && isFinite(i.turn)) return { link: Math.max(-5, Math.min(5, i.turn)) / 5 };
      return { link: (i.right ? 1 : 0) - (i.left ? 1 : 0) };
    },
    draw: (c, io) => {
      const a = (io.out.link || 0) * 45;
      return `<rect x="50" y="26" width="36" height="40" rx="6" fill="#2e3150"/>` +
        `<g transform="translate(68,40) rotate(${a.toFixed(0)})"><rect x="-4" y="-22" width="8" height="26" rx="4" fill="#fff"/><circle r="5" fill="#ffcf33"/></g>`;
    },
  },
  kitBattery: {
    label: 'Battery Pack', icon: '🔋', color: '#e8590c', w: 120, h: 76,
    desc: 'Powers a robot. "motors" gives strong power for a motor driver (red power wire). "logic" powers sensors and switches.',
    inputs: [], outputs: [pwr('motor', 'motors', 26), sig('logic', 'logic', 54)],
    eval: () => ({ motor: true, logic: true }),
    draw: () => `<rect x="20" y="20" width="46" height="36" rx="6" fill="#2e3150"/><rect x="66" y="31" width="6" height="14" rx="2" fill="#2e3150"/>` +
      `<rect x="25" y="25" width="14" height="26" rx="3" fill="#7dff8a"/><rect x="42" y="25" width="14" height="26" rx="3" fill="#7dff8a"/>`,
  },
  driver: {
    label: 'Motor Driver Chip', icon: '🎛️', color: '#e8590c', w: 160, h: 196,
    desc: 'Gates are too weak to turn a motor, so they tell this chip what to do and it switches the battery\'s power to the motors. Each motor (A and B) has a forward and a back input, a speed input (0 to 10, or full speed if nothing is plugged in), and a + and − output to wire to the motor.',
    inputs: [pwr('power', 'power', 24), sig('fwdA', 'A fwd', 52), sig('backA', 'A back', 74), num('speedA', 'A speed', 96),
      sig('fwdB', 'B fwd', 128), sig('backB', 'B back', 150), num('speedB', 'B speed', 172)],
    outputs: [pwr('aP', 'A +', 62), pwr('aN', 'A −', 86), pwr('bP', 'B +', 138), pwr('bN', 'B −', 162)],
    // Power out is a level from 0 to 1: the speed input sets how strong it is.
    eval: (c, i) => {
      const level = v => (typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(10, v)) / 10 : 1);
      const ch = (f, b, sp) => { const l = i.power ? level(sp) : 0; return [f && !b ? l : 0, b && !f ? l : 0]; };
      const [aP, aN] = ch(i.fwdA, i.backA, i.speedA), [bP, bN] = ch(i.fwdB, i.backB, i.speedB);
      return { aP, aN, bP, bN };
    },
    draw: (c, io) => {
      const state = (P, N) => (io.out[P] ? '▶' : io.out[N] ? '◀' : '■');
      const pct = P => { const v = io.out[P] || io.out[P.replace('P', 'N')] || 0; return v && v < 1 ? `${Math.round(v * 100)}%` : ''; };
      return `<text x="80" y="82" class="t-big" text-anchor="middle">${state('aP', 'aN')}</text>` +
        `<text x="80" y="98" class="t-tiny" text-anchor="middle">${pct('aP')}</text>` +
        `<text x="80" y="158" class="t-big" text-anchor="middle">${state('bP', 'bN')}</text>` +
        `<text x="80" y="174" class="t-tiny" text-anchor="middle">${pct('bP')}</text>` +
        (io.in.power ? '' : `<text x="80" y="190" class="t-tiny" text-anchor="middle">no power!</text>`);
    },
  },
  motor: {
    label: 'Motor', icon: '⚙️', color: '#e8590c', w: 120, h: 80,
    desc: 'Spins its shaft when power flows through it. Power into + spins it forwards; swap the two wires round and it spins backwards! Join its shaft to a wheel with an axle.',
    inputs: [pwr('p', '+', 26), pwr('n', '−', 54)], outputs: [axle('shaft', 'shaft', 40)],
    // Spins forwards with power into +, backwards with power into −, faster with more power.
    eval: (c, i) => ({ shaft: (+i.p || 0) - (+i.n || 0) }),
    draw: (c, io, ctx) => {
      const spin = io.out.shaft || 0, a = (ctx.now / 4 * spin) % 360;
      return `<circle cx="60" cy="40" r="22" fill="#2e3150"/><g transform="translate(60,40) rotate(${a.toFixed(0)})">` +
        `<rect x="-3" y="-18" width="6" height="36" rx="3" fill="${spin ? '#ffcf33' : '#9aa0b8'}"/><rect x="-18" y="-3" width="36" height="6" rx="3" fill="${spin ? '#ffcf33' : '#9aa0b8'}"/></g>`;
    },
  },
  wheel: {
    label: 'Wheel', icon: '🛞', color: '#e8590c', w: 96, h: 76,
    desc: 'A robot wheel. Put it on a wheel spot of a chassis and join it to a motor\'s shaft with an axle. Green means rolling forwards, red backwards. On a car\'s front wheel spot, join "steer" to a Steering Servo to make it turn.',
    inputs: [axle('shaft', 'axle', 26), rod('steer', 'steer', 54)], outputs: [],
    draw: (c, io) => {
      const v = io.in.shaft || 0, col = v > 0 ? '#4dd86b' : v < 0 ? '#ff5c5c' : '#2e3150';
      const turn = (typeof io.in.steer === 'number' ? io.in.steer : 0) * 35;
      return `<g transform="rotate(${turn.toFixed(0)} 58 38)"><rect x="41" y="10" width="34" height="56" rx="10" fill="${col}"/>` +
        `<rect x="47" y="16" width="22" height="44" rx="6" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="4 4"/></g>`;
    },
  },
  kitBump: {
    label: 'Bump Switch', icon: '💥', color: '#e8590c', w: 100, h: 64,
    desc: 'A switch that is pressed when it touches a wall. Mount it on a chassis spot facing the way you want to feel. Power in, and power comes out only while it\'s pressed.',
    inputs: [sig('in', 'in')], outputs: [sig('out', 'out')],
    eval: (c, i, ctx) => ({ out: !!i.in && !!ctx.rt(c).reading }),
    draw: (c, io, ctx) => `<rect x="34" y="${ctx.rt(c).reading ? 28 : 22}" width="32" height="14" rx="4" fill="#2e3150"/><rect x="30" y="40" width="40" height="8" rx="3" fill="#9aa0b8"/>`,
  },
  kitLine: {
    label: 'Line Sensor', icon: '⬛', color: '#e8590c', w: 100, h: 64,
    desc: 'Looks down at the floor: ON over a dark line. Mount it underneath the robot. Needs power.',
    inputs: [sig('power', 'power')], outputs: [sig('out', 'out')],
    eval: (c, i, ctx) => ({ out: !!i.power && !!ctx.rt(c).reading }),
    draw: (c, io) => `<circle cx="50" cy="32" r="12" fill="${io.out.out ? '#ffcf33' : '#2e3150'}" stroke="#fff" stroke-width="3"/>`,
  },
  kitLight: {
    label: 'Light Sensor', icon: '👁️', color: '#e8590c', w: 100, h: 64,
    desc: 'ON when it can see a lamp in the direction it faces. Mount it where you want it to look. Needs power.',
    inputs: [sig('power', 'power')], outputs: [sig('out', 'out')],
    eval: (c, i, ctx) => ({ out: !!i.power && !!ctx.rt(c).reading }),
    draw: (c, io) => `<ellipse cx="50" cy="32" rx="16" ry="11" fill="#fff"/><circle cx="50" cy="32" r="6" fill="${io.out.out ? '#ffb800' : '#2e3150'}"/>`,
  },
  kitDist: {
    label: 'Distance Sensor', icon: '📡', color: '#e8590c', w: 110, h: 64,
    desc: 'Measures how many tiles away the wall is, in the direction it faces. Mount it where you want it to look. Needs power.',
    inputs: [sig('power', 'power')], outputs: [num('out', 'dist')],
    eval: (c, i, ctx) => ({ out: i.power && typeof ctx.rt(c).reading === 'number' ? ctx.rt(c).reading : null }),
    draw: () => `<circle cx="44" cy="32" r="9" fill="#2e3150" stroke="#fff" stroke-width="2"/><circle cx="64" cy="32" r="9" fill="#2e3150" stroke="#fff" stroke-width="2"/>`,
  },

  /* Circuit board */
  pcb: {
    label: 'Circuit Board', icon: '🟩', color: '#1e6b3a', w: 640, h: 420, frameless: true, container: true,
    desc: 'A board to build tidy circuits on, like a real circuit board. Parts snap to its grid, and wires between parts on the board are drawn as neat copper traces that go round the parts. Use the button in its title bar to show or hide the traces.',
    inputs: [], outputs: [],
    init: () => ({ w: 640, h: 420, members: [], traces: true }),
    size: c => ({ w: Math.max(c.state.w, 200), h: Math.max(c.state.h, 120) }),
    draw: c => {
      const { w, h } = TYPES.pcb.size(c), on = c.state.traces !== false;
      return `<rect class="pcbfill" width="${w}" height="${h}" rx="10"/><rect class="pcbgrid" x="6" y="34" width="${w - 12}" height="${h - 40}" rx="6"/>` +
        `<rect class="boxframe pcbframe" width="${w}" height="${h}" rx="10"/>` +
        `<path class="pcbtitle" d="M0,10 a10,10 0 0 1 10,-10 h${w - 20} a10,10 0 0 1 10,10 v20 h-${w} z"/>` +
        // The traces button sits at the left, so the wire legend in the corner never covers it.
        `<g data-pcbtoggle="1" class="key"><rect x="8" y="5" width="108" height="20" rx="10" fill="${on ? '#d4a04c' : '#fff'}"/>` +
        `<text x="62" y="19" text-anchor="middle" class="t-tiny" style="fill:#2e3150">${on ? 'traces: showing' : 'traces: hidden'}</text></g>` +
        `<text x="128" y="20" class="t-tag" data-rename="1">${esc(c.name || 'Circuit Board')}</text>` +
        `<g data-resize="1" class="resize"><path d="M${w - 4},${h - 18} L${w - 18},${h - 4} M${w - 4},${h - 10} L${w - 10},${h - 4}" style="stroke:#9fd3b0"/><rect x="${w - 24}" y="${h - 24}" width="24" height="24" fill="transparent"/></g>`;
    },
  },

  /* Labels & boxes */
  label: {
    label: 'Label', icon: '🏷️', color: '#fff3a8', w: 110, h: 36, frameless: true,
    desc: 'A sticky note. Double-click it to write on it.',
    inputs: [], outputs: [],
    init: () => ({ text: 'Label' }),
    size: c => ({ w: Math.max(60, Math.round(String(c.state.text).length * 8.6) + 26), h: 36 }),
    draw: c => {
      const w = Math.max(60, Math.round(String(c.state.text).length * 8.6) + 26);
      return `<g data-rename="1"><rect class="body" width="${w}" height="36" rx="6" fill="#fff3a8"/>` +
        `<text x="${w / 2}" y="23" class="t-note" text-anchor="middle">${esc(c.state.text)}</text></g>`;
    },
  },
  note: {
    label: 'Note', icon: '📝', color: '#fff3a8', w: 220, h: 90, frameless: true,
    desc: 'A sticky note for explaining things, with as many lines as you like. The first line is its title. Double-click it to write on it, and tap the little circle in its corner to give it an icon.',
    inputs: [], outputs: [],
    init: () => ({ text: 'Note\nDouble-click to write on me.', icon: '' }),
    size: c => {
      const lines = String(c.state.text).split('\n');
      const widest = Math.max(...lines.map((l, k) => l.length * (k === 0 ? 8.4 : 7.2)));
      return { w: Math.max(150, Math.round(widest) + 54), h: lines.length * 18 + 22 };
    },
    onAct: (c, act) => {
      if (act === 'icon') c.state.icon = NOTE_ICONS[(NOTE_ICONS.indexOf(c.state.icon || '') + 1) % NOTE_ICONS.length];
    },
    draw: c => {
      const { w, h } = TYPES.note.size(c), lines = String(c.state.text).split('\n'), icon = c.state.icon || '';
      // Tap the icon (or the faint circle, when there isn't one) to change it.
      const iconSlot = `<g data-act="icon" class="key"><rect x="6" y="5" width="28" height="28" fill="transparent"/>` +
        (icon ? `<text x="20" y="26" font-size="17" text-anchor="middle">${icon}</text>`
          : `<circle cx="20" cy="19" r="8" fill="none" stroke="#2e3150" stroke-width="1.5" stroke-dasharray="3 3" opacity=".3"/>`) + `</g>`;
      return `<g data-rename="1"><rect class="body" width="${w}" height="${h}" rx="4" fill="#fff3a8"/>` +
        `<path d="M${w - 18},${h} L${w},${h - 18} L${w},${h} Z" fill="#f0dc6e"/>` +
        lines.map((l, k) => `<text x="${k === 0 ? 40 : 14}" y="${25 + k * 18}" class="${k === 0 ? 't-note-title' : 't-note-line'}">${esc(l) || ' '}</text>`).join('') +
        `</g>` + iconSlot;
    },
  },
  box: {
    label: 'Box', icon: '📦', color: '#5b6b8c', w: 360, h: 240, frameless: true, container: true,
    desc: 'Put parts inside to make your own chip. It gets a plug on the left for every input inside and on the right for every output. Wire the ones you need, outside and inside, and double-click a plug\'s name to name it. Close it to hide the inside, or press ⭐ to save it as a chip.',
    inputs: [], outputs: [],
    // members: the parts you have dropped into it. plugNames: names you gave its plugs.
    // chipId: the saved chip it was made from, if any. The board keeps nIn / nOut (how many plugs)
    // and usedL / usedR (which plugs have wires) up to date; see updateBoxes in app.js.
    init: () => ({ w: 360, h: 240, closed: false, members: [], nIn: 0, nOut: 0, plugNames: {}, usedL: [], usedR: [], chipId: null }),
    // Open, a box shows all its plugs. Closed, it shows only the ones in use, one under another.
    lanes: (c, side) => {
      const n = side === 'L' ? c.state.nIn : c.state.nOut;
      if (!c.state.closed) return range(n);
      return (side === 'L' ? c.state.usedL : c.state.usedR) || [];
    },
    size: c => {
      const T = TYPES.box, n = Math.max(T.lanes(c, 'L').length, T.lanes(c, 'R').length), need = n ? n * 26 + 40 : 60;
      return c.state.closed ? { w: 180, h: Math.max(70, need) } : { w: Math.max(c.state.w, 200), h: Math.max(c.state.h, need + 16) };
    },
    // Each plug has an outside face on the edge and an inside face just within it, joined straight through.
    io: c => {
      const T = TYPES.box, { w } = T.size(c), list = [];
      T.lanes(c, 'L').forEach((k, row) => {
        const y = 44 + row * 26;
        list.push({ id: 'L' + k, side: 'left', x: 0, y }, { id: 'L' + k + 'i', side: 'right', x: 30, y, inner: true });
      });
      T.lanes(c, 'R').forEach((k, row) => {
        const y = 44 + row * 26;
        list.push({ id: 'R' + k, side: 'right', x: w, y }, { id: 'R' + k + 'i', side: 'left', x: w - 30, y, inner: true });
      });
      return list;
    },
    partner: (c, pid) => (pid.endsWith('i') ? pid.slice(0, -1) : pid + 'i'),
    eval: (c, i) => {
      const o = {};
      for (const p in i) o[p.endsWith('i') ? p.slice(0, -1) : p + 'i'] = i[p];
      return o;
    },
    onKey: (c, port, key, ctx) => ctx.sendKeys(c, TYPES.box.partner(c, port), key),
    draw: (c, io, ctx) => {
      const T = TYPES.box, { w, h } = T.size(c), s = c.state, name = esc(c.name || 'Box');
      const names = s.plugNames || {};
      // A plug's name: the one you gave it, or a guess from what it is wired to inside (shown paler).
      const plugText = lane => {
        if (names[lane]) return { text: names[lane], guess: false };
        const g = ctx.boxPlugLabel(c, lane + 'i');
        return { text: g, guess: true };
      };
      const label = (lane, x, y, anchor) => {
        const { text, guess } = plugText(lane);
        const cls = (s.closed ? 't-port' : 't-plug') + (guess ? ' guess' : '');
        return text ? `<text x="${x}" y="${y + 4}" class="${cls}" text-anchor="${anchor}" data-rename="1" data-plug="${lane}">${esc(text)}</text>` : '';
      };
      const icons = (fill) =>
        `<g data-savechip="1" class="key" title="Save as a chip"><circle cx="${w - 44}" cy="15" r="10" fill="${fill}"/><text x="${w - 44}" y="20" text-anchor="middle" font-size="12">⭐</text></g>` +
        `<g data-boxtoggle="1" class="key"><circle cx="${w - 18}" cy="15" r="10" fill="#fff"/>` +
        `<text x="${w - 18}" y="20" text-anchor="middle" class="t-key">${s.closed ? '+' : '−'}</text></g>`;
      if (s.closed) {
        let out = `<rect class="body" width="${w}" height="${h}" rx="14" fill="#3b3f63"/>` +
          `<text x="${(w - 58) / 2 + 4}" y="21" class="t-tag" text-anchor="middle" data-rename="1">${name}</text>` + icons('#fff');
        T.lanes(c, 'L').forEach((k, row) => { out += label('L' + k, 12, 44 + row * 26, 'start'); });
        T.lanes(c, 'R').forEach((k, row) => { out += label('R' + k, w - 12, 44 + row * 26, 'end'); });
        return out;
      }
      let out = `<rect class="boxfill" width="${w}" height="${h}" rx="16"/><rect class="boxframe" width="${w}" height="${h}" rx="16"/>` +
        `<path class="boxtitle" d="M0,16 a16,16 0 0 1 16,-16 h${w - 32} a16,16 0 0 1 16,16 v14 h-${w} z"/>` +
        `<text x="14" y="21" class="t-tag" data-rename="1">${name}${s.chipId ? ' (chip)' : ''}</text>` + icons('#fff') +
        `<g data-resize="1" class="resize"><path d="M${w - 4},${h - 18} L${w - 18},${h - 4} M${w - 4},${h - 10} L${w - 10},${h - 4}"/><rect x="${w - 24}" y="${h - 24}" width="24" height="24" fill="transparent"/></g>`;
      for (let k = 0; k < s.nIn; k++) {
        const y = 44 + k * 26;
        // Names sit just above each plug's bar, clear of the wires leaving it.
        out += `<line x1="0" y1="${y}" x2="30" y2="${y}" class="boxstub"/>` + label('L' + k, 4, y - 11, 'start');
      }
      for (let k = 0; k < s.nOut; k++) {
        const y = 44 + k * 26;
        out += `<line x1="${w - 30}" y1="${y}" x2="${w}" y2="${y}" class="boxstub"/>` + label('R' + k, w - 4, y - 11, 'end');
      }
      return out;
    },
  },
};
