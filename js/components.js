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
  { id: 'inputs', name: 'Inputs', color: '#ff8a3d', items: ['onoff', 'switch', 'button', 'selector2', 'selector', 'selector4', 'keypad', 'dial'] },
  { id: 'sensors', name: 'Sensors', color: '#00a99d', items: ['lightsensor', 'doorsensor'] },
  { id: 'outputs', name: 'Outputs', color: '#ffc83d', items: ['bulb', 'buzzer', 'lcd', 'dicescreen', 'chest'] },
  { id: 'logic', name: 'Logic Gates', color: '#3dbbff', items: ['and', 'or', 'xor', 'not', 'nand', 'nor'] },
  { id: 'timing', name: 'Timing', color: '#e86a92', items: ['clock', 'ticker', 'timer', 'delay', 'seq3', 'seq4', 'stopwatch'] },
  { id: 'chips', name: 'Chips', color: '#8a63ff', items: ['calculator', 'memory', 'adder', 'counter', 'toggle', 'random', 'codelock'] },
  { id: 'wiring', name: 'Converters & Wiring', color: '#2bb673', items: ['bits2num', 'num2bits', 'crossover'] },
  { id: 'layout', name: 'Labels & Boxes', color: '#5b6b8c', items: ['label', 'box'] },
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
  box: {
    label: 'Box', icon: '📦', color: '#5b6b8c', w: 360, h: 240, frameless: true,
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
      let out = `<rect class="boxframe" width="${w}" height="${h}" rx="16"/>` +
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
