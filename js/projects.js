'use strict';
/*
 * My Projects: save the board under a name, browse saved projects, and export / import them as files.
 *
 * The board itself is still autosaved as the "working board" (see save() in app.js), so nothing is
 * lost on refresh. Projects are named copies kept separately in the browser, plus which project the
 * working board belongs to, so the header can say whether there are unsaved changes.
 */

const PROJECTS_KEY = 'circuit-playground-projects';
const CURRENT_KEY = 'circuit-playground-current';
const FILE_APP = 'circuit-playground';

let projects = readProjects();                                   // id -> { name, savedAt, circuit }
let currentId = localStorage.getItem(CURRENT_KEY) || null;
if (currentId && !projects[currentId]) currentId = null;
let untitledName = 'Untitled circuit';

function readProjects() {
  try { return JSON.parse(localStorage.getItem(PROJECTS_KEY)) || {}; } catch { return {}; }
}

function writeProjects() {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  if (currentId) localStorage.setItem(CURRENT_KEY, currentId); else localStorage.removeItem(CURRENT_KEY);
}

const copy = x => JSON.parse(JSON.stringify(x));
const newProjectId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------- unsaved changes ---------- */

// What counts as a change worth saving: the parts, where they are, their names and wiring, and
// settings such as label text and box layout. Playing with the circuit (flipping switches,
// counters counting) doesn't make it "unsaved".
function shape(circ) {
  return JSON.stringify({
    comps: circ.comps.map(c => [c.id, c.type, c.x, c.y, c.name || '',
      c.type === 'label' ? c.state.text : TYPES[c.type]?.container ? [c.state.w, c.state.h, c.state.closed, c.state.members] : 0]),
    wires: circ.wires.map(w => [w.from.c, w.from.p, w.to.c, w.to.p]),
    arena: circ.arena || null,   // the chosen track, and My track if there is one
  });
}

function hasUnsavedChanges() {
  if (currentId) return shape(circuit) !== shape(projects[currentId].circuit);
  return circuit.comps.length > 0;
}

// Ask before throwing away unsaved work. Returns true if it's fine to carry on.
function confirmDiscard(what) {
  return !hasUnsavedChanges() || confirm(`Your board has changes that aren't saved. ${what} anyway?`);
}

/* ---------- the header: name, unsaved marker, save ---------- */

const nameEl = document.getElementById('projectName');
const dirtyEl = document.getElementById('projectDirty');

function updateHeader() {
  nameEl.textContent = currentId ? projects[currentId].name : untitledName;
  dirtyEl.hidden = !hasUnsavedChanges();
}
setInterval(updateHeader, 500);

function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('gone'), 1400);
  setTimeout(() => t.remove(), 1900);
}

// A small "type a name" box. Resolves to the text, or null if cancelled.
function askText(title, value, okLabel = 'OK') {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-wrap';
    wrap.innerHTML = `<form class="dialog"><div class="dialog-title"></div><input class="dialog-input" maxlength="60">` +
      `<div class="dialog-buttons"><button type="button" class="chip" data-cancel>Cancel</button><button type="submit" class="chip primary"></button></div></form>`;
    wrap.querySelector('.dialog-title').textContent = title;
    wrap.querySelector('[type=submit]').textContent = okLabel;
    const input = wrap.querySelector('input');
    input.value = value;
    const close = v => { wrap.remove(); resolve(v); };
    wrap.querySelector('form').addEventListener('submit', e => { e.preventDefault(); close(input.value.trim() || null); });
    wrap.querySelector('[data-cancel]').addEventListener('click', () => close(null));
    wrap.addEventListener('keydown', e => { if (e.key === 'Escape') close(null); });
    wrap.addEventListener('pointerdown', e => { if (e.target === wrap) close(null); });
    document.body.appendChild(wrap);
    input.focus();
    input.select();
  });
}

function saveAs(name) {
  const id = newProjectId();
  projects[id] = { name, savedAt: Date.now(), circuit: copy(circuit) };
  currentId = id;
  writeProjects();
  updateHeader();
  toast(`Saved “${name}”`);
}

