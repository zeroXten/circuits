'use strict';
/* Circuit Playground – board, wiring, simulation and UI. */

const SVGNS = 'http://www.w3.org/2000/svg';
const STORE_KEY = 'circuit-playground-v1';

const board = document.getElementById('board');
const world = document.getElementById('world');
const wireLayer = document.getElementById('wires');
const compLayer = document.getElementById('comps');
const portLayer = document.getElementById('ports');
const overlay = document.getElementById('overlay');
const trash = document.getElementById('trash');
const tipEl = document.getElementById('tip');
const welcome = document.getElementById('welcome');

const DEFAULT_TIP = 'Drag parts onto the board. Drag from a dot to another dot to make a wire. Drop a part on the bin to throw it away.';

let circuit = loadCircuit();
const rt = new Map();      // component id -> runtime { in, out, el, html, ... } (not saved)
const pulses = new Map();  // wire id -> [{ t, key }] key presses travelling along the wire
let pan = { x: 0, y: 0 };
let sel = null;            // { kind: 'comp' | 'wire', id }
let drag = null;
let soundOn = true;
let audioCtx = null;

/* ---------- persistence ---------- */

function emptyCircuit() { return { comps: [], wires: [], nextId: 1 }; }

// Tidy up a circuit from storage or a file: rename old parts, drop unknown ones and loose wires,
// and make sure new ids won't clash with existing ones.
function sanitizeCircuit(c) {
  for (const x of c.comps) if (x.type === 'dice') x.type = 'random';
  c.comps = c.comps.filter(x => x && TYPES[x.type]);
  for (const x of c.comps) x.state ||= {};
  const ids = new Set(c.comps.map(x => x.id));
  c.wires = c.wires.filter(w => w && w.from && w.to && ids.has(w.from.c) && ids.has(w.to.c));
  const highest = Math.max(0, ...[...c.comps, ...c.wires].map(x => parseInt(String(x.id).slice(1), 10) || 0));
  c.nextId = Math.max(c.nextId || 1, highest + 1);
  return c;
}

function loadCircuit() {
  try {
    const c = JSON.parse(localStorage.getItem(STORE_KEY));
    if (c && Array.isArray(c.comps) && Array.isArray(c.wires)) return sanitizeCircuit(c);
  } catch { /* ignore broken saves */ }
  return emptyCircuit();
}

function save() { localStorage.setItem(STORE_KEY, JSON.stringify(circuit)); }
setInterval(save, 1000);
window.addEventListener('beforeunload', save);

/* ---------- model helpers ---------- */

const compById = id => circuit.comps.find(c => c.id === id);

function getRt(c) {
  let r = rt.get(c.id);
  if (!r) { r = { in: {}, out: {}, el: null, html: null }; rt.set(c.id, r); }
  return r;
}

// Plugs come in three directions: 'in', 'out', and 'any' (two-way plugs on helpers like the crossover).
// Plug ids are unique within a part, so a plug can be found by id alone.
function portList(c, dir) {
  const T = TYPES[c.type];
  if (dir === 'in') return T.inputs;
  if (dir === 'out') return T.outputs;
  return typeof T.io === 'function' ? T.io(c) : (T.io || []);
}

// Most parts have a fixed size; labels and boxes work theirs out.
function sizeOf(c) { const T = TYPES[c.type]; return T.size ? T.size(c) : { w: T.w, h: T.h }; }

// The other end of a two-way plug's lane (crossover corners, box faces).
function partnerOf(c, pid) {
  const P = TYPES[c.type].partner;
  return typeof P === 'function' ? P(c, pid) : P?.[pid];
}

function findPort(c, pid) {
  for (const dir of ['in', 'out', 'any']) {
    const list = portList(c, dir), i = list.findIndex(p => p.id === pid);
    if (i >= 0) return { def: list[i], dir, list, i };
  }
  return null;
}

function portDef(c, dir, pid) { return findPort(c, pid)?.def; }

function portSide(c, pid) {
  const f = findPort(c, pid);
  return f.def.side || (f.dir === 'in' ? 'left' : 'right');
}

function portY(h, list, i) { return list[i].y ?? Math.round(h * (i + 1) / (list.length + 1)); }

function portPos(c, dir, pid) {
  const { w, h } = sizeOf(c), f = findPort(c, pid), side = portSide(c, pid), d = f.def;
  if (side === 'top' || side === 'bottom') return { x: c.x + d.x, y: c.y + (d.y ?? (side === 'top' ? 0 : h)) };
  return { x: c.x + (d.x ?? (side === 'left' ? 0 : w)), y: c.y + portY(h, f.list, f.i) };
}

const wiresAt = (cId, pId) => circuit.wires.filter(w => (w.from.c === cId && w.from.p === pId) || (w.to.c === cId && w.to.p === pId));

// The kind of wire reaching a plug, following wires through any chain of two-way plugs
// (box faces, crossovers) until an ordinary plug says what it is.
function chainType(cId, pId, depth = 0) {
  for (const w of wiresAt(cId, pId)) {
    const other = w.from.c === cId && w.from.p === pId ? w.to : w.from;
    const oc = compById(other.c);
    if (!oc) continue;
    const t = portDef(oc, null, other.p)?.type;
    if (t) return t;
    const q = partnerOf(oc, other.p);
    if (q && depth < 12) { const t2 = chainType(other.c, q, depth + 1); if (t2 !== 'any') return t2; }
  }
  return 'any';
}

// A two-way plug's kind comes from whatever is wired to either end of its lane.
function laneType(cId, pId) {
  const c = compById(cId);
  if (!c || !TYPES[c.type].partner) return 'any';
  const t = chainType(cId, pId);
  return t !== 'any' ? t : chainType(cId, partnerOf(c, pId));
}

// Is a two-way plug currently acting as an input ('in'), an output ('out'), or unplugged (null)?
function laneRole(cId, pId) {
  const w = wiresAt(cId, pId)[0];
  if (!w) return null;
  return w.to.c === cId && w.to.p === pId ? 'in' : 'out';
}

function portTypeOf(c, pid) { return portDef(c, null, pid).type || laneType(c.id, pid); }

function wireType(w) {
  const a = compById(w.from.c), b = compById(w.to.c);
  const t = portDef(a, null, w.from.p)?.type || portDef(b, null, w.to.p)?.type;
  if (t) return t;
  const la = laneType(a.id, w.from.p);
  return la !== 'any' ? la : laneType(b.id, w.to.p);
}

// Forget all behind-the-scenes part state (presses, timers, sounds). Needed whenever the whole
// board is replaced, because new parts reuse ids like "c1" and must not inherit the old ones' state.
function resetRuntime() {
  for (const r of rt.values()) { r.el?.remove(); stopTone(r); }
  rt.clear();
  pulses.clear();
}

function addComp(type, x, y) {
  const T = TYPES[type];
  const c = { id: 'c' + circuit.nextId++, type, x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10, state: T.init ? T.init() : {} };
  circuit.comps.push(c);
  return c;
}

function removeComp(id) {
  circuit.comps = circuit.comps.filter(c => c.id !== id);
  circuit.wires = circuit.wires.filter(w => w.from.c !== id && w.to.c !== id);
  if (sel?.id === id) sel = null;
}

// Throwing a box away throws away what is inside it too (after asking).
function deleteComp(c) {
  if (isContainer(c)) {
    const inside = boxMembers(c);
    if (inside.length && !confirm(`Throw away this box and the ${inside.length} part${inside.length > 1 ? 's' : ''} inside it?`)) return;
    for (const id of inside) removeComp(id);
  }
  removeComp(c.id);
}

function removeWire(id) {
  circuit.wires = circuit.wires.filter(w => w.id !== id);
  pulses.delete(id);
}

// Which way a plug end has to work: ordinary plugs are fixed; a two-way plug must do the
// opposite of the other end of its lane ('in' there means 'out' here), or either if that end is free.
function roleOf(e) {
  if (e.dir !== 'any') return e.dir;
  const c = compById(e.c), other = laneRole(e.c, partnerOf(c, e.p));
  return other === 'in' ? 'out' : other === 'out' ? 'in' : null;
}

// Connect two plug ends ({c, p, dir}). An input holds one wire, so connecting replaces what was
// there. An output (two-way plugs included) can feed many.
function connect(a, b) {
  const ra = roleOf(a), rb = roleOf(b);
  const [src, dst] = (ra === 'out' || rb === 'in') ? [a, b] : (rb === 'out' || ra === 'in') ? [b, a] : [a, b];
  circuit.wires = circuit.wires.filter(w => {
    if (w.to.c === dst.c && w.to.p === dst.p) return false;
    if (dst.dir === 'any' && w.from.c === dst.c && w.from.p === dst.p) return false;
    if (src.dir === 'any' && w.to.c === src.c && w.to.p === src.p) return false;
    return true;
  });
  circuit.wires.push({ id: 'w' + circuit.nextId++, from: { c: src.c, p: src.p }, to: { c: dst.c, p: dst.p } });
}

// Can plug end a ({c, p, dir, type}) be wired to plug end b?
function canConnect(a, b) {
  if (a.c === b.c) return false;
  if (a.dir !== 'any' && b.dir !== 'any') return a.dir !== b.dir && a.type === b.type;
  if (a.type !== 'any' && b.type !== 'any' && a.type !== b.type) return false;
  const ra = roleOf(a), rb = roleOf(b);
  return !(ra && rb && ra === rb);
}

/* ---------- sound ---------- */

function ensureAudio() {
  if (!audioCtx) { try { audioCtx = new AudioContext(); } catch { /* no audio */ } }
  else if (audioCtx.state === 'suspended') audioCtx.resume();
}

function stopTone(r) { if (r.osc) { try { r.osc.o.stop(); } catch { /* already stopped */ } r.osc = null; } }

function tone(c, on) {
  const r = getRt(c);
  if (on && soundOn && audioCtx) {
    if (!r.osc) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'square'; o.frequency.value = 523; g.gain.value = 0.035;
      o.connect(g).connect(audioCtx.destination); o.start();
      r.osc = { o, g };
    }
  } else stopTone(r);
}

/* ---------- keys travelling along wires ---------- */

function sendKeys(c, port, key) {
  for (const w of circuit.wires) {
    if (w.from.c !== c.id || w.from.p !== port) continue;
    const arr = pulses.get(w.id) || [];
    arr.push({ t: performance.now(), key });
    pulses.set(w.id, arr);
    const tgt = compById(w.to.c);
    if (tgt) TYPES[tgt.type].onKey?.(tgt, w.to.p, key, ctx);
  }
}

function pressKey(c, key) {
  getRt(c).flash = { key, t: performance.now() };
  sendKeys(c, 'keys', key);
}

/* ---------- boxes ---------- */

// Boxes and robot chassis are containers: parts dropped inside belong to them and move with them.
const isContainer = c => !!TYPES[c.type]?.container;

// Is part c sitting completely inside open box `box`, below its title bar?
function fullyInside(c, box) {
  const { w, h } = sizeOf(box), s = sizeOf(c);
  return c.x >= box.x && c.y >= box.y + 30 && c.x + s.w <= box.x + w && c.y + s.h <= box.y + h;
}

// Only used once, for boxes saved before membership was remembered.
function computeMembers(box) {
  return circuit.comps.filter(c => c !== box && !isContainer(c) && fullyInside(c, box)).map(c => c.id);
}

// A box remembers which parts are in it. A part only joins when you drop it inside an open box,
// and only leaves when you drag it out, so opening a box over other parts never swallows them.
const boxMembers = box => box.state.members || [];

// The open box a part would join if it were dropped where it is now (the topmost one).
function dropBoxFor(c) {
  if (isContainer(c)) return null;
  for (let k = circuit.comps.length - 1; k >= 0; k--) {
    const b = circuit.comps[k];
    if (isContainer(b) && !b.state.closed && fullyInside(c, b)) return b;
  }
  return null;
}

// After a part is dropped: it belongs to the box it was dropped in, and no other.
function settleIntoBox(c) {
  if (isContainer(c)) return;
  const target = dropBoxFor(c);
  if (target && target.type === 'pcb') {
    c.x = target.x + Math.round((c.x - target.x) / 20) * 20;
    c.y = target.y + Math.round((c.y - target.y) / 20) * 20;
  }
  for (const b of circuit.comps) {
    if (!isContainer(b)) continue;
    const m = (b.state.members || []).filter(id => id !== c.id);
    if (b === target) m.push(c.id);
    b.state.members = m;
  }
}

// Highest plug number on one side of a box that has a wire on either face, plus one.
function wiredPlugs(box, side) {
  let n = 0;
  for (const w of circuit.wires) {
    for (const e of [w.from, w.to]) {
      const m = e.c === box.id && new RegExp('^' + side + '(\\d+)i?$').exec(e.p);
      if (m) n = Math.max(n, +m[1] + 1);
    }
  }
  return n;
}

