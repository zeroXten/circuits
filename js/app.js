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
  if (c.type === 'box') {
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

// Is part c sitting completely inside open box `box`, below its title bar?
function fullyInside(c, box) {
  const { w, h } = sizeOf(box), s = sizeOf(c);
  return c.x >= box.x && c.y >= box.y + 30 && c.x + s.w <= box.x + w && c.y + s.h <= box.y + h;
}

// Only used once, for boxes saved before membership was remembered.
function computeMembers(box) {
  return circuit.comps.filter(c => c !== box && c.type !== 'box' && fullyInside(c, box)).map(c => c.id);
}

// A box remembers which parts are in it. A part only joins when you drop it inside an open box,
// and only leaves when you drag it out, so opening a box over other parts never swallows them.
const boxMembers = box => box.state.members || [];

// The open box a part would join if it were dropped where it is now (the topmost one).
function dropBoxFor(c) {
  if (c.type === 'box') return null;
  for (let k = circuit.comps.length - 1; k >= 0; k--) {
    const b = circuit.comps[k];
    if (b.type === 'box' && !b.state.closed && fullyInside(c, b)) return b;
  }
  return null;
}

// After a part is dropped: it belongs to the box it was dropped in, and no other.
function settleIntoBox(c) {
  if (c.type === 'box') return;
  const target = dropBoxFor(c);
  for (const b of circuit.comps) {
    if (b.type !== 'box') continue;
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
    if (box.type !== 'box') continue;
    if (!Array.isArray(box.state.members)) box.state.members = computeMembers(box);
    box.state.members = box.state.members.filter(id => compById(id));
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

const ctx = { now: 0, rt: getRt, pressKey, sendKeys, tone, laneType, boxPlugLabel };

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

function renderWires(now) {
  let s = '';
  // Where a wire end is drawn: at its plug, or, if the plug is hidden in a closed box, at the box's edge.
  const endAt = (c, pid, isSource) => {
    const box = hiddenBy.get(c.id);
    if (!box) return { pos: portPos(c, null, pid), side: portSide(c, pid) };
    const { w, h } = sizeOf(box);
    return { pos: { x: box.x + (isSource ? w : 0), y: box.y + h / 2 }, side: isSource ? 'right' : 'left' };
  };
  for (const w of circuit.wires) {
    const a = compById(w.from.c), b = compById(w.to.c);
    if (!a || !b) continue;
    const da = portDef(a, null, w.from.p), db = portDef(b, null, w.to.p);
    if (!da || !db) continue;
    // Wires that live entirely inside a closed box are hidden.
    if ((da.inner && a.state.closed) || (db.inner && b.state.closed)) continue;
    if (hiddenBy.has(a.id) && hiddenBy.has(b.id)) continue;
    const type = wireType(w), ea = endAt(a, w.from.p, true), eb = endAt(b, w.to.p, false);
    const { d, pts } = curve(ea.pos, eb.pos, ea.side, eb.side);
    const isSel = sel?.kind === 'wire' && sel.id === w.id;
    s += '<g class="wire">';
    if (isSel) s += `<path d="${d}" class="w-sel" stroke-width="${type === 'num' ? 22 : 18}"/>`;
    s += wireBody(type, d, pts, getRt(a).out[w.from.p], now, w.id);
    s += `<path d="${d}" class="w-hit" data-wire="${w.id}"/>`;
    if (isSel) {
      const m = bez(pts, 0.3);
      s += `<g data-delwire="${w.id}" class="delbtn" transform="translate(${m.x},${m.y})"><circle r="14"/><path d="M-5,-5L5,5M5,-5L-5,5"/></g>`;
    }
    s += '</g>';
  }
  return s;
}

function portShape(type, on) {
  if (type === 'any') return '<circle r="7" class="pshape"/>';
  if (type === 'sig') return `<circle r="7" class="pshape${on ? ' on' : ''}"/>`;
  if (type === 'keys') return '<rect x="-6" y="-6" width="12" height="12" transform="rotate(45)" class="pshape"/>';
  return '<rect x="-7" y="-7" width="14" height="14" rx="3" class="pshape"/>';
}

function renderPorts(now) {
  const wiring = drag?.kind === 'wire' ? drag : null;
  let s = '';
  for (const c of circuit.comps) {
    const r = getRt(c);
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
        const on = type === 'sig' && (dir === 'in' ? r.in[p.id] : dir === 'out' ? r.out[p.id] : (r.in[p.id] ?? r.out[p.id]));
        s += `<g class="${cls}" data-c="${c.id}" data-p="${p.id}" data-dir="${dir}" transform="translate(${pos.x},${pos.y})">` +
          `<circle r="14" class="phit"/>${extra}${portShape(type, on)}</g>`;
      }
    }
  }
  return s;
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
const layerFor = c => (c.type === 'box' ? boxLayer : compLayer);

// Parts that overlap an open box without belonging to it are drawn see-through,
// so it's clear they are only sitting on top of it.
function partsOverOpenBoxes() {
  const members = new Set(), open = [];
  for (const b of circuit.comps) if (b.type === 'box') { boxMembers(b).forEach(id => members.add(id)); if (!b.state.closed) open.push(b); }
  const out = new Set();
  for (const c of circuit.comps) {
    if (c.type === 'box' || members.has(c.id) || (drag?.kind === 'move' && drag.c === c)) continue;
    const s = sizeOf(c);
    for (const b of open) {
      const bs = sizeOf(b);
      if (c.x < b.x + bs.w && c.x + s.w > b.x && c.y < b.y + bs.h && c.y + s.h > b.y) { out.add(c.id); break; }
    }
  }
  return out;
}

function render(now) {
  const dropTarget = drag?.kind === 'move' && drag.moved ? dropBoxFor(drag.c) : null;
  const ghosted = partsOverOpenBoxes();
  world.setAttribute('transform', `translate(${pan.x},${pan.y})`);
  const alive = new Set();
  for (const c of circuit.comps) {
    alive.add(c.id);
    const r = getRt(c);
    if (!r.el) {
      r.el = document.createElementNS(SVGNS, 'g');
      r.el.setAttribute('class', 'comp');
      r.el.dataset.id = c.id;
      layerFor(c).appendChild(r.el);
    }
    r.el.style.display = hiddenBy.has(c.id) ? 'none' : '';
    r.el.setAttribute('transform', `translate(${c.x},${c.y})`);
    r.el.classList.toggle('selected', sel?.kind === 'comp' && sel.id === c.id);
    if (c.type === 'box') r.el.classList.toggle('drop-target', !!dropTarget && dropTarget === c);
    else r.el.classList.toggle('ghost-over-box', ghosted.has(c.id));
    const html = compHtml(c);
    if (html !== r.html) { r.el.innerHTML = html; r.html = html; }
  }
  // Tidy up anything that was removed.
  for (const [id, r] of rt) if (!alive.has(id)) { r.el?.remove(); stopTone(r); rt.delete(id); }
  if (sel?.kind === 'wire' && !circuit.wires.some(w => w.id === sel.id)) sel = null;

  wireLayer.innerHTML = renderWires(now);
  portLayer.innerHTML = renderPorts(now);
  overlay.innerHTML = renderTemp();
  welcome.hidden = circuit.comps.length > 0;
}

function loop() {
  const now = performance.now();
  simulate(now);
  render(now);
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
    const inside = c.type !== 'box' && w.x >= c.x - 12 && w.x <= c.x + cw + 12 && w.y >= c.y - 12 && w.y <= c.y + ch + 12;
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
  if (compEl) {
    const c = compById(compEl.dataset.id);
    if (!c) return;
    sel = { kind: 'comp', id: c.id };
    // Bring to front.
    circuit.comps.splice(circuit.comps.indexOf(c), 1);
    circuit.comps.push(c);
    const r = getRt(c), layer = layerFor(c);
    if (r.el && r.el !== layer.lastChild) layer.appendChild(r.el);

    const act = tg.closest('[data-act]');
    if (act) {
      const data = { ...act.dataset };
      TYPES[c.type].onAct?.(c, data.act, data, ctx);
      drag = { kind: 'act', c, data };
    } else {
      // Moving a box carries everything inside it. Grabbing a name (to rename it) is never a tap.
      const carry = c.type === 'box' ? boxMembers(c).map(compById).filter(Boolean) : [];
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
  if (e.target.closest?.('input, textarea')) return;   // typing a name, not driving the circuit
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
    tip: 'Press START and wait. After a random 1 to 6 seconds the green light says GO and the stopwatch starts. Hit STOP as fast as you can!',
    build(b) {
      const bat = b.add('battery', 20, 210);
      const startBtn = b.add('button', 150, 120), stopBtn = b.add('button', 150, 330);
      const rnd = b.add('random', 280, 30), dly = b.add('delay', 450, 90);
      const tog = b.add('toggle', 620, 40), go = b.add('bulb', 790, 46);
      const sw = b.add('stopwatch', 620, 230), lcd = b.add('lcd', 800, 250);
      go.state.color = 2;
      startBtn.name = 'START';
      stopBtn.name = 'STOP';
      go.name = 'GO!';
      b.wire(bat, 'out', startBtn, 'in');
      b.wire(bat, 'out', stopBtn, 'in');
      // START: pick a random wait, send a pulse through the delay, clear the GO light and the stopwatch.
      b.wire(startBtn, 'out', rnd, 'roll');
      b.wire(rnd, 'out', dly, 'secs');
      b.wire(startBtn, 'out', dly, 'in');
      b.wire(startBtn, 'out', tog, 'clr');
      b.wire(startBtn, 'out', sw, 'reset');
      // The pulse comes out later: GO light on, stopwatch starts.
      b.wire(dly, 'out', tog, 'set');
      b.wire(dly, 'out', sw, 'start');
      b.wire(tog, 'out', go, 'in');
      // STOP freezes the stopwatch.
      b.wire(stopBtn, 'out', sw, 'stop');
      b.wire(sw, 'out', lcd, 'in');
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

function loadExample(key) {
  if (!confirmDiscard('Load this example')) return;
  circuit = emptyCircuit();
  pan = { x: 0, y: 0 };
  sel = null;
  const b = {
    add: (t, x, y) => addComp(t, x, y),
    wire: (a, ap, z, zp) => connect({ c: a.id, p: ap, dir: findPort(a, ap).dir }, { c: z.id, p: zp, dir: findPort(z, zp).dir }),
  };
  EXAMPLES[key].build(b);
  tipEl.textContent = EXAMPLES[key].tip;
  save();
  startUntitled(EXAMPLES[key].name);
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