async function saveProject() {
  if (!currentId) {
    const name = await askText('Name your project', untitledName === 'Untitled circuit' ? 'My circuit' : untitledName, 'Save');
    if (name) saveAs(name);
    return;
  }
  projects[currentId].circuit = copy(circuit);
  projects[currentId].savedAt = Date.now();
  writeProjects();
  updateHeader();
  toast(`Saved “${projects[currentId].name}”`);
}

async function renameProject() {
  const name = await askText('Rename this project', nameEl.textContent, 'Rename');
  if (!name) return;
  if (currentId) { projects[currentId].name = name; writeProjects(); renderMyProjects(); }
  else untitledName = name;
  updateHeader();
}

// Called when the board is replaced by something that isn't a saved project (an example, a new board).
function startUntitled(name = 'Untitled circuit') {
  currentId = null;
  untitledName = name;
  writeProjects();
  updateHeader();
}

/* ---------- opening ---------- */

function showCircuit(c) {
  resetRuntime();
  circuit = sanitizeCircuit(copy(c));
  pan = { x: 0, y: 0 };
  sel = null;
  drag = null;
  tipEl.textContent = DEFAULT_TIP;
  save();
}

function openProject(id) {
  if (id === currentId && !hasUnsavedChanges()) { myProjectsEl.hidden = true; return; }
  if (!confirmDiscard('Open another project')) return;
  showCircuit(projects[id].circuit);
  currentId = id;
  writeProjects();
  updateHeader();
  myProjectsEl.hidden = true;
}

// A fresh, empty, untitled board. Only asks first if there are unsaved changes.
function newBoard(what = 'Start a new board') {
  if (!confirmDiscard(what)) return;
  showCircuit(emptyCircuit());
  startUntitled();
  myProjectsEl.hidden = true;
}

function deleteProject(id) {
  if (!confirm(`Delete “${projects[id].name}” from your projects? This can't be undone (unless you exported it).`)) return;
  // The board stays as it is, keeping its name, just no longer saved anywhere.
  if (currentId === id) { untitledName = projects[id].name; currentId = null; }
  delete projects[id];
  writeProjects();
  renderMyProjects();
  updateHeader();
}

/* ---------- export / import ---------- */

const fileNameFor = name => (name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'circuit') + '.circuit.json';

function exportCircuit(name, circ) {
  const data = { app: FILE_APP, version: 1, name, savedAt: new Date().toISOString(), circuit: circ };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileNameFor(name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Read a project file. Accepts our own export format, or a bare circuit ({ comps, wires }).
function parseProjectFile(text, fileName) {
  const data = JSON.parse(text);
  const circ = data && data.circuit ? data.circuit : data;
  if (!circ || !Array.isArray(circ.comps) || !Array.isArray(circ.wires)) throw new Error('not a circuit');
  const name = (data.name || fileName.replace(/\.circuit\.json$|\.json$/i, '') || 'Imported circuit').slice(0, 60);
  return { name, circuit: sanitizeCircuit(copy(circ)) };
}

async function importFiles(files) {
  let opened = null;
  for (const file of files) {
    try {
      const { name, circuit: circ } = parseProjectFile(await file.text(), file.name);
      const id = newProjectId();
      projects[id] = { name, savedAt: Date.now(), circuit: circ };
      opened = id;
      toast(`Imported “${name}”`);
    } catch {
      alert(`“${file.name}” isn't a Circuit Playground project file.`);
    }
  }
  writeProjects();
  renderMyProjects();
  if (opened && files.length === 1) openProject(opened);
}

/* ---------- the My Projects panel ---------- */

const myProjectsEl = document.getElementById('myProjects');
const importInput = document.getElementById('importFile');

// A little picture of a circuit: its parts as coloured blocks and its wires as lines.
function thumbnail(circ) {
  const hidden = new Set();
  for (const b of circ.comps) if (b.type === 'box' && b.state.closed) (b.state.members || []).forEach(id => hidden.add(id));
  const comps = circ.comps.filter(c => TYPES[c.type] && !hidden.has(c.id));
  if (!comps.length) return '<div class="thumb empty">empty</div>';
  const byId = new Map(comps.map(c => [c.id, c]));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of comps) {
    const s = sizeOf(c);
    x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y); x1 = Math.max(x1, c.x + s.w); y1 = Math.max(y1, c.y + s.h);
  }
  const pad = 20;
  let svg = `<svg class="thumb" viewBox="${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}" preserveAspectRatio="xMidYMid meet">`;
  for (const w of circ.wires) {
    const a = byId.get(w.from.c), b = byId.get(w.to.c);
    if (!a || !b) continue;
    try {
      const p = portPos(a, null, w.from.p), q = portPos(b, null, w.to.p);
      svg += `<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke="#a99be0" stroke-width="6" stroke-linecap="round"/>`;
    } catch { /* a wire to a plug that no longer exists */ }
  }
  for (const c of comps) {
    const s = sizeOf(c), T = TYPES[c.type];
    const fill = c.type === 'box' && !c.state.closed ? 'rgba(91,107,140,.12)' : c.type === 'box' ? '#3b3f63' : T.color;
    svg += `<rect x="${c.x}" y="${c.y}" width="${s.w}" height="${s.h}" rx="12" fill="${fill}"${c.type === 'box' && !c.state.closed ? ' stroke="#5b6b8c" stroke-width="4" stroke-dasharray="12 8"' : ''}/>`;
  }
  return svg + '</svg>';
}

