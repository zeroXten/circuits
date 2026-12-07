'use strict';
/*
 * Circuit boards: wires between parts on the same board are drawn as tidy copper traces.
 *
 * Each trace is routed on a 10px grid over the board: straight lines with right-angle bends,
 * going round the parts on the board, and keeping away from other traces where it can (traces
 * from the same plug may share a path, as they carry the same signal). Routes are remembered and
 * only worked out again when something on the board moves or is rewired.
 *
 * With a board's traces hidden, pointing at a part (or plug) on it shows just its connections.
 */

const PCB_CELL = 10;
const PCB_TOP = 34;          // the board's title bar, which traces stay below
const pcbCache = new Map();  // board id -> { key, routes: Map(wire id -> { d, mid } or null) }
let pcbHover = null;         // the part being pointed at, for showing hidden traces

// Which circuit board (if any) each part sits on.
function pcbBoardMap() {
  const map = new Map();
  for (const b of circuit.comps) if (b.type === 'pcb') for (const id of boxMembers(b)) map.set(id, b);
  return map;
}

// A small priority queue for the route search.
class MinHeap {
  constructor() { this.a = []; }
  push(item, pri) {
    const a = this.a; a.push([pri, item]);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top[1];
  }
  get size() { return this.a.length; }
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];               // right, left, down, up
const SIDE_DIR = { right: 0, left: 1, bottom: 2, top: 3 };

function routeBoard(board) {
  const members = boxMembers(board).map(compById).filter(Boolean);
  const ids = new Set(members.map(m => m.id));
  const wires = circuit.wires.filter(w => ids.has(w.from.c) && ids.has(w.to.c));
  const { w: W, h: H } = sizeOf(board);
  const key = JSON.stringify([board.x, board.y, W, H,
    members.map(m => { const s = sizeOf(m); return [m.id, m.x, m.y, s.w, s.h]; }),
    wires.map(w => [w.id, w.from.c, w.from.p, w.to.c, w.to.p])]);
  const cached = pcbCache.get(board.id);
  if (cached && cached.key === key) return cached.routes;

  const cols = Math.floor(W / PCB_CELL), rows = Math.floor(H / PCB_CELL), top = Math.ceil(PCB_TOP / PCB_CELL);
  const idx = (c, r) => r * cols + c;
  // Cells traces can't use: the edges and title bar, and the parts themselves (with a little margin).
  const blocked = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (r < top || c < 1 || c >= cols - 1 || r >= rows - 1) blocked[idx(c, r)] = 1;
  for (const m of members) {
    const s = sizeOf(m);
    const c0 = Math.floor((m.x - board.x - 4) / PCB_CELL), c1 = Math.ceil((m.x - board.x + s.w + 4) / PCB_CELL);
    const r0 = Math.floor((m.y - board.y - 4) / PCB_CELL), r1 = Math.ceil((m.y - board.y + s.h + 4) / PCB_CELL);
    for (let r = Math.max(0, r0); r < Math.min(rows, r1); r++) for (let c = Math.max(0, c0); c < Math.min(cols, c1); c++) blocked[idx(c, r)] = 1;
  }
  const used = new Map();   // cell -> set of nets (source plugs) whose traces use it

  const cellOf = p => ({ c: Math.max(0, Math.min(cols - 1, Math.floor((p.x - board.x) / PCB_CELL))), r: Math.max(0, Math.min(rows - 1, Math.floor((p.y - board.y) / PCB_CELL))) });
  const centre = (c, r) => ({ x: board.x + (c + 0.5) * PCB_CELL, y: board.y + (r + 0.5) * PCB_CELL });
  const crowding = (cell, net) => {
    const u = used.get(cell);
    return u && [...u].some(n => n !== net) ? 8 : 0;
  };

  // Shortest-ish path from one cell to another, preferring few turns and empty cells.
  function search(from, to, startDir, net) {
    const start = idx(from.c, from.r), goal = idx(to.c, to.r);
    const best = new Float64Array(cols * rows * 4).fill(Infinity), prev = new Int32Array(cols * rows * 4).fill(-1);
    const heap = new MinHeap(), h = (c, r) => Math.abs(c - to.c) + Math.abs(r - to.r);
    best[start * 4 + startDir] = 0;
    heap.push(start * 4 + startDir, h(from.c, from.r));
    let found = -1, steps = 0;
    while (heap.size && steps++ < 60000) {
      const node = heap.pop(), cell = node >> 2, dir = node & 3, cost = best[node];
      if (cell === goal) { found = node; break; }
      const c = cell % cols, r = (cell / cols) | 0;
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (dir ^ 1)) continue;   // no turning straight back
        const nc = c + DIRS[nd][0], nr = r + DIRS[nd][1];
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const ncell = idx(nc, nr);
        if (blocked[ncell] && ncell !== goal) continue;
        const ncost = cost + 1 + (nd !== dir ? 3 : 0) + crowding(ncell, net);
        const nnode = ncell * 4 + nd;
        if (ncost < best[nnode]) { best[nnode] = ncost; prev[nnode] = node; heap.push(nnode, ncost + h(nc, nr)); }
      }
    }
    if (found < 0) return null;
    const cells = [];
    for (let n = found; n >= 0; n = prev[n]) cells.push(n >> 2);
    return cells.reverse();
  }

  const routes = new Map();
  const ends = w => {
    const a = compById(w.from.c), b = compById(w.to.c);
    return { a: portPos(a, null, w.from.p), sa: portSide(a, w.from.p), b: portPos(b, null, w.to.p), sb: portSide(b, w.to.p) };
  };
  // Short wires first, so they get the direct routes.
  const order = wires.map(w => ({ w, e: ends(w) })).sort((p, q) =>
    (Math.abs(p.e.a.x - p.e.b.x) + Math.abs(p.e.a.y - p.e.b.y)) - (Math.abs(q.e.a.x - q.e.b.x) + Math.abs(q.e.a.y - q.e.b.y)));
  for (const { w, e } of order) {
    const net = w.from.c + '|' + w.from.p;
    // Step a little way out of each plug, in the direction it faces, before routing.
    const out = (p, side) => { const [dx, dy] = DIRS[SIDE_DIR[side]]; return { x: p.x + dx * 14, y: p.y + dy * 14 }; };
    const s = cellOf(out(e.a, e.sa)), t = cellOf(out(e.b, e.sb));
    const cells = search(s, t, SIDE_DIR[e.sa], net);
    if (!cells) { routes.set(w.id, null); continue; }
    for (const cell of cells) { if (!used.has(cell)) used.set(cell, new Set()); used.get(cell).add(net); }
    // Plug → its own row or column → the grid path → the other plug, then drop points that don't bend.
    const pts = [e.a];
    const first = centre(s.c, s.r), last = centre(t.c, t.r);
    pts.push(e.sa === 'left' || e.sa === 'right' ? { x: first.x, y: e.a.y } : { x: e.a.x, y: first.y });
    for (const cell of cells) pts.push(centre(cell % cols, (cell / cols) | 0));
    pts.push(e.sb === 'left' || e.sb === 'right' ? { x: last.x, y: e.b.y } : { x: e.b.x, y: last.y });
    pts.push(e.b);
    const tidy = pts.filter((p, i) => {
      if (i === 0 || i === pts.length - 1) return true;
      const a = pts[i - 1], b = pts[i + 1];
      return !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
    });
    // The middle of the trace, for showing a number on it.
    let total = 0;
    for (let i = 1; i < tidy.length; i++) total += Math.abs(tidy[i].x - tidy[i - 1].x) + Math.abs(tidy[i].y - tidy[i - 1].y);
    let mid = tidy[0], run = 0;
    for (let i = 1; i < tidy.length; i++) {
      const len = Math.abs(tidy[i].x - tidy[i - 1].x) + Math.abs(tidy[i].y - tidy[i - 1].y);
      if (run + len >= total / 2) { const f = len ? (total / 2 - run) / len : 0; mid = { x: tidy[i - 1].x + (tidy[i].x - tidy[i - 1].x) * f, y: tidy[i - 1].y + (tidy[i].y - tidy[i - 1].y) * f }; break; }
      run += len;
    }
    routes.set(w.id, { d: 'M' + tidy.map(p => `${p.x},${p.y}`).join(' L'), mid });
  }
  pcbCache.set(board.id, { key, routes });
  return routes;
}

