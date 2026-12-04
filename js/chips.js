'use strict';
/*
 * My Chips: save a box as a reusable chip, then drag copies of it out of the palette.
 *
 * A chip is a recipe: the parts inside the box (positioned relative to it), the wires between them
 * and to the box's plugs, the box's size and the names of its plugs. Every copy on a board carries
 * its own insides, so boards keep working even if the chip is later edited or deleted.
 */

const CHIPS_KEY = 'circuit-playground-chips';
let chips = readChips();   // id -> { name, savedAt, def }

function readChips() {
  try { return JSON.parse(localStorage.getItem(CHIPS_KEY)) || {}; } catch { return {}; }
}
function writeChips() { localStorage.setItem(CHIPS_KEY, JSON.stringify(chips)); }

// A box face that belongs to the inside of the box ('L3i', 'R0i').
const isInnerFace = (box, end) => end.c === box.id && end.p.endsWith('i');

// Turn a box on the board into a chip recipe.
function chipFromBox(box) {
  const members = boxMembers(box).map(compById).filter(Boolean);
  const ids = new Set(members.map(m => m.id));
  const inside = e => ids.has(e.c) || isInnerFace(box, e);
  const mapEnd = e => (e.c === box.id ? { c: '@box', p: e.p } : { c: e.c, p: e.p });
  return {
    name: box.name,
    w: box.state.w,
    h: box.state.h,
    plugNames: copy(box.state.plugNames || {}),
    members: members.map(m => ({ id: m.id, type: m.type, name: m.name, dx: m.x - box.x, dy: m.y - box.y, state: copy(m.state) })),
    wires: circuit.wires.filter(w => inside(w.from) && inside(w.to)).map(w => ({ from: mapEnd(w.from), to: mapEnd(w.to) })),
  };
}

// Fill a box with a fresh copy of a chip's insides.
function fillBox(box, def) {
  const map = { '@box': box.id };
  box.name = def.name;
  Object.assign(box.state, { w: def.w, h: def.h, plugNames: copy(def.plugNames), members: [] });
  for (const m of def.members) {
    const c = { id: 'c' + circuit.nextId++, type: m.type, x: box.x + m.dx, y: box.y + m.dy, state: copy(m.state) };
    if (m.name) c.name = m.name;
    circuit.comps.push(c);
    map[m.id] = c.id;
    box.state.members.push(c.id);
  }
  for (const w of def.wires) {
    if (!map[w.from.c] || !map[w.to.c]) continue;
    circuit.wires.push({ id: 'w' + circuit.nextId++, from: { c: map[w.from.c], p: w.from.p }, to: { c: map[w.to.c], p: w.to.p } });
  }
}

// A closed copy of a chip, ready to wire up.
function placeChip(id, x, y) {
  const box = addComp('box', x, y);
  fillBox(box, chips[id].def);
  box.state.closed = true;
  box.state.chipId = id;
  return box;
}

// Swap a copy's insides for the chip's latest recipe. Wires from outside stay on plugs that still exist.
function refreshCopy(box, def) {
  const old = new Set(boxMembers(box));
  circuit.comps = circuit.comps.filter(c => !old.has(c.id));
  circuit.wires = circuit.wires.filter(w => !old.has(w.from.c) && !old.has(w.to.c) && !isInnerFace(box, w.from) && !isInnerFace(box, w.to));
  fillBox(box, def);
  const usedInside = new Set(def.wires.flatMap(w => [w.from, w.to]).filter(e => e.c === '@box').map(e => e.p.slice(0, -1)));
  // Only outside faces can be stale: the inside wires were all just rebuilt from the recipe.
  const stale = e => e.c === box.id && !e.p.endsWith('i') && !usedInside.has(e.p);
  circuit.wires = circuit.wires.filter(w => !stale(w.from) && !stale(w.to));
}

// A dialog with a choice of buttons. Resolves to the chosen value, or null if dismissed.
function askChoice(title, text, buttons) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    wrap.innerHTML = `<div class="dialog"><div class="dialog-title"></div><p class="dialog-text"></p><div class="dialog-buttons"></div></div>`;
    wrap.querySelector('.dialog-title').textContent = title;
    wrap.querySelector('.dialog-text').textContent = text;
    const close = v => { wrap.remove(); resolve(v); };
    for (const b of buttons) {
      const el = document.createElement('button');
      el.className = 'chip' + (b.primary ? ' primary' : '');
      el.textContent = b.label;
      el.addEventListener('click', () => close(b.value));
      wrap.querySelector('.dialog-buttons').appendChild(el);
    }
    wrap.addEventListener('keydown', e => { if (e.key === 'Escape') close(null); });
    wrap.addEventListener('pointerdown', e => { if (e.target === wrap) close(null); });
    document.body.appendChild(wrap);
    wrap.querySelector('.chip.primary')?.focus();
  });
}