// Keep each box's plug count in step with what is inside it. Wired plugs never disappear.
let hiddenBy = new Map();   // part id -> the closed box hiding it
function updateBoxes() {
  hiddenBy = new Map();
  for (const box of circuit.comps) {
    if (!isContainer(box)) continue;
    if (!Array.isArray(box.state.members)) box.state.members = computeMembers(box);
    box.state.members = box.state.members.filter(id => compById(id));
    if (box.type !== 'box') continue;   // the rest is about a Box's plugs
    const members = box.state.members.map(compById);
    if (box.state.closed) for (const m of members) hiddenBy.set(m.id, box);
    let nIn = 0, nOut = 0;
    for (const m of members) { nIn += TYPES[m.type].inputs.length; nOut += TYPES[m.type].outputs.length; }
    box.state.nIn = Math.max(nIn, wiredPlugs(box, 'L'));
    box.state.nOut = Math.max(nOut, wiredPlugs(box, 'R'));
    // A plug is in use if either of its faces has a wire. Closed boxes show only these.
    const used = (side, n) => range(n).filter(k => wiresAt(box.id, side + k).length || wiresAt(box.id, side + k + 'i').length);
    box.state.usedL = used('L', box.state.nIn);
    box.state.usedR = used('R', box.state.nOut);
    box.state.plugNames ||= {};
  }
}

// The inside face of a closed box is hidden, along with everything wired to it.
const portHidden = (c, def) => hiddenBy.has(c.id) || (def?.inner && c.state.closed);

// What a closed box's plug says: the name of the plug it is wired to inside.
function boxPlugLabel(box, innerId) {
  const w = wiresAt(box.id, innerId)[0];
  if (!w) return '';
  const other = w.from.c === box.id && w.from.p === innerId ? w.to : w.from, oc = compById(other.c);
  const d = oc && portDef(oc, null, other.p);
  return d ? (d.label || d.id) : '';
}

function toggleBox(box) { box.state.closed = !box.state.closed; }

// Which mounting spots of a robot chassis have a part in them.
function mountedZones(chassis) {
  const used = new Set();
  for (const id of boxMembers(chassis)) { const m = compById(id), z = m && mountZone(chassis, m); if (z) used.add(z.name); }
  return used;
}

/* ---------- keyboard keys ---------- */

// Which physical keys are held down right now (by their position on the keyboard, e.g. "KeyF").
const heldKeys = new Set();
let choosingKeyFor = null;   // a Keyboard Key part waiting for you to press its new key
const keyHeld = code => heldKeys.has(code);
const keyInUse = code => circuit.comps.some(c => c.type === 'key' && c.state.code === code);
function keyLabel(e) {
  const arrows = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  if (arrows[e.key]) return arrows[e.key];
  if (e.key === ' ') return 'Space';
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}
window.addEventListener('keyup', e => heldKeys.delete(e.code));
window.addEventListener('blur', () => heldKeys.clear());   // don't leave keys "stuck" when you switch away

const ctx = { now: 0, rt: getRt, keyHeld, chooseKey: c => { choosingKeyFor = choosingKeyFor === c.id ? null : c.id; }, choosingKey: c => choosingKeyFor === c.id, pressKey, sendKeys, tone, laneType, boxPlugLabel, editProgram: c => openProgramEditor(c), mounted: mountedZones };

/* ---------- simulation ---------- */

function sameOut(a, b) {
  for (const k in a) if (!Object.is(a[k], b[k])) return false;
  for (const k in b) if (!(k in a)) return false;
  return true;
}

function simulate(now) {
  ctx.now = now;
  updateBoxes();
  const byId = new Map(circuit.comps.map(c => [c.id, c]));
  const inWire = {};
  for (const w of circuit.wires) inWire[w.to.c + '|' + w.to.p] = w;

  // Re-evaluate everything until nothing changes (or we give up on a wobbly loop).
  for (let iter = 0; iter < 25; iter++) {
    let changed = false;
    for (const c of circuit.comps) {
      const T = TYPES[c.type], r = getRt(c), inp = {};
      for (const p of T.inputs) {
        if (p.type === 'keys') continue;
        let v = p.type === 'sig' ? false : null;
        const w = inWire[c.id + '|' + p.id];
        if (w) {
          const src = byId.get(w.from.c);
          const sv = src && getRt(src).out[w.from.p];
          if (sv !== undefined) v = sv;
        }
        inp[p.id] = v;
      }
      for (const p of portList(c, 'any')) {
        const w = inWire[c.id + '|' + p.id];
        if (!w) continue;
        const src = byId.get(w.from.c), sv = src && getRt(src).out[w.from.p];
        inp[p.id] = sv === undefined ? null : sv;
      }
      r.in = inp;
      const out = (T.eval && T.eval(c, inp, ctx)) || {};
      if (!sameOut(out, r.out)) changed = true;
      r.out = out;
    }
    if (!changed) break;
  }
  for (const c of circuit.comps) TYPES[c.type].commit?.(c, getRt(c).in, ctx);
}

/* ---------- drawing ---------- */

const SIDE_V = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
const OPPOSITE = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

// A wire leaves each plug straight out of the side the plug is on, then curves to meet.
function curve(a, b, sa = 'right', sb = 'left') {
  const reach = s => Math.max(40, 0.5 * (s === 'left' || s === 'right' ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y)));
  const va = SIDE_V[sa], vb = SIDE_V[sb], da = reach(sa), db = reach(sb);
  const pts = [a, { x: a.x + va[0] * da, y: a.y + va[1] * da }, { x: b.x + vb[0] * db, y: b.y + vb[1] * db }, b];
  return { d: `M${a.x},${a.y} C${pts[1].x},${pts[1].y} ${pts[2].x},${pts[2].y} ${b.x},${b.y}`, pts };
}

function bez(p, t) {
  const u = 1 - t;
  const f = (k) => u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k];
  return { x: f('x'), y: f('y') };
}

function compHtml(c) {
  const T = TYPES[c.type], r = getRt(c), { w, h } = sizeOf(c);
  if (T.frameless) return T.draw(c, { in: r.in, out: r.out }, ctx);
  let s = `<rect class="body" width="${w}" height="${h}" rx="14" fill="${T.color}"/>`;
  s += T.draw(c, { in: r.in, out: r.out }, ctx);
  for (const [dir, list] of [['in', T.inputs], ['out', T.outputs]]) {
    list.forEach((p, i) => {
      if (!p.label) return;
      s += `<text x="${dir === 'in' ? 10 : w - 10}" y="${portY(h, list, i) + 4}" class="t-port" text-anchor="${dir === 'in' ? 'start' : 'end'}">${p.label}</text>`;
    });
  }
  // Parts with plugs underneath get their name at the side, out of the way of the wires.
  // A part can carry its own name (double-click the name to change it); otherwise it shows its kind.
  const label = esc(c.name || T.label);
  s += portList(c, 'any').some(p => p.side === 'bottom')
    ? `<text x="${w + 10}" y="${h / 2 + 5}" class="t-label" data-rename="1">${label}</text>`
    : `<text x="${w / 2}" y="${h + 18}" class="t-label" text-anchor="middle" data-rename="1">${label}</text>`;
  return s;
}

function wireBody(type, d, pts, v, now, id) {
  const off = (-(now * 0.06)) % 1008;
  if (type === 'sig') {
    return `<path d="${d}" class="w-base" stroke="${v ? '#ffb800' : '#8d96ad'}" stroke-width="6"/>` +
      (v ? `<path d="${d}" class="w-flow" stroke="#fff6c2" stroke-width="3" stroke-dasharray="0 14" stroke-dashoffset="${off}"/>` : '');
  }
  if (type === 'num') {
    const has = v !== null && v !== undefined;
    let s = `<path d="${d}" class="w-base" stroke="${has ? '#7c5cff' : '#b8b0de'}" stroke-width="10"/>`;
    if (has) {
      s += `<path d="${d}" class="w-flow" stroke="#e5dcff" stroke-width="4" stroke-dasharray="0 18" stroke-dashoffset="${off}"/>`;
      const m = bez(pts, 0.5), txt = fmtNum(v), bw = 16 + txt.length * 8;
      s += `<g transform="translate(${m.x},${m.y})"><rect x="${-bw / 2}" y="-12" width="${bw}" height="24" rx="12" fill="#fff" stroke="#7c5cff" stroke-width="3"/>` +
        `<text y="5" text-anchor="middle" class="t-bubble">${esc(txt)}</text></g>`;
    }
    return s;
  }
  if (type === 'pwr') {
    // Power: a thick red cable, bright with moving sparks when power is flowing.
    return `<path d="${d}" class="w-base" stroke="${v ? '#e03131' : '#8f3b3b'}" stroke-width="9"/>` +
      (v ? `<path d="${d}" class="w-flow" stroke="#ffd8a8" stroke-width="3" stroke-dasharray="0 14" stroke-dashoffset="${off}"/>` : '');
  }
  if (type === 'rod') {
    // A steering rod: a thin silver rod, with a bend marker showing which way it's pushing.
    const m = bez(pts, 0.5), turn = typeof v === 'number' ? v : 0;
    return `<path d="${d}" class="w-base" stroke="#495057" stroke-width="5"/><path d="${d}" class="w-base" stroke="#ced4da" stroke-width="2"/>` +
      (turn ? `<text x="${m.x}" y="${m.y - 8}" text-anchor="middle" class="t-pulse" style="fill:#495057">${turn < 0 ? '◀' : '▶'}</text>` : '');
  }
  if (type === 'axle') {
    // An axle: a grey striped shaft whose stripes run along it while it turns (backwards if reversing).
    const turn = v ? (-(now * 0.04 * v)) % 1008 : 0;
    return `<path d="${d}" class="w-base" stroke="#868e96" stroke-width="10"/>` +
      `<path d="${d}" class="w-flow" stroke="${v ? '#dee2e6' : '#adb5bd'}" stroke-width="10" stroke-linecap="butt" stroke-dasharray="4 8" stroke-dashoffset="${turn}"/>`;
  }
  // keys
  let s = `<path d="${d}" class="w-base" stroke="#2bb673" stroke-width="5" stroke-dasharray="2 9"/>`;
  const arr = (pulses.get(id) || []).filter(p => now - p.t < 450);
  pulses.set(id, arr);
  for (const p of arr) {
    const m = bez(pts, (now - p.t) / 450);
    s += `<g transform="translate(${m.x},${m.y})"><circle r="13" fill="#2bb673" stroke="#fff" stroke-width="3"/><text y="4" text-anchor="middle" class="t-pulse">${esc(p.key)}</text></g>`;
  }
  return s;
}

function renderWires(now, front) {
  const out = { back: '', front: '' };
  let s = '';
  // Where a wire end is drawn: at its plug, or, if the plug is hidden in a closed box, at the box's edge.
  const endAt = (c, pid, isSource) => {
    const box = hiddenBy.get(c.id);
    if (!box) return { pos: portPos(c, null, pid), side: portSide(c, pid) };
    const { w, h } = sizeOf(box);
    return { pos: { x: box.x + (isSource ? w : 0), y: box.y + h / 2 }, side: isSource ? 'right' : 'left' };
  };
  const onBoard = typeof pcbBoardMap === 'function' ? pcbBoardMap() : new Map();   // circuit boards (pcb.js)
  for (const w of circuit.wires) {
    const a = compById(w.from.c), b = compById(w.to.c);
    if (!a || !b) continue;
    const da = portDef(a, null, w.from.p), db = portDef(b, null, w.to.p);
    if (!da || !db) continue;
    // Wires that live entirely inside a closed box are hidden.
    if ((da.inner && a.state.closed) || (db.inner && b.state.closed)) continue;
    if (hiddenBy.has(a.id) && hiddenBy.has(b.id)) continue;
    const type = wireType(w), ea = endAt(a, w.from.p, true), eb = endAt(b, w.to.p, false);
    let { d, pts } = curve(ea.pos, eb.pos, ea.side, eb.side);
    // Between two parts on the same circuit board, the wire is a tidy copper trace instead
    // (or not drawn at all while the board's traces are hidden, unless you point at one of its parts).
    const pcb = onBoard.get(a.id);
    const trace = pcb && pcb === onBoard.get(b.id) ? routeBoard(pcb).get(w.id) : null;
    const isSel = sel?.kind === 'wire' && sel.id === w.id;
    if (trace && pcb.state.traces === false && !isSel && pcbHover !== a.id && pcbHover !== b.id) continue;
    if (trace) { d = trace.d; pts = [trace.mid, trace.mid, trace.mid, trace.mid]; }
    s += '<g class="wire">';
    if (isSel) s += `<path d="${d}" class="w-sel" stroke-width="${type === 'num' ? 22 : 18}"/>`;
    s += trace ? traceBody(type, d, getRt(a).out[w.from.p], now, trace.mid) : wireBody(type, d, pts, getRt(a).out[w.from.p], now, w.id);
    s += `<path d="${d}" class="w-hit" data-wire="${w.id}"/>`;
    if (isSel) {
      const m = bez(pts, 0.3);
      s += `<g data-delwire="${w.id}" class="delbtn" transform="translate(${m.x},${m.y})"><circle r="14"/><path d="M-5,-5L5,5M5,-5L-5,5"/></g>`;
    }
    s += '</g>';
    // In front if it touches something inside an open box. A wire to an open box's outside face
    // comes from outside, so it stays behind.
    const inFront = (c, d) => front.has(c.id) && !(c.type === 'box' && !d.inner);
    out[inFront(a, da) || inFront(b, db) ? 'front' : 'back'] += s;
    s = '';
  }
  return out;
}