// A copper trace: dull copper when off, the wire's colour (with a little flow) when it's carrying something.
function traceBody(type, d, v, now, mid) {
  const colours = { sig: '#ffcf33', num: '#b197fc', keys: '#69db7c', pwr: '#ff6b6b', axle: '#adb5bd', rod: '#ced4da' };
  const on = type === 'num' ? v !== null && v !== undefined : !!v;
  let s = `<path d="${d}" class="trace" stroke="#0f4524" stroke-width="7"/>` +
    `<path d="${d}" class="trace" stroke="${on ? colours[type] || '#ffcf33' : '#c8963e'}" stroke-width="4"/>`;
  if (on && type !== 'num') s += `<path d="${d}" class="trace" stroke="#fff8dc" stroke-width="1.6" stroke-dasharray="0 12" stroke-dashoffset="${(-(now * 0.05)) % 1008}"/>`;
  if (on && type === 'num') {
    const txt = fmtNum(v), bw = 12 + txt.length * 7;
    s += `<g transform="translate(${mid.x},${mid.y})"><rect x="${-bw / 2}" y="-9" width="${bw}" height="18" rx="9" fill="#fff" stroke="#7c5cff" stroke-width="2"/>` +
      `<text y="4" text-anchor="middle" class="t-bubble" style="font-size:11px">${esc(txt)}</text></g>`;
  }
  return s;
}

// Remember which part is being pointed at, so hidden traces can be shown for it.
board.addEventListener('pointermove', e => {
  if (drag) return;
  const t = e.target;
  const id = t.closest?.('.port')?.dataset.c || t.closest?.('.comp')?.dataset.id || null;
  pcbHover = id && compById(id)?.type !== 'pcb' ? id : null;   // the board itself doesn't count
});
board.addEventListener('pointerleave', () => { pcbHover = null; });