// The ⭐ button on a box.
async function saveBoxAsChip(box) {
  if (!boxMembers(box).length) { alert('This box is empty. Put some parts inside it first.'); return; }
  const wiredInside = circuit.wires.some(w => isInnerFace(box, w.from) || isInnerFace(box, w.to));
  if (!wiredInside) {
    alert('Wire at least one of the box\'s plugs to a part inside it first, so the chip has something to plug into.');
    return;
  }
  if (!box.name) {
    const name = await askText('Name your chip', 'My chip', 'Next');
    if (!name) return;
    box.name = name;
  }

  let id = box.state.chipId && chips[box.state.chipId] ? box.state.chipId : null;
  if (id) {
    const choice = await askChoice(`Save “${box.name}”`, `Update the chip “${chips[id].name}” with this box, or save it as a new chip?`, [
      { label: 'Cancel', value: null }, { label: 'Save as new chip', value: 'new' }, { label: 'Update chip', value: 'update', primary: true },
    ]);
    if (!choice) return;
    if (choice === 'new') id = null;
  }
  const isNew = !id;
  if (isNew) id = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const def = chipFromBox(box);
  chips[id] = { name: box.name, savedAt: Date.now(), def };
  box.state.chipId = id;
  writeChips();
  renderMyChips();
  toast(isNew ? `Saved chip “${box.name}” to My Chips` : `Updated chip “${box.name}”`);

  // Other copies of this chip on the board can be brought up to date too.
  const others = circuit.comps.filter(c => c.type === 'box' && c !== box && c.state.chipId === id);
  if (!isNew && others.length) {
    const yes = await askChoice('Update the copies?', `There ${others.length === 1 ? 'is 1 other copy' : `are ${others.length} other copies`} of “${box.name}” on this board. Update ${others.length === 1 ? 'it' : 'them'} too?`, [
      { label: 'Leave them', value: false }, { label: 'Update', value: true, primary: true },
    ]);
    if (yes) { for (const b of others) refreshCopy(b, def); toast(`Updated ${others.length} cop${others.length === 1 ? 'y' : 'ies'}`); }
  }
}

/* ---------- the palette section ---------- */

function chipSize(id) {
  const def = chips[id].def;
  const used = side => new Set(def.wires.flatMap(w => [w.from, w.to]).filter(e => e.c === '@box' && e.p.startsWith(side)).map(e => e.p)).size;
  return { w: 180, h: Math.max(70, Math.max(used('L'), used('R')) * 26 + 40) };
}

function editChip(id) {
  if (!confirmDiscard('Edit this chip')) return;
  showCircuit(emptyCircuit());
  const box = placeChip(id, 80, 60);
  box.state.closed = false;
  startUntitled(`Chip: ${chips[id].name}`);
  tipEl.textContent = `You're editing the chip “${chips[id].name}”. Change what's inside the box, then press ⭐ on the box to update the chip.`;
  sel = { kind: 'comp', id: box.id };
}

function deleteChip(id) {
  if (!confirm(`Delete the chip “${chips[id].name}” from My Chips? Copies already on your boards will keep working.`)) return;
  delete chips[id];
  writeChips();
  renderMyChips();
}

function renderMyChips() {
  const grid = document.getElementById('myChipsGrid');
  if (!grid) return;
  grid.innerHTML = '';
  const ids = Object.keys(chips).sort((a, b) => chips[a].name.localeCompare(chips[b].name));
  if (!ids.length) {
    grid.innerHTML = '<p class="chips-empty">Put parts in a Box, wire and name its plugs, then press ⭐ on the box to save it here.</p>';
    return;
  }
  for (const id of ids) {
    const item = document.createElement('div');
    item.className = 'pal-item chip-item';
    item.style.setProperty('--c', '#3b3f63');
    item.title = `${chips[id].name}: drag onto the board to use it`;
    item.innerHTML = `<span class="pal-icon">🧩</span><span class="pal-name"></span>` +
      `<span class="chip-tools"><button data-edit title="Edit this chip">✏️</button><button data-del title="Delete this chip">🗑️</button></span>`;
    item.querySelector('.pal-name').textContent = chips[id].name;
    item.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      paletteDrag(e, item, chipSize(id), (x, y) => placeChip(id, x, y));
    });
    item.querySelector('[data-edit]').addEventListener('click', () => editChip(id));
    item.querySelector('[data-del]').addEventListener('click', () => deleteChip(id));
    grid.appendChild(item);
  }
}

renderMyChips();