function renderMyProjects() {
  const list = myProjectsEl.querySelector('[data-list]');
  const ids = Object.keys(projects).sort((a, b) => projects[b].savedAt - projects[a].savedAt);
  if (!ids.length) {
    list.innerHTML = '<p class="my-empty">No saved projects yet. Press 💾 Save to keep the board you\'re working on.</p>';
    return;
  }
  list.innerHTML = '';
  for (const id of ids) {
    const p = projects[id], when = new Date(p.savedAt);
    const card = document.createElement('div');
    card.className = 'my-card' + (id === currentId ? ' current' : '');
    card.innerHTML = thumbnail(p.circuit) +
      `<div class="my-name"></div>` +
      `<div class="my-meta">${when.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ` +
      `${when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${p.circuit.comps.length} parts</div>` +
      `<div class="my-actions"><button class="mini" data-export title="Download as a file">⬇️ Export</button>` +
      `<button class="mini danger" data-delete title="Delete">🗑️</button></div>`;
    card.querySelector('.my-name').textContent = p.name + (id === currentId ? ' (open)' : '');
    card.addEventListener('click', e => {
      if (e.target.closest('[data-export]')) exportCircuit(p.name, p.circuit);
      else if (e.target.closest('[data-delete]')) deleteProject(id);
      else openProject(id);
    });
    list.appendChild(card);
  }
}

document.getElementById('myProjectsBtn').addEventListener('click', e => {
  e.stopPropagation();
  myProjectsEl.hidden = !myProjectsEl.hidden;
  if (!myProjectsEl.hidden) { projectsEl.hidden = true; renderMyProjects(); }
});
document.addEventListener('pointerdown', e => {
  if (!myProjectsEl.hidden && !e.target.closest('#myProjects, #myProjectsBtn, .dialog-wrap')) myProjectsEl.hidden = true;
});

myProjectsEl.querySelector('[data-new]').addEventListener('click', () => newBoard());
myProjectsEl.querySelector('[data-saveas]').addEventListener('click', async () => {
  const name = await askText('Save as a new project', currentId ? projects[currentId].name + ' (copy)' : 'My circuit', 'Save');
  if (name) { saveAs(name); renderMyProjects(); }
});
myProjectsEl.querySelector('[data-import]').addEventListener('click', () => importInput.click());
myProjectsEl.querySelector('[data-export-board]').addEventListener('click', () => exportCircuit(nameEl.textContent, circuit));
importInput.addEventListener('change', () => { importFiles([...importInput.files]); importInput.value = ''; });

document.getElementById('saveBtn').addEventListener('click', saveProject);
nameEl.addEventListener('click', renameProject);

// Ctrl/⌘+S saves too.
window.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); }
});

updateHeader();