function portShape(type, on) {
  if (type === 'any') return '<circle r="7" class="pshape"/>';
  if (type === 'sig') return `<circle r="7" class="pshape${on ? ' on' : ''}"/>`;
  if (type === 'keys') return '<rect x="-6" y="-6" width="12" height="12" transform="rotate(45)" class="pshape"/>';
  if (type === 'pwr') return `<path d="M0,-9 L8,0 L0,9 L-8,0 Z" class="pshape${on ? ' on' : ''}"/>`;
  if (type === 'axle') return '<path d="M-8,0 L-4,-7 L4,-7 L8,0 L4,7 L-4,7 Z" class="pshape"/>';
  if (type === 'rod') return '<rect x="-8" y="-4" width="16" height="8" rx="4" class="pshape"/>';
  return '<rect x="-7" y="-7" width="14" height="14" rx="3" class="pshape"/>';
}

function renderPorts(now, front) {
  const wiring = drag?.kind === 'wire' ? drag : null;
  const out = { back: '', front: '' };
  for (const c of circuit.comps) {
    const r = getRt(c);
    let s = '';
    for (const dir of ['in', 'out', 'any']) {
      for (const p of portList(c, dir)) {
        if (portHidden(c, p)) continue;
        const pos = portPos(c, dir, p.id), type = portTypeOf(c, p.id);
        let cls = 'port ' + type, extra = '';
        if (wiring) {
          const isSnap = wiring.snap && wiring.snap.c === c.id && wiring.snap.p === p.id && wiring.snap.dir === dir;
          const isFrom = wiring.from.c === c.id && wiring.from.p === p.id && wiring.from.dir === dir;
          if (isSnap) extra = '<circle r="18" class="ring"/>';
          else if (canConnect(wiring.from, { c: c.id, p: p.id, dir, type })) extra = `<circle r="${(13 + 3 * Math.sin(now / 140)).toFixed(1)}" class="ring"/>`;
          else if (!isFrom) cls += ' dim';
        }
        const on = (type === 'sig' || type === 'pwr') && (dir === 'in' ? r.in[p.id] : dir === 'out' ? r.out[p.id] : (r.in[p.id] ?? r.out[p.id]));
        s += `<g class="${cls}" data-c="${c.id}" data-p="${p.id}" data-dir="${dir}" transform="translate(${pos.x},${pos.y})">` +
          `<circle r="14" class="phit"/>${extra}${portShape(type, on)}</g>`;
      }
    }
    out[front.has(c.id) ? 'front' : 'back'] += s;
  }
  return out;
}

function renderTemp() {
  if (drag?.kind !== 'wire') return '';
  const from = drag.from, fc = compById(from.c);
  if (!fc) return '';
  const start = portPos(fc, null, from.p), fromSide = portSide(fc, from.p);
  let end = { x: drag.x, y: drag.y }, endSide = OPPOSITE[fromSide];
  if (drag.snap) {
    const sc = compById(drag.snap.c);
    end = portPos(sc, null, drag.snap.p);
    endSide = portSide(sc, drag.snap.p);
  }
  const { d } = curve(start, end, fromSide, endSide);
  return `<path d="${d}" class="temp ${from.type}"/>`;
}

// Boxes sit underneath wires and parts.
const boxLayer = document.getElementById('boxes');
const frontBoxLayer = document.getElementById('frontBoxes');
const frontWireLayer = document.getElementById('frontWires');
const frontCompLayer = document.getElementById('frontComps');
const frontPortLayer = document.getElementById('frontPorts');

// Open boxes, what is inside them, and whatever is being dragged are drawn in front of everything
// else, so an open box's (mostly solid) background hides the clutter behind it.
function frontSet() {
  const f = new Set();
  for (const b of circuit.comps) {
    if (!isContainer(b) || b.state.closed) continue;
    f.add(b.id);
    boxMembers(b).forEach(id => f.add(id));
  }
  if (drag?.kind === 'move') { f.add(drag.c.id); (drag.carry || []).forEach(m => f.add(m.id)); }
  return f;
}
const layerFor = (c, front) => front.has(c.id) ? (isContainer(c) ? frontBoxLayer : frontCompLayer) : (isContainer(c) ? boxLayer : compLayer);

function render(now) {
  const dropTarget = drag?.kind === 'move' && drag.moved ? dropBoxFor(drag.c) : null;
  const front = frontSet();
  world.setAttribute('transform', `translate(${pan.x},${pan.y})`);
  const alive = new Set();
  for (const c of circuit.comps) {
    alive.add(c.id);
    const r = getRt(c);
    if (!r.el) {
      r.el = document.createElementNS(SVGNS, 'g');
      r.el.setAttribute('class', 'comp');
      r.el.dataset.id = c.id;
    }
    const layer = layerFor(c, front);
    if (r.el.parentNode !== layer) layer.appendChild(r.el);
    r.el.style.display = hiddenBy.has(c.id) ? 'none' : '';
    r.el.setAttribute('transform', `translate(${c.x},${c.y})`);
    r.el.classList.toggle('selected', sel?.kind === 'comp' && sel.id === c.id);
    if (isContainer(c)) r.el.classList.toggle('drop-target', !!dropTarget && dropTarget === c);
    const html = compHtml(c);
    if (html !== r.html) { r.el.innerHTML = html; r.html = html; }
  }
  // Tidy up anything that was removed.
  for (const [id, r] of rt) if (!alive.has(id)) { r.el?.remove(); stopTone(r); rt.delete(id); }
  if (sel?.kind === 'wire' && !circuit.wires.some(w => w.id === sel.id)) sel = null;

  const wires = renderWires(now, front), ports = renderPorts(now, front);
  wireLayer.innerHTML = wires.back;
  frontWireLayer.innerHTML = wires.front;
  portLayer.innerHTML = ports.back;
  frontPortLayer.innerHTML = ports.front;
  overlay.innerHTML = renderTemp();
  // The welcome card is for an empty board, unless you're following a handbook project.
  welcome.hidden = circuit.comps.length > 0 || (typeof guideProject !== 'undefined' && !!guideProject);
}

function loop() {
  const now = performance.now();
  simulate(now);
  render(now);
  if (typeof arenaFrame === 'function') arenaFrame(now);   // robots drive in the Arena (arena.js)
  requestAnimationFrame(loop);
}

/* ---------- board interaction ---------- */

function toWorld(e) {
  const r = board.getBoundingClientRect();
  return { x: e.clientX - r.left - pan.x, y: e.clientY - r.top - pan.y };
}

function overTrash(e) {
  const r = trash.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

// Assisted wiring: hovering over a part snaps to its nearest matching plug;
// otherwise snap to any matching plug close to the pointer.
function findSnap(w, from) {
  let best = null, bestScore = Infinity;
  for (const c of circuit.comps) {
    if (c.id === from.c || hiddenBy.has(c.id)) continue;
    const { w: cw, h: ch } = sizeOf(c);
    // A box is big, so pointing inside it shouldn't grab its plugs; only nearby plugs count.
    const inside = !isContainer(c) && w.x >= c.x - 12 && w.x <= c.x + cw + 12 && w.y >= c.y - 12 && w.y <= c.y + ch + 12;
    for (const dir of ['in', 'out', 'any']) {
      for (const p of portList(c, dir)) {
        if (portHidden(c, p)) continue;
        if (!canConnect(from, { c: c.id, p: p.id, dir, type: portTypeOf(c, p.id) })) continue;
        const pos = portPos(c, dir, p.id), d = Math.hypot(pos.x - w.x, pos.y - w.y);
        const score = inside ? d - 10000 : d;
        if ((inside || d < 40) && score < bestScore) { bestScore = score; best = { c: c.id, p: p.id, dir }; }
      }
    }
  }
  return best;
}

function capture(e) { try { board.setPointerCapture(e.pointerId); } catch { /* ignore */ } }

board.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  ensureAudio();
  const w = toWorld(e), tg = e.target;

  const del = tg.closest('[data-delwire]');
  if (del) { removeWire(del.dataset.delwire); sel = null; return; }

  const saveChip = tg.closest('[data-savechip]');
  if (saveChip) { const b = compById(saveChip.closest('.comp').dataset.id); if (b) { sel = { kind: 'comp', id: b.id }; saveBoxAsChip(b); } return; }

  const boxToggle = tg.closest('[data-boxtoggle]');
  if (boxToggle) { const b = compById(boxToggle.closest('.comp').dataset.id); if (b) { toggleBox(b); sel = { kind: 'comp', id: b.id }; } return; }

  const pcbToggle = tg.closest('[data-pcbtoggle]');
  if (pcbToggle) { const b = compById(pcbToggle.closest('.comp').dataset.id); if (b) { b.state.traces = b.state.traces === false; sel = { kind: 'comp', id: b.id }; } return; }

  const resize = tg.closest('[data-resize]');
  if (resize) {
    const b = compById(resize.closest('.comp').dataset.id), { w: bw, h: bh } = sizeOf(b);
    sel = { kind: 'comp', id: b.id };
    drag = { kind: 'resize', c: b, sx: w.x, sy: w.y, w0: bw, h0: bh };
    capture(e);
    return;
  }

  const portEl = tg.closest('.port');
  if (portEl) {
    const { c, p, dir } = portEl.dataset;
    let from = { c, p, dir, type: portTypeOf(compById(c), p) };
    if (dir === 'in' || dir === 'any') {
      // Grabbing a plugged-in input (or two-way plug) picks the wire back up from its other end.
      const ex = circuit.wires.find(x => (x.to.c === c && x.to.p === p) || (dir === 'any' && x.from.c === c && x.from.p === p));
      if (ex) {
        removeWire(ex.id);
        const other = ex.to.c === c && ex.to.p === p ? ex.from : ex.to, oc = compById(other.c);
        from = { c: other.c, p: other.p, dir: findPort(oc, other.p).dir, type: portTypeOf(oc, other.p) };
      }
    }
    drag = { kind: 'wire', from, x: w.x, y: w.y, snap: null };
    sel = null;
    capture(e);
    return;
  }

  const compEl = tg.closest('.comp');
  // Pressing the empty inside of an open box or a circuit board pans, rather than grabbing it.
  if (compEl && !tg.classList.contains('boxfill') && !tg.classList.contains('pcbfill') && !tg.classList.contains('pcbgrid')) {
    const c = compById(compEl.dataset.id);
    if (!c) return;
    sel = { kind: 'comp', id: c.id };
    // Bring to front.
    circuit.comps.splice(circuit.comps.indexOf(c), 1);
    circuit.comps.push(c);
    const r = getRt(c), layer = r.el?.parentNode;
    if (layer && r.el !== layer.lastChild) layer.appendChild(r.el);

    const act = tg.closest('[data-act]');
    if (act) {
      const data = { ...act.dataset };
      TYPES[c.type].onAct?.(c, data.act, data, ctx);
      drag = { kind: 'act', c, data };
    } else {
      // Moving a box carries everything inside it. Grabbing a name (to rename it) is never a tap.
      const carry = isContainer(c) ? boxMembers(c).map(compById).filter(Boolean) : [];
      drag = { kind: 'move', c, carry, offx: w.x - c.x, offy: w.y - c.y, sx: e.clientX, sy: e.clientY, moved: false, noTap: !!tg.closest('[data-rename]'), nameEl: tg.closest('[data-rename]') };
    }
    capture(e);
    return;
  }

  const wireEl = tg.closest('[data-wire]');
  if (wireEl) { sel = { kind: 'wire', id: wireEl.dataset.wire }; return; }

  sel = null;
  drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y };
  capture(e);
});

board.addEventListener('pointermove', e => {
  if (!drag) return;
  const w = toWorld(e);
  if (drag.kind === 'move') {
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) {
      drag.moved = true;
      trash.classList.add('active');
    }
    if (drag.moved) {
      const nx = Math.round((w.x - drag.offx) / 10) * 10, ny = Math.round((w.y - drag.offy) / 10) * 10;
      const dx = nx - drag.c.x, dy = ny - drag.c.y;
      drag.c.x = nx; drag.c.y = ny;
      for (const m of drag.carry) { m.x += dx; m.y += dy; }
      trash.classList.toggle('over', overTrash(e));
    }
  } else if (drag.kind === 'resize') {
    drag.c.state.w = Math.max(160, Math.round((drag.w0 + w.x - drag.sx) / 10) * 10);
    drag.c.state.h = Math.max(100, Math.round((drag.h0 + w.y - drag.sy) / 10) * 10);
  } else if (drag.kind === 'wire') {
    drag.x = w.x; drag.y = w.y;
    drag.snap = findSnap(w, drag.from);
  } else if (drag.kind === 'pan') {
    pan.x = drag.px + e.clientX - drag.sx;
    pan.y = drag.py + e.clientY - drag.sy;
  }
});

function endDrag(e) {
  if (!drag) return;
  if (drag.kind === 'move') {
    if (!drag.moved) {
      if (drag.noTap) nameTapped(drag.c, drag.nameEl);
      else TYPES[drag.c.type].onClick?.(drag.c, ctx);
    }
    else if (overTrash(e)) deleteComp(drag.c);
    else settleIntoBox(drag.c);
    trash.classList.remove('active', 'over');
  } else if (drag.kind === 'wire') {
    if (drag.snap) connect(drag.from, drag.snap);
  } else if (drag.kind === 'act') {
    TYPES[drag.c.type].onActUp?.(drag.c, drag.data.act, drag.data, ctx);
  } else if (drag.kind === 'resize') {
    // Shrinking a box past a part lets that part out.
    const b = drag.c;
    b.state.members = boxMembers(b).filter(id => fullyInside(compById(id), b));
  }
  drag = null;
}
board.addEventListener('pointerup', endDrag);
board.addEventListener('pointercancel', endDrag);

/* ---------- renaming ---------- */

// Double-clicking a label or a part's name edits it in place. The board captures the pointer
// while you press (so dragging works), which hides the real target from 'dblclick' events,
// so double taps are spotted here instead: two taps on the same name, without moving it.
let lastNameTap = null;
function nameTapped(c, el) {
  const now = performance.now();
  if (lastNameTap && lastNameTap.id === c.id && now - lastNameTap.t < 500) {
    lastNameTap = null;
    editName(c, el);
  } else lastNameTap = { id: c.id, t: now };
}

function editName(c, el) {
  if (el.dataset.plug) return editPlugName(c, el);
  if (c.type === 'note') return editNote(c, el);
  const T = TYPES[c.type], isLabel = c.type === 'label';
  const stage = document.querySelector('.stage').getBoundingClientRect(), r = el.getBoundingClientRect();
  const input = document.createElement('input');
  input.className = 'name-edit';
  input.value = isLabel ? c.state.text : (c.name || T.label);
  input.style.left = `${r.left - stage.left + r.width / 2}px`;
  input.style.top = `${r.top - stage.top + r.height / 2}px`;
  document.querySelector('.stage').appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = keep => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    input.remove();
    if (!keep) return;
    if (isLabel) { if (v) c.state.text = v; }
    else if (!v || v === T.label) delete c.name;
    else c.name = v;
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

// Write on a note: a multi-line box over it. Enter is a new line; Ctrl/⌘+Enter or clicking away
// saves; Escape cancels.
function editNote(c, el) {
  const stage = document.querySelector('.stage'), sr = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
  const area = document.createElement('textarea');
  area.className = 'note-edit';
  area.value = c.state.text;
  area.style.left = `${r.left - sr.left}px`;
  area.style.top = `${r.top - sr.top}px`;
  area.style.width = `${Math.max(260, r.width)}px`;
  area.style.height = `${Math.max(140, r.height + 40)}px`;
  stage.appendChild(area);
  area.focus();
  let finished = false;
  const finish = keep => {
    if (finished) return;
    finished = true;
    const v = area.value.replace(/\s+$/, '');
    area.remove();
    if (keep && v.trim()) c.state.text = v;
  };
  area.addEventListener('keydown', e => {
    if (e.key === 'Escape') finish(false);
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) finish(true);
  });
  area.addEventListener('blur', () => finish(true));
}

// Name one of a box's plugs. An empty name goes back to the guess.
function editPlugName(box, el) {
  const lane = el.dataset.plug, names = box.state.plugNames ||= {};
  inPlaceInput(el, names[lane] || el.textContent, v => { if (v) names[lane] = v; else delete names[lane]; });
}

// A text box over an element on the board; calls done(text) on Enter or clicking away.
function inPlaceInput(el, value, done) {
  const stage = document.querySelector('.stage'), sr = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
  const input = document.createElement('input');
  input.className = 'name-edit';
  input.value = value;
  input.style.left = `${r.left - sr.left + r.width / 2}px`;
  input.style.top = `${r.top - sr.top + r.height / 2}px`;
  stage.appendChild(input);
  input.focus();
  input.select();
  let finished = false;
  const finish = keep => {
    if (finished) return;
    finished = true;
    const v = input.value.trim();
    input.remove();
    if (keep) done(v);
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
  input.addEventListener('blur', () => finish(true));
}

/* ---------- keyboard ---------- */

const KEYMAP = { '-': '−', '*': '×', 'x': '×', 'X': '×', '/': '÷', 'Enter': '=', '=': '=', 'Escape': 'C', 'c': 'C', 'C': 'C', '+': '+', '.': '.' };

window.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select')) return;   // typing a name, not driving the circuit
  // Choosing the key for a Keyboard Key part: the next key pressed is its key (Escape cancels).
  if (choosingKeyFor) {
    const c = compById(choosingKeyFor);
    if (c && e.key !== 'Escape') { c.state.code = e.code; c.state.label = keyLabel(e); }
    choosingKeyFor = null;
    e.preventDefault();
    return;
  }
  heldKeys.add(e.code);
  // A key used by a Keyboard Key part only does that job (so Backspace or a digit won't do anything else).
  if (keyInUse(e.code)) { e.preventDefault(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
    if (sel.kind === 'comp') { const c = compById(sel.id); if (c) deleteComp(c); } else removeWire(sel.id);
    sel = null;
    e.preventDefault();
    return;
  }
  const key = /^[0-9]$/.test(e.key) ? e.key : KEYMAP[e.key];
  if (!key) return;
  const selected = sel?.kind === 'comp' && compById(sel.id);
  const pad = selected?.type === 'keypad' ? selected : circuit.comps.find(c => c.type === 'keypad');
  if (pad) { pressKey(pad, key); e.preventDefault(); }
});

/* ---------- palette ---------- */

function buildPalette() {
  const aside = document.getElementById('palette');
  const listed = new Set(CATEGORIES.flatMap(cat => cat.items));
  for (const type of Object.keys(TYPES)) if (!listed.has(type)) console.warn('Part missing from the palette:', type);
  for (const cat of CATEGORIES) {
    const h = document.createElement('h3');
    h.textContent = cat.name;
    h.style.setProperty('--c', cat.color);
    const grid = document.createElement('div');
    grid.className = 'pal-grid';
    for (const type of cat.items) {
      const T = TYPES[type];
      const item = document.createElement('div');
      item.className = 'pal-item';
      item.dataset.type = type;
      // Outputs have dark bodies on the board, so their palette tiles use the group colour.
      item.style.setProperty('--c', cat.id === 'outputs' ? cat.color : T.color);
      item.title = T.desc;
      item.innerHTML = `<span class="pal-icon${T.iconText ? ' txt' : ''}">${T.icon}</span><span class="pal-name">${T.label}</span>`;
      item.addEventListener('pointerdown', e => startPaletteDrag(e, type, item));
      grid.appendChild(item);
    }
    aside.append(h, grid);
  }
  // Your own chips (filled in by chips.js).
  const h = document.createElement('h3');
  h.textContent = 'My Chips';
  h.style.setProperty('--c', '#3b3f63');
  const grid = document.createElement('div');
  grid.className = 'pal-grid';
  grid.id = 'myChipsGrid';
  aside.append(h, grid);
}

function startPaletteDrag(e, type, item) {
  const T = TYPES[type];
  paletteDrag(e, item, { w: T.w, h: T.h }, (x, y) => addComp(type, x, y));
}

// Drag something from the palette onto the board. `size` is used to centre it under the pointer;
// `place(x, y)` creates it and returns the new part.
function paletteDrag(e, item, size, place) {
  if (e.button !== 0) return;
  e.preventDefault();
  ensureAudio();
  const ghost = document.createElement('div');
  ghost.className = 'ghost';
  ghost.innerHTML = item.innerHTML;
  ghost.style.setProperty('--c', item.style.getPropertyValue('--c'));
  ghost.hidden = true;
  document.body.appendChild(ghost);
  const sx = e.clientX, sy = e.clientY;
  let moved = false;

  const move = ev => {
    if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 5) moved = true;
    ghost.hidden = !moved;
    ghost.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px)`;
  };
  const up = ev => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    ghost.remove();
    const r = board.getBoundingClientRect();
    let x, y;
    if (moved) {
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;
      x = ev.clientX - r.left - pan.x - size.w / 2;
      y = ev.clientY - r.top - pan.y - size.h / 2;
    } else {
      // A plain tap drops the part near the middle of the board.
      const n = circuit.comps.length % 6;
      x = r.width / 2 - pan.x - size.w / 2 + n * 24 - 60;
      y = r.height / 2 - pan.y - size.h / 2 + n * 24 - 60;
    }
    const c = place(x, y);
    settleIntoBox(c);
    sel = { kind: 'comp', id: c.id };
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

/* ---------- examples ---------- */

// A full adder: adds two bits plus a carry, giving a sum bit and a carry out. Five gates:
// sum = a XOR b XOR carry-in, carry-out = (a AND b) OR ((a XOR b) AND carry-in).
// Written as a chip recipe (see chips.js) so the 4-bit adder example can fill boxes with it.
const FULL_ADDER = {
  name: 'Full Adder', w: 500, h: 280,
  plugNames: { L0: 'a', L1: 'b', L2: 'carry in', R0: 'sum', R1: 'carry out' },
  members: [
    { id: 'x1', type: 'xor', dx: 70, dy: 50, state: {} },
    { id: 'a1', type: 'and', dx: 70, dy: 170, state: {} },
    { id: 'x2', type: 'xor', dx: 210, dy: 40, state: {} },
    { id: 'a2', type: 'and', dx: 210, dy: 130, state: {} },
    { id: 'o1', type: 'or', dx: 340, dy: 170, state: {} },
  ],
  wires: [
    ['@box', 'L0i', 'x1', 'a'], ['@box', 'L0i', 'a1', 'a'],
    ['@box', 'L1i', 'x1', 'b'], ['@box', 'L1i', 'a1', 'b'],
    ['@box', 'L2i', 'x2', 'b'], ['@box', 'L2i', 'a2', 'b'],
    ['x1', 'out', 'x2', 'a'], ['x1', 'out', 'a2', 'a'],
    ['x2', 'out', '@box', 'R0i'],
    ['a1', 'out', 'o1', 'a'], ['a2', 'out', 'o1', 'b'],
    ['o1', 'out', '@box', 'R1i'],
  ].map(([fc, fp, tc, tp]) => ({ from: { c: fc, p: fp }, to: { c: tc, p: tp } })),
};

// Random Wait: a pulse on start comes out of "time's up" a random 1 to 6 seconds later.
// The Random chip picks the number of seconds and feeds the Delay chip's secs plug.
const RANDOM_WAIT = {
  name: 'Random Wait', w: 420, h: 230,
  plugNames: { L0: 'start', R0: "time's up" },
  members: [
    { id: 'r', type: 'random', dx: 60, dy: 50, state: { value: 1, prev: false } },
    { id: 'd', type: 'delay', dx: 250, dy: 90, state: {} },
  ],
  wires: [
    ['@box', 'L0i', 'r', 'roll'], ['@box', 'L0i', 'd', 'in'],
    ['r', 'out', 'd', 'secs'],
    ['d', 'out', '@box', 'R0i'],
  ].map(([fc, fp, tc, tp]) => ({ from: { c: fc, p: fp }, to: { c: tc, p: tp } })),
};

// The 4-bit computer, shared by the computer examples. Returns its parts for adding extras.
function buildComputer(b, program = 'countdown') {
  const clock = b.add('clock', 20, 40), run = b.add('onoff', 20, 140), tick = b.add('and', 170, 80);
  clock.name = 'Clock'; run.name = 'RUN'; tick.name = 'Tick';
  const bat = b.add('battery', 20, 560), reset = b.add('button', 130, 552);
  reset.name = 'RESET';
  const pc = b.add('pc', 330, 330), card = b.add('program', 520, 260);
  const cu = b.add('box', 820, 40);
  fillBox(cu, CONTROL_UNIT);
  const alu = b.add('alu', 820, 330), pick = b.add('picker', 990, 333);
  const regA = b.add('register', 1160, 352), regOut = b.add('register', 1160, 520), screen = b.add('lcd', 1350, 519);
  const halted = b.add('bulb', 1060, 198);
  regA.name = 'Register A'; regOut.name = 'Output'; screen.name = 'Screen'; halted.name = 'Halted'; halted.state.color = 1;
  updateBoxes();   // work out the Control Unit's plugs before wiring to them

  // The clock only ticks while RUN is on.
  b.wire(clock, 'out', tick, 'a'); b.wire(run, 'out', tick, 'b');
  b.wire(tick, 'out', cu, 'L0');
  // Fetch: the counter picks a line, the card gives its instruction.
  b.wire(pc, 'out', card, 'address');
  b.wire(card, 'op', cu, 'L1');
  b.wire(regA, 'zero', cu, 'L2');
  // Execute: the Control Unit's outputs drive everything else.
  b.wire(cu, 'R0', regA, 'store');
  b.wire(cu, 'R1', pick, 'pick');
  b.wire(cu, 'R2', alu, 'sub');
  b.wire(cu, 'R3', regOut, 'store');
  b.wire(cu, 'R4', pc, 'step');
  b.wire(cu, 'R5', pc, 'jump');
  b.wire(cu, 'R6', halted, 'in');
  // The datapath: register A and the card's number go through the ALU (or straight through
  // for LOAD) and back into register A. OUT copies register A to the output register.
  b.wire(regA, 'out', alu, 'a');
  b.wire(card, 'value', alu, 'b');
  b.wire(alu, 'out', pick, 'a');
  b.wire(card, 'value', pick, 'b');
  b.wire(pick, 'out', regA, 'in');
  b.wire(card, 'value', pc, 'to');
  b.wire(regA, 'out', regOut, 'in');
  b.wire(regOut, 'out', screen, 'in');
  // RESET: back to line 0 with empty registers.
  b.wire(bat, 'out', reset, 'in');
  b.wire(reset, 'out', pc, 'reset');
  b.wire(reset, 'out', regA, 'clear');
  b.wire(reset, 'out', regOut, 'clear');
  cu.state.closed = true;
  card.state.rows = programRows(program);
  clock.state.speed = 1;
  return { clock, card, regOut, screen };
}

// A standard kit robot: a chassis with its wheels, and a battery pack, motor driver and two motors
// in the electronics bay, all wired up (driver A = left motor, B = right motor). `sensors` lists
// [part type, mounting spot] pairs; each sensor gets power from the battery pack's logic plug.
function buildKitRobot(b, { x, y, kind = 'chassis2', name, sensors = [], swapRight = false }) {
  const ch = b.add(kind, x, y);
  ch.name = name;
  const zoneNamed = n => CHASSIS_ZONES[kind].find(z => z.name === n);
  const mount = (type, spot) => {
    const z = zoneNamed(spot), T = TYPES[type];
    return b.add(type, x + (z.x0 + z.x1) / 2 - T.w / 2, y + (z.y0 + z.y1) / 2 - T.h / 2 - 6);
  };
  const battery = b.add('kitBattery', x + 30, y + 480), driver = b.add('driver', x + 170, y + 466);
  const motorL = b.add('motor', x + 350, y + 466), motorR = b.add('motor', x + 350, y + 568);
  motorL.name = 'Left motor'; motorR.name = 'Right motor';
  const wheelSpots = kind === 'chassis4' ? [['wheelFL', motorL], ['wheelBL', motorL], ['wheelFR', motorR], ['wheelBR', motorR]] : [['wheelL', motorL], ['wheelR', motorR]];
  const wheels = wheelSpots.map(([spot, motor]) => { const w = mount('wheel', spot); b.wire(motor, 'shaft', w, 'shaft'); return w; });
  b.wire(battery, 'motor', driver, 'power');
  b.wire(driver, 'aP', motorL, 'p'); b.wire(driver, 'aN', motorL, 'n');
  // swapRight wires the right motor the wrong way round (for the "wired backwards" puzzle).
  b.wire(driver, 'bP', motorR, swapRight ? 'n' : 'p'); b.wire(driver, 'bN', motorR, swapRight ? 'p' : 'n');
  const parts = {};
  for (const [type, spot] of sensors) {
    const sensor = mount(type, spot);
    parts[spot] = sensor;
    b.wire(battery, 'logic', sensor, type === 'kitBump' ? 'in' : 'power');
  }
  for (const c of [battery, driver, motorL, motorR, ...wheels, ...Object.values(parts)]) settleIntoBox(c);
  return { chassis: ch, battery, driver, motorL, motorR, wheels, sensors: parts };
}

// A kit car: a car chassis with four wheels, a battery pack, motor driver and one motor (driver A)
// turning both back wheels, and a steering servo joined to both front wheels.
function buildKitCar(b, { x, y, name }) {
  const ch = b.add('chassisCar', x, y);
  ch.name = name;
  const zoneNamed = n => CHASSIS_ZONES.chassisCar.find(z => z.name === n);
  const mount = (type, spot) => {
    const z = zoneNamed(spot), T = TYPES[type];
    return b.add(type, x + (z.x0 + z.x1) / 2 - T.w / 2, y + (z.y0 + z.y1) / 2 - T.h / 2 - 6);
  };
  const battery = b.add('kitBattery', x + 30, y + 480), driver = b.add('driver', x + 170, y + 466), motor = b.add('motor', x + 350, y + 500);
  motor.name = 'Drive motor';
  const fl = mount('wheel', 'wheelFL'), fr = mount('wheel', 'wheelFR'), bl = mount('wheel', 'wheelBL'), br = mount('wheel', 'wheelBR');
  const servo = mount('servo', 'steer');
  b.wire(battery, 'motor', driver, 'power');
  b.wire(driver, 'aP', motor, 'p'); b.wire(driver, 'aN', motor, 'n');
  b.wire(motor, 'shaft', bl, 'shaft'); b.wire(motor, 'shaft', br, 'shaft');
  b.wire(servo, 'link', fl, 'steer'); b.wire(servo, 'link', fr, 'steer');
  for (const c of [battery, driver, motor, fl, fr, bl, br, servo]) settleIntoBox(c);
  return { chassis: ch, battery, driver, motor, servo, wheels: { fl, fr, bl, br } };
}

const EXAMPLES = {
  doorbell: {
    icon: '🔔', name: 'Doorbell', blurb: 'Press the button, hear the bell.',
    tip: 'Hold the red button to ring the bell. (Check the sound is on!)',
    build(b) {
      const bat = b.add('battery', 40, 128), press = b.add('button', 180, 120), bell = b.add('buzzer', 320, 124);
      b.wire(bat, 'out', press, 'in');
      b.wire(press, 'out', bell, 'in');
    },
  },
  nightLight: {
    icon: '🌙', name: 'Night light', blurb: 'A light that comes on when it gets dark.',
    tip: 'Tap the light sensor to make it night. The NOT gate flips "it\'s light" into "it\'s dark", so the bulb comes on.',
    build(b) {
      const sense = b.add('lightsensor', 40, 120), not = b.add('not', 200, 123), bulb = b.add('bulb', 360, 113);
      b.wire(sense, 'out', not, 'a');
      b.wire(not, 'out', bulb, 'in');
    },
  },
  lamp: {
    icon: '💡', name: 'One-button lamp', blurb: 'Press once for on, press again for off.',
    tip: 'Press the red button. The toggle chip remembers whether the lamp is on, and each press flips it.',
    build(b) {
      const bat = b.add('battery', 40, 152), press = b.add('button', 170, 144), tog = b.add('toggle', 320, 154), bulb = b.add('bulb', 500, 160);
      b.wire(bat, 'out', press, 'in');
      b.wire(press, 'out', tog, 'flip');
      b.wire(tog, 'out', bulb, 'in');
    },
  },
  hallway: {
    icon: '⏳', name: 'Hallway light', blurb: 'Stays on for a few seconds, then turns itself off.',
    tip: 'Press the red button. The timer keeps the light on for 5 seconds after you let go. Plug a Number Dial into secs to change the time.',
    build(b) {
      const bat = b.add('battery', 40, 152), press = b.add('button', 170, 144), tim = b.add('timer', 320, 150), bulb = b.add('bulb', 510, 150);
      b.wire(bat, 'out', press, 'in');
      b.wire(press, 'out', tim, 'start');
      b.wire(tim, 'out', bulb, 'in');
    },
  },
  traffic: {
    icon: '🚦', name: 'Traffic lights', blurb: 'Red, amber, green, all by themselves.',
    tip: 'The ticker ticks every 2 seconds and the sequencer moves to the next light on each tick. Change the dial to speed it up or slow it down.',
    build(b) {
      const dial = b.add('dial', 30, 144), tick = b.add('ticker', 200, 140), seq = b.add('seq3', 380, 146);
      dial.state.value = 2;
      b.wire(dial, 'out', tick, 'secs');
      b.wire(tick, 'out', seq, 'step');
      [[1, 50], [0, 160], [2, 270]].forEach(([color, y], k) => {
        const bulb = b.add('bulb', 590, y);
        bulb.state.color = color;
        b.wire(seq, 's' + (k + 1), bulb, 'in');
      });
    },
  },
  dice: {
    icon: '🎲', name: 'Dice roller', blurb: 'Press to roll, see the dots.',
    tip: 'Press the red button to roll the dice. The random chip picks 1 to 6 unless you plug numbers into its from and to plugs.',
    build(b) {
      const bat = b.add('battery', 40, 140), press = b.add('button', 170, 132), dice = b.add('random', 320, 146), face = b.add('dicescreen', 510, 151);
      b.wire(bat, 'out', press, 'in');
      b.wire(press, 'out', dice, 'roll');
      b.wire(dice, 'out', face, 'in');
    },
  },
  alarm: {
    icon: '🚨', name: 'Burglar alarm', blurb: 'Open the door and the alarm goes off.',
    tip: 'Tap the door to open it: the alarm turns on, and stays on even if you close the door again! Press the red button to switch it off.',
    build(b) {
      const door = b.add('doorsensor', 40, 112), tog = b.add('toggle', 260, 100);
      const bat = b.add('battery', 20, 240), press = b.add('button', 130, 232);
      const bell = b.add('buzzer', 450, 116), bulb = b.add('bulb', 450, 210);
      bulb.state.color = 1;
      b.wire(door, 'out', tog, 'set');
      b.wire(bat, 'out', press, 'in');
      b.wire(press, 'out', tog, 'clr');
      b.wire(tog, 'out', bell, 'in');
      b.wire(tog, 'out', bulb, 'in');
    },
  },
  safe: {
    icon: '💰', name: 'Secret safe', blurb: 'Type the secret code to open the treasure chest.',
    tip: 'Type 1 2 3 on the keypad to open the chest. Press C to lock it. Plug a Number Dial into code to choose your own secret code!',
    build(b) {
      const k = b.add('keypad', 40, 60), lock = b.add('codelock', 300, 133), chest = b.add('chest', 510, 138);
      b.wire(k, 'keys', lock, 'keys');
      b.wire(lock, 'out', chest, 'in');
    },
  },
  reaction: {
    icon: '⚡', name: 'Reaction timer', blurb: 'Wait for GO, then hit stop as fast as you can!',
    tip: 'Press START and wait. After a random 1 to 6 seconds the green light says GO and the stopwatch starts. Hit STOP as fast as you can! The Random Wait box hides how the wait is made: open it (+) to see inside.',
    build(b) {
      const bat = b.add('battery', 20, 210);
      const startBtn = b.add('button', 150, 120), stopBtn = b.add('button', 150, 330);
      const wait = b.add('box', 340, 72);
      fillBox(wait, RANDOM_WAIT);
      const tog = b.add('toggle', 620, 40), go = b.add('bulb', 790, 46);
      const sw = b.add('stopwatch', 620, 230), lcd = b.add('lcd', 800, 250);
      go.state.color = 2;
      startBtn.name = 'START';
      stopBtn.name = 'STOP';
      go.name = 'GO!';
      b.wire(bat, 'out', startBtn, 'in');
      b.wire(bat, 'out', stopBtn, 'in');
      updateBoxes();   // work out the box's plugs before wiring to them
      // START: begin a random wait, and clear the GO light and the stopwatch.
      b.wire(startBtn, 'out', wait, 'L0');
      b.wire(startBtn, 'out', tog, 'clr');
      b.wire(startBtn, 'out', sw, 'reset');
      // When the wait is over: GO light on, stopwatch starts.
      b.wire(wait, 'R0', tog, 'set');
      b.wire(wait, 'R0', sw, 'start');
      b.wire(tog, 'out', go, 'in');
      // STOP freezes the stopwatch.
      b.wire(stopBtn, 'out', sw, 'stop');
      b.wire(sw, 'out', lcd, 'in');
      wait.state.closed = true;
    },
  },
  andLight: {
    icon: '🔀', name: 'Two-switch light', blurb: 'The light needs BOTH switches on.',
    tip: 'Tap both switches. The AND gate only lights the bulb when BOTH are ON. Try swapping it for an OR or XOR gate!',
    build(b) {
      const bat = b.add('battery', 40, 170), s1 = b.add('switch', 190, 90), s2 = b.add('switch', 190, 250);
      const g = b.add('and', 360, 170), bulb = b.add('bulb', 530, 160);
      b.wire(bat, 'out', s1, 'in'); b.wire(bat, 'out', s2, 'in');
      b.wire(s1, 'out', g, 'a'); b.wire(s2, 'out', g, 'b');
      b.wire(g, 'out', bulb, 'in');
    },
  },
  stairs: {
    icon: '🪜', name: 'Stair light', blurb: 'Two switches, one light: either switch flips it.',
    tip: 'Tap either switch: the light changes every time. That\'s an XOR gate (ON when the switches are DIFFERENT), and it\'s how the lights on real staircases are wired!',
    build(b) {
      const up = b.add('onoff', 60, 60), down = b.add('onoff', 60, 220), x = b.add('xor', 260, 140), bulb = b.add('bulb', 430, 130);
      up.name = 'Upstairs'; down.name = 'Downstairs'; bulb.name = 'Stair light';
      b.wire(up, 'out', x, 'a'); b.wire(down, 'out', x, 'b');
      b.wire(x, 'out', bulb, 'in');
    },
  },
  voting: {
    icon: '🗳️', name: 'Voting machine', blurb: 'The light comes on when at least two of three vote yes.',
    tip: 'Each voter taps their switch for YES. Each AND gate checks one pair of voters, and the OR gates light the bulb if ANY pair both said yes, so two votes out of three wins.',
    build(b) {
      const A = b.add('onoff', 40, 50), B = b.add('onoff', 40, 190), C = b.add('onoff', 40, 330);
      A.name = 'Voter A'; B.name = 'Voter B'; C.name = 'Voter C';
      const ab = b.add('and', 220, 60), bc = b.add('and', 220, 200), ac = b.add('and', 220, 340);
      const or1 = b.add('or', 390, 120), or2 = b.add('or', 550, 220), bulb = b.add('bulb', 710, 210);
      bulb.name = 'Yes wins!'; bulb.state.color = 2;
      b.wire(A, 'out', ab, 'a'); b.wire(B, 'out', ab, 'b');
      b.wire(B, 'out', bc, 'a'); b.wire(C, 'out', bc, 'b');
      b.wire(A, 'out', ac, 'a'); b.wire(C, 'out', ac, 'b');
      b.wire(ab, 'out', or1, 'a'); b.wire(bc, 'out', or1, 'b');
      b.wire(or1, 'out', or2, 'a'); b.wire(ac, 'out', or2, 'b');
      b.wire(or2, 'out', bulb, 'in');
    },
  },
  votingPcb: {
    icon: '🟩', name: 'Voting machine (circuit board)', blurb: 'The voting machine built on a circuit board, with tidy copper traces.',
    tip: 'The same voting machine, built on a Circuit Board: its wires are drawn as neat copper traces that go round the parts. Press "traces: showing" to hide them, then point at a part to see just its connections.',
    build(b) {
      const pcb = b.add('pcb', 20, 20);
      pcb.state.w = 880; pcb.state.h = 460; pcb.name = 'Voting board';
      const at = (type, x, y) => b.add(type, 20 + x, 20 + y);
      const A = at('onoff', 40, 60), B = at('onoff', 40, 200), C = at('onoff', 40, 340);
      A.name = 'Voter A'; B.name = 'Voter B'; C.name = 'Voter C';
      const ab = at('and', 240, 60), bc = at('and', 240, 200), ac = at('and', 240, 340);
      const or1 = at('or', 440, 120), or2 = at('or', 600, 220), bulb = at('bulb', 760, 200);
      bulb.name = 'Yes wins!'; bulb.state.color = 2;
      for (const c of [A, B, C, ab, bc, ac, or1, or2, bulb]) settleIntoBox(c);
      b.wire(A, 'out', ab, 'a'); b.wire(B, 'out', ab, 'b');
      b.wire(B, 'out', bc, 'a'); b.wire(C, 'out', bc, 'b');
      b.wire(A, 'out', ac, 'a'); b.wire(C, 'out', ac, 'b');
      b.wire(ab, 'out', or1, 'a'); b.wire(bc, 'out', or1, 'b');
      b.wire(or1, 'out', or2, 'a'); b.wire(ac, 'out', or2, 'b');
      b.wire(or2, 'out', bulb, 'in');
    },
  },
  switchCode: {
    icon: '🔑', name: 'Secret switch code', blurb: 'Only one pattern of switches unlocks it.',
    tip: 'Find the secret pattern of switches that lights the bulb! (Hint: look at which switches go through a NOT gate.) Then move the NOT gates around to make your own code.',
    build(b) {
      const s = [40, 150, 260, 370].map((y, k) => { const sw = b.add('onoff', 40, y); sw.name = 'Switch ' + (k + 1); return sw; });
      const n2 = b.add('not', 180, 146), n4 = b.add('not', 180, 366);
      const g1 = b.add('and', 340, 110), g2 = b.add('and', 340, 320), g3 = b.add('and', 500, 220), bulb = b.add('bulb', 660, 210);
      bulb.name = 'Unlocked!'; bulb.state.color = 2;
      b.wire(s[1], 'out', n2, 'a'); b.wire(s[3], 'out', n4, 'a');
      b.wire(s[0], 'out', g1, 'a'); b.wire(n2, 'out', g1, 'b');
      b.wire(s[2], 'out', g2, 'a'); b.wire(n4, 'out', g2, 'b');
      b.wire(g1, 'out', g3, 'a'); b.wire(g2, 'out', g3, 'b');
      b.wire(g3, 'out', bulb, 'in');
    },
  },
  adder4: {
    icon: '🧠', name: '4-bit adder', blurb: 'Add numbers using nothing but logic gates.',
    tip: 'Turn the dials (0 to 15). Each number is split into bits, four Full Adder boxes add them one bit at a time, passing the carry down, and the bits are joined back into the answer. Open a Full Adder (+) to see its five gates, and press ⭐ to save it as your own chip.',
    build(b) {
      const dA = b.add('dial', 20, 80), dB = b.add('dial', 20, 500);
      dA.name = 'A (0 to 15)'; dB.name = 'B (0 to 15)'; dA.state.value = 5; dB.state.value = 3;
      const nA = b.add('num2bits', 180, 56), nB = b.add('num2bits', 180, 476);
      b.wire(dA, 'out', nA, 'in'); b.wire(dB, 'out', nB, 'in');
      const sumBits = b.add('bits2num', 720, 270), answer = b.add('lcd', 880, 295), carry = b.add('bulb', 720, 568);
      answer.name = 'Answer'; carry.name = '+16'; carry.state.color = 1;
      const bits = [1, 2, 4, 8], adders = bits.map((v, i) => {
        const fa = b.add('box', 440, 30 + i * 170);
        fillBox(fa, FULL_ADDER);
        fa.name = `Full Adder (${v}s)`;
        return fa;
      });
      updateBoxes();   // work out the boxes' plugs before wiring to them
      adders.forEach((fa, i) => {
        b.wire(nA, 'b' + bits[i], fa, 'L0');
        b.wire(nB, 'b' + bits[i], fa, 'L1');
        b.wire(fa, 'R0', sumBits, 'b' + bits[i]);
        if (i > 0) b.wire(adders[i - 1], 'R1', fa, 'L2');   // the carry ripples down
      });
      b.wire(adders[3], 'R1', carry, 'in');
      b.wire(sumBits, 'out', answer, 'in');
      for (const fa of adders) fa.state.closed = true;
    },
  },
  counter: {
    icon: '🔢', name: 'Binary counter', blurb: 'Count in computer numbers with lights.',
    tip: 'The blinker ticks, the counter counts, and the bulbs show the number in binary (1, 2, 4, 8). Tap the blinker to change speed.',
    build(b) {
      const clk = b.add('clock', 40, 160), cnt = b.add('counter', 190, 150), lcd = b.add('lcd', 380, 30), n2b = b.add('num2bits', 380, 150);
      b.wire(clk, 'out', cnt, 'clk');
      b.wire(cnt, 'out', lcd, 'in');
      b.wire(cnt, 'out', n2b, 'in');
      [1, 2, 4, 8].forEach((v, i) => {
        const bulb = b.add('bulb', 580, 120 + i * 110);
        bulb.state.color = i + 1;
        b.wire(n2b, 'b' + v, bulb, 'in');
      });
    },
  },
  adder: {
    icon: '➕', name: 'Adding machine', blurb: 'Two dials, one answer.',
    tip: 'Use the ▲ ▼ arrows on the dials. The adder chip adds the two numbers together.',
    build(b) {
      const d1 = b.add('dial', 40, 60), d2 = b.add('dial', 40, 200), add = b.add('adder', 240, 130), lcd = b.add('lcd', 420, 131);
      d1.state.value = 3; d2.state.value = 4;
      b.wire(d1, 'out', add, 'a'); b.wire(d2, 'out', add, 'b');
      b.wire(add, 'out', lcd, 'in');
    },
  },
  computer: {
    icon: '🖥️', name: '4-bit computer', blurb: 'A real (tiny) computer that runs your own programs.',
    tip: 'Flip RUN to start. Each tick, the Program Counter points at a line of the Program Card, the Control Unit decides what that instruction means, and the register, ALU and screen do it. Tap the card to write your own program. Tap the clock to change speed, and press RESET to start again.',
    build(b) {
      buildComputer(b);
    },
  },
  lightshow: {
    icon: '🌈', name: 'Computer light show', blurb: 'Program a computer to make light patterns.',
    tip: 'Flip RUN to start the light show. Every number the computer OUTputs is split into bits, one for each light. Tap the card to load other light shows, or design your own pattern.',
    build(b) {
      const { clock, regOut } = buildComputer(b, 'bounce');
      clock.state.speed = 2;
      const bits = b.add('num2bits', 1350, 640);
      b.wire(regOut, 'out', bits, 'in');
      [1, 2, 4, 8].forEach((v, k) => {
        const bulb = b.add('bulb', 1570, 620 + k * 115);   // a column, so each wire runs straight to its bulb
        bulb.state.color = [1, 0, 2, 3][k];
        bulb.name = 'Light ' + v;
        b.wire(bits, 'b' + v, bulb, 'in');
      });
    },
  },
  robotDrive: {
    icon: '🤖', name: 'Drive a robot', blurb: 'Steer a robot round the Arena with four switches.',
    tip: 'Flip the switches to drive the robot in the Arena on the right. Both forward switches: straight ahead. One forward and one back: spin on the spot. Can you reach the chequered flag?',
    build(b) {
      const names = ['Left forward', 'Left back', 'Right forward', 'Right back'], plugs = ['lf', 'lb', 'rf', 'rb'];
      const bot = b.add('bot', 330, 110);
      bot.name = 'Robbie';
      names.forEach((n, k) => {
        const sw = b.add('onoff', 60, 40 + k * 80);
        sw.name = n;
        b.wire(sw, 'out', bot, plugs[k]);
      });
      circuit.arena = { track: 'room' };
    },
  },
  lineFollower: {
    icon: '〰️', name: 'Line follower (kit robot)', blurb: 'Build a robot that follows a dark line all by itself.',
    tip: 'Flip GO. Two line sensors are mounted under the robot. When one sees the line, its NOT gate tells the motor driver to stop that side\'s motor, so the robot turns back onto the line.',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Liner', sensors: [['kitLine', 'underL'], ['kitLine', 'underR']] });
      const go = b.add('onoff', 30, 300), notL = b.add('not', 30, 420), notR = b.add('not', 30, 520);
      const andL = b.add('and', 170, 470), andR = b.add('and', 170, 600);
      go.name = 'GO'; notL.name = 'NOT left'; notR.name = 'NOT right'; andL.name = 'left motor'; andR.name = 'right motor';
      b.wire(r.sensors.underL, 'out', notL, 'a'); b.wire(r.sensors.underR, 'out', notR, 'a');
      b.wire(notL, 'out', andL, 'a'); b.wire(go, 'out', andL, 'b');
      b.wire(notR, 'out', andR, 'a'); b.wire(go, 'out', andR, 'b');
      b.wire(andL, 'out', r.driver, 'fwdA'); b.wire(andR, 'out', r.driver, 'fwdB');
      circuit.arena = { track: 'lineloop' };
    },
  },
  explorer: {
    icon: '🧭', name: 'Bump-and-turn explorer (kit robot)', blurb: 'Build a robot that turns away whenever it bumps into a wall.',
    tip: 'Flip GO. Two bump switches are mounted on the front corners. When either is pressed, the timer runs for a second: the left motor goes backwards, so the robot spins away from the wall.',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Explorer', sensors: [['kitBump', 'frontL'], ['kitBump', 'frontR']] });
      const go = b.add('onoff', 30, 100), either = b.add('or', 30, 230), timer = b.add('timer', 30, 340), dial = b.add('dial', 30, 470);
      const notT = b.add('not', 170, 560), drive = b.add('and', 170, 640);
      go.name = 'GO'; either.name = 'either bumper'; timer.name = 'turn timer'; dial.name = 'turn time'; drive.name = 'left forward';
      dial.state.value = 1;
      b.wire(r.sensors.frontL, 'out', either, 'a'); b.wire(r.sensors.frontR, 'out', either, 'b');
      b.wire(either, 'out', timer, 'start'); b.wire(dial, 'out', timer, 'secs');
      b.wire(timer, 'out', notT, 'a');
      b.wire(go, 'out', drive, 'a'); b.wire(notT, 'out', drive, 'b');
      b.wire(drive, 'out', r.driver, 'fwdA'); b.wire(timer, 'out', r.driver, 'backA');
      b.wire(go, 'out', r.driver, 'fwdB');
      circuit.arena = { track: 'room' };
    },
  },
  mazeSolver: {
    icon: '🌀', name: 'Maze solver (kit robot)', blurb: 'Build a robot that finds its way through a maze by keeping a wall on its right.',
    tip: 'Flip GO. One distance sensor looks ahead and one looks right. A wall ahead: spin left. No wall close on the right: turn right. Otherwise drive straight. That rule gets it through the maze!',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Mazey', sensors: [['kitDist', 'front'], ['kitDist', 'sideR']] });
      const go = b.add('onoff', 30, 40), dial = b.add('dial', 30, 140);
      dial.name = 'too close'; dial.state.value = 1; go.name = 'GO';
      const ahead = b.add('compare', 960, 120), right = b.add('compare', 960, 340);
      ahead.name = 'wall ahead?'; right.name = 'wall on right?';
      const notAhead = b.add('not', 30, 300), aheadOrWall = b.add('or', 30, 400);
      notAhead.name = 'NOT ahead'; aheadOrWall.name = 'ahead OR wall R';
      const goL = b.add('and', 170, 500), goB = b.add('and', 170, 590), goR = b.add('and', 170, 680);
      goL.name = 'left forward'; goB.name = 'left back'; goR.name = 'right forward';
      b.wire(r.sensors.front, 'out', ahead, 'a'); b.wire(dial, 'out', ahead, 'b');
      b.wire(r.sensors.sideR, 'out', right, 'a'); b.wire(dial, 'out', right, 'b');
      b.wire(ahead, 'lt', notAhead, 'a');
      b.wire(ahead, 'lt', aheadOrWall, 'a'); b.wire(right, 'lt', aheadOrWall, 'b');
      b.wire(go, 'out', goL, 'a'); b.wire(notAhead, 'out', goL, 'b');
      b.wire(go, 'out', goB, 'a'); b.wire(ahead, 'lt', goB, 'b');
      b.wire(go, 'out', goR, 'a'); b.wire(aheadOrWall, 'out', goR, 'b');
      b.wire(goL, 'out', r.driver, 'fwdA'); b.wire(goB, 'out', r.driver, 'backA'); b.wire(goR, 'out', r.driver, 'fwdB');
      circuit.arena = { track: 'maze' };
    },
  },
  moth: {
    icon: '🦋', name: 'Moth robot (kit robot)', blurb: 'Build a robot that hunts for the lamp and drives towards it.',
    tip: 'Flip GO. A light sensor is mounted on the front. The left motor always runs; the right motor only runs while the sensor sees the lamp. So it circles round looking, then heads straight for the light.',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Moth', sensors: [['kitLight', 'front']] });
      const go = b.add('onoff', 30, 400), see = b.add('and', 960, 100);
      go.name = 'GO'; see.name = 'sees the lamp';
      b.wire(go, 'out', r.driver, 'fwdA');
      b.wire(go, 'out', see, 'a'); b.wire(r.sensors.front, 'out', see, 'b');
      b.wire(see, 'out', r.driver, 'fwdB');
      circuit.arena = { track: 'lamp' };
    },
  },
  kitDrive: {
    icon: '🔧', name: 'Your first kit robot', blurb: 'See how a robot\'s battery, motor driver, motors and wheels fit together.',
    tip: 'Flip the switches to drive. The switches tell the motor driver what to do; it sends the battery\'s power (red wires) to the motors, and the motors turn the wheels through their axles (grey).',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Kit' });
      [['A forward', 'fwdA'], ['A back', 'backA'], ['B forward', 'fwdB'], ['B back', 'backB']].forEach(([n, plug], k) => {
        const sw = b.add('onoff', 40, 380 + k * 80);
        sw.name = n;
        b.wire(sw, 'out', r.driver, plug);
      });
      circuit.arena = { track: 'room' };
    },
  },
  keyDrive: {
    icon: '⌨️', name: 'Keyboard driving (kit robot)', blurb: 'Drive a kit robot with keys on your keyboard.',
    tip: 'Hold F and J together to drive forwards. F alone turns right, J alone turns left. D and K go backwards. Tap a keycap on the board to change which key it uses.',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Keybot' });
      [['F', 'KeyF', 'fwdA', 'left forward'], ['D', 'KeyD', 'backA', 'left back'], ['J', 'KeyJ', 'fwdB', 'right forward'], ['K', 'KeyK', 'backB', 'right back']].forEach(([label, code, plug, name], k) => {
        const key = b.add('key', 40, 340 + k * 90);
        key.state.code = code; key.state.label = label; key.name = name;
        b.wire(key, 'out', r.driver, plug);
      });
      circuit.arena = { track: 'room' };
    },
  },
  kitCar: {
    icon: '🚗', name: 'Kit car', blurb: 'A car built from parts: driven back wheels and steered front wheels.',
    tip: 'Hold ↑ to drive and ← → to steer (↓ reverses). One motor turns both back wheels; a steering servo turns the front wheels. The dial sets the speed. Can you get round the racetrack?',
    build(b) {
      const car = buildKitCar(b, { x: 300, y: 40, name: 'Racer' });
      [['↑', 'ArrowUp', car.driver, 'fwdA', 'drive'], ['↓', 'ArrowDown', car.driver, 'backA', 'reverse'],
        ['←', 'ArrowLeft', car.servo, 'left', 'steer left'], ['→', 'ArrowRight', car.servo, 'right', 'steer right']].forEach(([label, code, to, plug, name], k) => {
        const key = b.add('key', 40, 300 + k * 90);
        key.state.code = code; key.state.label = label; key.name = name;
        b.wire(key, 'out', to, plug);
      });
      const speed = b.add('dial', 40, 680);
      speed.name = 'speed'; speed.state.value = 6;
      b.wire(speed, 'out', car.driver, 'speedA');
      circuit.arena = { track: 'racetrack' };
    },
  },
  kitBackwards: {
    icon: '🔀', name: 'Puzzle: wired backwards!', blurb: 'This robot should drive straight, but it spins. Can you fix it?',
    tip: 'Flip GO: both motors are told to go forwards, but the robot spins round! Somebody made a wiring mistake. Find it and fix it so the robot drives straight. (Hint: look closely at the red power wires.)',
    build(b) {
      const r = buildKitRobot(b, { x: 300, y: 40, name: 'Oops', swapRight: true });
      const go = b.add('onoff', 40, 480);
      go.name = 'GO';
      b.wire(go, 'out', r.driver, 'fwdA'); b.wire(go, 'out', r.driver, 'fwdB');
      circuit.arena = { track: 'open' };
    },
  },
  carDrive: {
    icon: '🚗', name: 'Drive a car', blurb: 'Steer a car round the racetrack.',
    tip: 'Flip GO to drive, and use the steering switches to turn. A car can\'t spin on the spot like the two-wheel robot: it has to drive round corners. Get round the racetrack to the flag!',
    build(b) {
      const car = b.add('car', 330, 100);
      car.name = 'Zoom';
      [['GO', 'go'], ['Reverse', 'rev'], ['Steer left', 'left'], ['Steer right', 'right']].forEach(([n, plug], k) => {
        const sw = b.add('onoff', 60, 40 + k * 80);
        sw.name = n;
        b.wire(sw, 'out', car, plug);
      });
      circuit.arena = { track: 'racetrack' };
    },
  },
  calculator: {
    icon: '🧮', name: 'Calculator', blurb: 'A real calculator, with a memory.',
    tip: 'Type 5 + 5 =. Turn the selector to 1 and press the red button to SAVE. Then type 6 +, turn the selector to 2 and press to LOAD, then =. Selector 3 CLEARS.',
    build(b) {
      const k = b.add('keypad', 40, 60), calc = b.add('calculator', 400, 90), lcd = b.add('lcd', 620, 110);
      const x = b.add('crossover', 440, 270), mem = b.add('memory', 400, 400);
      const bat = b.add('battery', 20, 460), press = b.add('button', 130, 450), pick = b.add('selector', 240, 440);
      b.wire(k, 'keys', calc, 'keys');
      b.wire(calc, 'out', lcd, 'in');
      // The answer goes down through the crossover into memory; memory comes back up into recall.
      b.wire(calc, 'out', x, 'tr');
      b.wire(x, 'bl', mem, 'in');
      b.wire(mem, 'out', x, 'br');
      b.wire(x, 'tl', calc, 'recall');
      b.wire(bat, 'out', press, 'in');
      b.wire(press, 'out', pick, 'in');
      b.wire(pick, 'o1', mem, 'save');
      b.wire(pick, 'o2', mem, 'load');
      b.wire(pick, 'o3', mem, 'clear');
    },
  },
};

/* ---------- help notes ---------- */

// Sticky notes added below each example: [icon, title, ...lines].
const HELP = {
  doorbell: [
    ['❓', 'How it works', 'The battery pushes power along the wire.', 'The push button only lets it through', 'while you hold it down. When power', 'reaches the buzzer, it beeps!'],
    ['💡', 'Try this', 'Add a light bulb too: one wire can', 'go to lots of places at once.'],
  ],
  nightLight: [
    ['❓', 'How it works', 'The light sensor is ON when it\'s light.', 'The NOT gate flips it: ON becomes OFF.', 'So the bulb is ON only when it\'s dark.'],
    ['💡', 'Try this', 'Take the NOT gate out and wire the', 'sensor straight to the bulb.', 'What happens now?'],
  ],
  lamp: [
    ['❓', 'How it works', 'A push button is only ON while you press it.', 'The toggle chip remembers ON or OFF, and', 'each press on its flip plug swaps it over.'],
    ['💡', 'Try this', 'Wire a second button to the toggle\'s', 'off plug to make an OFF button.'],
  ],
  hallway: [
    ['❓', 'How it works', 'The timer chip turns its output ON when', 'start is ON, and keeps it on for 5 more', 'seconds after you let go.'],
    ['💡', 'Try this', 'Plug a Number Dial into secs to choose', 'how long the light stays on.'],
  ],
  traffic: [
    ['❓', 'How it works', 'The ticker sends a tick every few seconds.', 'Each tick moves the sequencer on one step,', 'so a different light comes on each time.'],
    ['💡', 'Try this', 'Turn the dial to speed it up or slow it down.', 'A 4-Step Sequencer makes a longer pattern.'],
  ],
  dice: [
    ['❓', 'How it works', 'Pressing the button turns the random chip\'s', 'go plug ON, so it picks a number from 1 to 6.', 'The dice screen shows it as dots.'],
    ['💡', 'Try this', 'Plug Number Dials into from and to', 'to roll different numbers.'],
  ],
  alarm: [
    ['❓', 'How it works', 'Opening the door turns the toggle chip ON.', 'It stays ON even when the door closes,', 'until the red button turns it OFF.'],
    ['ℹ️', 'Why a toggle chip?', 'The door sensor is only ON while the door', 'is open. The toggle remembers that it was', 'opened, so a burglar can\'t just close it again.'],
  ],
  safe: [
    ['❓', 'How it works', 'The keypad sends each key down the green', 'wire. The code lock chip watches for the', 'secret code and turns its open plug ON.'],
    ['💡', 'Try this', 'Plug a Number Dial into code to choose', 'your own secret code.'],
  ],
  reaction: [
    ['❓', 'How to play', 'Press START and wait for the green GO light,', 'then press STOP as fast as you can.', 'The screen shows your time in seconds.'],
    ['👉', 'The Random Wait box', 'Inside, a random chip picks 1 to 6 seconds', 'and a delay chip waits that long.', 'Tap + on the box to look inside.'],
    ['ℹ️', 'The stopwatch', 'GO starts it counting and STOP freezes it.', 'START sets it back to 0 for the next go.'],
  ],
  andLight: [
    ['❓', 'How it works', 'The AND gate is ON only when', 'BOTH of its inputs are ON.'],
    ['💡', 'Try this', 'Swap the AND gate for an OR or XOR gate.', 'Which switches light the bulb now?'],
  ],
  stairs: [
    ['❓', 'How it works', 'An XOR gate is ON when its two inputs are', 'DIFFERENT. Flip either switch and they change', 'from the same to different, or back again.'],
    ['ℹ️', 'Real staircases', 'Houses wire stair lights like this, so you', 'can switch them from upstairs or downstairs.'],
  ],
  voting: [
    ['❓', 'How it works', 'Each AND gate checks one pair of voters.', 'The OR gates light the bulb if ANY pair', 'both voted yes, so two out of three wins.'],
    ['💡', 'Try this', 'Can you make it need all three votes?', '(Hint: you only need AND gates.)'],
  ],
  votingPcb: [
    ['❓', 'Circuit boards', 'Parts on a Circuit Board snap to its grid.', 'Wires between them become copper traces with', 'square corners that go round the parts.'],
    ['💡', 'Try this', 'Drag a gate to a new spot on the board:', 'the traces find a new way round.', 'Compare it with the ordinary Voting machine example.'],
    ['ℹ️', 'Hiding the traces', 'Press "traces: showing" in the board\'s title bar.', 'Then point at a part to see what it\'s wired to.'],
  ],
  switchCode: [
    ['❓', 'How it works', 'A switch that goes through a NOT gate must be', 'OFF to help. The AND gates need every switch', 'to be right before the bulb lights.'],
    ['💡', 'Try this', 'Move the NOT gates to other switches', 'to make your own secret code.'],
  ],
  counter: [
    ['❓', 'How it works', 'Each blink adds one to the counter.', 'Number → Bits splits the count into bits', 'worth 1, 2, 4 and 8, one for each bulb.'],
    ['ℹ️', 'Counting in binary', 'Add up the numbers of the bulbs that are lit:', '1 and 4 lit means 1 + 4 = 5.', 'That\'s how computers count.'],
  ],
  adder: [
    ['❓', 'How it works', 'The adder chip adds the numbers on its', 'two plugs and sends out the answer.'],
    ['💡', 'Want to see inside?', 'The 4-bit adder example builds an adder', 'out of nothing but logic gates.'],
  ],
  adder4: [
    ['❓', 'How it works', 'Each number is split into 4 bits.', 'Each Full Adder adds one pair of bits and', 'passes any carry down to the next one.'],
    ['ℹ️', 'Like column sums', 'When you add on paper, a column that gets', 'too big carries 1 to the next column.', 'Full Adders do the same thing with bits.'],
    ['👉', 'Inside a Full Adder', 'sum = a XOR b XOR carry in', 'carry out = (a AND b) OR', '        ((a XOR b) AND carry in)', 'Tap + on a Full Adder to see its 5 gates.'],
    ['ℹ️', 'The +16 light', 'Answers bigger than 15 don\'t fit in 4 bits.', 'The last carry lights +16 instead.'],
  ],
  computer: [
    ['❓', 'How a computer works', 'Every tick it does the same 3 things:', '1. FETCH: get the next instruction', '2. DECODE: work out what it means', '3. EXECUTE: do it', 'Then it starts again with the next line.'],
    ['ℹ️', 'What the instructions mean', '0 HALT: stop', '1 LOAD n: put n in Register A', '2 ADD n: add n to Register A', '3 SUB n: take n away from Register A',
      '4 OUT: show Register A on the screen', '5 JUMP n: go to line n', '6 JUMP IF 0 n: go to line n if Register A is 0', '7 NOTHING: do nothing',
      'Numbers go from 0 to 15, and 15 + 1 wraps round to 0.'],
    ['👉', 'Clock and RUN', 'The clock ticks only while RUN is on.', 'Tap the clock to change its speed.', 'RESET goes back to line 0.'],
    ['👉', 'Program Counter (fetch)', 'Keeps track of which line to run.', 'At the end of each tick it moves on a line,', 'or jumps to a different one.'],
    ['👉', 'Program Card', 'The program: 16 lines of instructions.', 'Tap it to write your own program,', 'or load a ready-made one.'],
    ['👉', 'Control Unit (decode)', 'The boss. It works out what each instruction', 'means and turns on the right wires: store,', 'subtract, step, jump. Tap + to see its gates.'],
    ['👉', 'Register A, ALU and Picker (execute)', 'Register A holds the number being worked on.', 'The ALU adds or subtracts. The picker chooses', 'the ALU\'s answer, or the card\'s number for LOAD.'],
    ['💡', 'Try this', 'Write a program that counts up in 2s.', '(Hint: LOAD, OUT, ADD and JUMP.)'],
  ],
  lightshow: [
    ['❓', 'How it works', 'This is the 4-bit computer with lights added.', 'Every number it OUTputs goes to the screen', 'and is split into bits: one light for each.'],
    ['ℹ️', 'Numbers as lights', 'Light 1 = 1, Light 2 = 2, Light 4 = 4, Light 8 = 8.', 'OUT 5 lights 1 and 4, because 1 + 4 = 5.', 'OUT 15 lights them all, OUT 0 turns them all off.'],
    ['👉', 'The bouncing light', 'LOAD 1, OUT, LOAD 2, OUT, LOAD 4, OUT ...', 'Each LOAD picks which light, each OUT shows it.', 'JUMP 0 at the end starts it all again.'],
    ['💡', 'Try this', 'Tap the card and load another light show,', 'or design your own pattern. Can you make', 'two lights meet in the middle? (9, then 6)'],
  ],
  robotDrive: [
    ['❓', 'How it works', 'The robot has two wheels. Each wheel has', 'a forward plug and a back plug.', 'Turn a plug ON and that wheel turns.'],
    ['ℹ️', 'Steering with two wheels', 'Both wheels forward: drive straight.', 'Only the left wheel: turn right.', 'Left forward + right back: spin on the spot.'],
    ['💡', 'Try this', 'Drive to the chequered flag without', 'touching a wall. Touching one makes', 'the robot\'s outline flash red.'],
  ],
  lineFollower: [
    ['❓', 'How it works', 'Two line sensors are mounted under the robot, one each', 'side of the line. On a straight line neither sees', 'it, so both motors run and the robot goes straight.'],
    ['👉', 'Staying on the line', 'When the line bends left, the left sensor sees it.', 'Its NOT gate turns the left motor OFF, so the', 'robot turns left, back onto the line.'],
    ['ℹ️', 'Inside the robot', 'Battery pack → motor driver (red power wires)', '→ motors → wheels (grey axles). The gates only', 'tell the motor driver what to do.'],
    ['💡', 'Try this', 'Swap which motor each NOT gate controls.', 'Or move a line sensor to another spot!'],
  ],
  explorer: [
    ['❓', 'How it works', 'Two bump switches are mounted on the front corners.', 'When either one is pressed, the OR gate starts the', 'turn timer.'],
    ['👉', 'Turning away', 'While the timer runs, the left motor goes backwards', 'and the right motor forwards, so the robot spins', 'away from the wall.'],
    ['💡', 'Try this', 'Move a bump switch to the back. What changes?', 'Can you make it spin right instead of left?'],
  ],
  mazeSolver: [
    ['❓', 'How it works', 'The robot keeps a wall on its right, like', 'running your right hand along the wall.', 'In a maze like this, that always finds the way out.'],
    ['👉', 'The sensors', 'One distance sensor is mounted on the front,', 'one on the right side. Each Compare chip turns', 'ON when its wall is closer than the dial says.'],
    ['👉', 'The rule', 'Wall ahead: spin left (that always comes first).', 'No wall on the right: turn right.', 'Otherwise: drive straight.'],
    ['💡', 'Try this', 'Change the dial. Can you build a left-hand', 'wall follower? (Move the side sensor!)'],
  ],
  moth: [
    ['❓', 'How it works', 'The left motor always runs. The right motor only', 'runs when the light sensor on the front sees the', 'lamp, so it circles until it spots it, then goes.'],
    ['💡', 'Try this', 'Mount the light sensor on the side instead.', 'What does the moth do now?'],
  ],
  carDrive: [
    ['❓', 'How it works', 'GO turns the wheels, Reverse goes backwards.', 'The steering switches turn the front wheels,', 'so the car drives round in a curve.'],
    ['ℹ️', 'Cars and robots', 'A two-wheel robot can spin on the spot.', 'A car can\'t: it needs room to turn,', 'just like a real car.'],
    ['💡', 'Try this', 'Can you get round the whole racetrack', 'without touching a wall?'],
  ],
  kitDrive: [
    ['❓', 'How a robot is built', 'Battery pack: the power.', 'Motor driver: switches power to the motors,', 'when the switches (or gates) tell it to.', 'Motors: spin. Axles: turn the wheels.'],
    ['ℹ️', 'Steering', 'A forward + B forward: straight ahead.', 'A forward only: turn right.', 'A forward + B back: spin on the spot.'],
    ['💡', 'Try this', 'Pull out the red wire from the battery pack.', 'What happens? Why?'],
  ],
  keyDrive: [
    ['❓', 'How it works', 'Each Keyboard Key part is ON while you hold its', 'key down. The keys tell the motor driver which', 'motors to turn, just like switches would.'],
    ['ℹ️', 'Driving', 'F + J: forwards.   D + K: backwards.', 'F only: turn right.   J only: turn left.', 'F + K: spin on the spot.'],
    ['💡', 'Try this', 'Tap a keycap on the board, then press another key,', 'to drive with the arrow keys instead.', 'Can you reach the flag without touching a wall?'],
  ],
  kitCar: [
    ['❓', 'How a car works', 'One motor turns both BACK wheels, so they', 'always go the same speed. The FRONT wheels', 'don\'t drive: they steer.'],
    ['👉', 'The steering servo', 'A servo turns to a position instead of spinning.', 'Its link (a thin steering rod) turns both', 'front wheels at once.'],
    ['ℹ️', 'Speed', 'The dial tells the motor driver how fast:', '10 is full speed, 5 is half speed.', 'Slower is easier round corners!'],
    ['💡', 'Try this', 'Can a car spin on the spot like a robot?', 'Try the Maze track: why is it harder?'],
  ],
  kitBackwards: [
    ['❓', 'The puzzle', 'GO tells both motors to go forwards,', 'but the robot spins on the spot.', 'Something is wired wrong!'],
    ['💡', 'Hint', 'A motor spins forwards when power goes into +.', 'Follow the red wires from B + and B −.', 'Which motor do they go to, and which plugs?'],
  ],
  calculator: [
    ['❓', 'How it works', 'Keys travel along the green wire to the', 'calculator chip. It sends its answer to the', 'screen, and to the memory chip.'],
    ['👉', 'The memory', 'Turn the selector, then press the red button:', '1 SAVES the answer, 2 LOADS it back into', 'the calculator, 3 CLEARS it.'],
    ['👉', 'The crossover', 'Lets the two wires between the calculator', 'and the memory swap sides without tangling.'],
  ],
};

// Lay help notes out in rows below everything else on the board, so they never cover a part.
function placeHelpNotes(notes) {
  if (!notes.length) return;
  updateBoxes();
  let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of circuit.comps) {
    if (hiddenBy.has(c.id)) continue;
    const s = sizeOf(c);
    minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x + s.w); maxY = Math.max(maxY, c.y + s.h + 24);
  }
  const rowLimit = minX + Math.max(900, maxX - minX);
  let x = minX, y = maxY + 50, rowH = 0;
  for (const [icon, ...lines] of notes) {
    const n = addComp('note', 0, 0);
    n.state.text = lines.join('\n');
    n.state.icon = icon;
    const s = sizeOf(n);
    if (x > minX && x + s.w > rowLimit) { x = minX; y += rowH + 24; rowH = 0; }
    n.x = x; n.y = y;
    x += s.w + 24;
    rowH = Math.max(rowH, s.h);
  }
}

function loadExample(key) {
  if (!confirmDiscard('Load this example')) return;
  showExample(key);
  startUntitled(EXAMPLES[key].name);
}

// Put an example on a fresh board (without asking first). Handbook projects can start from one,
// without its help notes.
function showExample(key, { notes = true } = {}) {
  resetRuntime();
  circuit = emptyCircuit();
  pan = { x: 0, y: 0 };
  sel = null;
  const b = {
    add: (t, x, y) => addComp(t, x, y),
    wire: (a, ap, z, zp) => connect({ c: a.id, p: ap, dir: findPort(a, ap).dir }, { c: z.id, p: zp, dir: findPort(z, zp).dir }),
  };
  EXAMPLES[key].build(b);
  if (notes) placeHelpNotes(HELP[key] || []);
  tipEl.textContent = EXAMPLES[key].tip + (notes && HELP[key] ? ' Help notes are below the circuit.' : '');
  save();
}

const projectsEl = document.getElementById('projects');

function buildProjectCards() {
  for (const holder of document.querySelectorAll('[data-projects]')) {
    for (const [key, ex] of Object.entries(EXAMPLES)) {
      const card = document.createElement('button');
      card.className = 'proj-card';
      card.innerHTML = `<span class="proj-icon">${ex.icon}</span><span class="proj-name">${ex.name}</span><span class="proj-blurb">${ex.blurb}</span>`;
      card.addEventListener('click', () => { projectsEl.hidden = true; loadExample(key); });
      holder.appendChild(card);
    }
  }
}

document.getElementById('projectsBtn').addEventListener('click', e => {
  e.stopPropagation();
  projectsEl.hidden = !projectsEl.hidden;
  if (!projectsEl.hidden) document.getElementById('myProjects').hidden = true;
});
document.addEventListener('pointerdown', e => {
  if (!projectsEl.hidden && !e.target.closest('#projects, #projectsBtn')) projectsEl.hidden = true;
});

// Clearing starts a fresh, untitled board (see newBoard in projects.js); any saved project stays saved.
document.getElementById('clear').addEventListener('click', () => newBoard('Clear the board'));

const soundBtn = document.getElementById('sound');
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  soundBtn.textContent = soundOn ? '🔊 Sound' : '🔇 Sound';
});

/* ---------- go ---------- */

tipEl.textContent = DEFAULT_TIP;
buildPalette();
buildProjectCards();
requestAnimationFrame(loop);
