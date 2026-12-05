'use strict';
/*
 * The 4-bit computer: the Program Card editor, and the Control Unit recipe used by the
 * "4-bit computer" example (a box of ordinary gates that turns each instruction into actions).
 */

/* ---------- Program Card editor ---------- */

function openProgramEditor(card) {
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  const opOptions = OPS.map((o, k) => `<option value="${k}">${k} · ${o.name}</option>`).join('');
  const presetOptions = Object.entries(PROGRAMS).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join('');
  wrap.innerHTML = `<div class="dialog program-editor">
      <div class="dialog-title">📜 Program Card</div>
      <div class="pe-top">
        <select class="pe-preset"><option value="">Load a ready-made program…</option>${presetOptions}</select>
      </div>
      <div class="pe-rows"></div>
      <div class="pe-help"></div>
      <div class="dialog-buttons"><button class="chip primary" data-done>Done</button></div>
    </div>`;
  const rowsEl = wrap.querySelector('.pe-rows'), helpEl = wrap.querySelector('.pe-help');

  const draw = () => {
    rowsEl.innerHTML = '';
    card.state.rows.forEach((r, k) => {
      const row = document.createElement('div');
      row.className = 'pe-row';
      row.innerHTML = `<span class="pe-line">${k}</span><select class="pe-op">${opOptions}</select>` +
        `<input class="pe-n" type="number" min="0" max="15">`;
      const op = row.querySelector('.pe-op'), n = row.querySelector('.pe-n');
      op.value = r.op;
      n.value = r.n;
      n.disabled = !OPS[r.op].n;
      op.addEventListener('change', () => { r.op = +op.value; n.disabled = !OPS[r.op].n; showHelp(r.op); });
      op.addEventListener('focus', () => showHelp(r.op));
      n.addEventListener('input', () => { r.n = nib(+n.value); });
      n.addEventListener('change', () => { n.value = r.n; });
      rowsEl.appendChild(row);
    });
  };
  const showHelp = op => { helpEl.textContent = `${OPS[op].name}${OPS[op].n ? ' n' : ''}: ${OPS[op].help}.`; };

  wrap.querySelector('.pe-preset').addEventListener('change', e => {
    if (!e.target.value) return;
    card.state.rows = programRows(e.target.value);
    e.target.value = '';
    draw();
  });
  const close = () => wrap.remove();
  wrap.querySelector('[data-done]').addEventListener('click', close);
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  wrap.addEventListener('pointerdown', e => { if (e.target === wrap) close(); });
  draw();
  helpEl.textContent = 'Each line is one instruction. The computer runs them in order, one per tick.';
  document.body.appendChild(wrap);
}

/* ---------- the Control Unit ---------- */

// Plugs in: clock, op (the instruction number), zero (is the register 0?).
// Plugs out: what to do on this tick.
//   store A    = clock AND (LOAD or ADD or SUB)
//   use number = LOAD (the register takes the card's number, not the ALU's answer)
//   subtract   = SUB
//   store out  = clock AND OUT
//   step       = clock AND NOT HALT
//   jump       = clock AND (JUMP or (JUMP IF 0 AND zero))
//   halted     = HALT
const CONTROL_UNIT = {
  name: 'Control Unit', w: 720, h: 540,
  plugNames: { L0: 'clock', L1: 'op', L2: 'zero',
    R0: 'store A', R1: 'use number', R2: 'subtract', R3: 'store out', R4: 'step', R5: 'jump', R6: 'halted' },
  members: [
    { id: 'dec', type: 'decoder', dx: 70, dy: 60, state: {} },
    { id: 'notHalt', type: 'not', dx: 260, dy: 40, state: {} },
    { id: 'or1', type: 'or', dx: 260, dy: 130, state: {} },
    { id: 'or2', type: 'or', dx: 410, dy: 150, state: {} },
    { id: 'and5', type: 'and', dx: 260, dy: 330, state: {} },
    { id: 'or3', type: 'or', dx: 410, dy: 330, state: {} },
    { id: 'andStep', type: 'and', dx: 560, dy: 40, state: {} },
    { id: 'andStore', type: 'and', dx: 560, dy: 150, state: {} },
    { id: 'andOut', type: 'and', dx: 560, dy: 250, state: {} },
    { id: 'andJump', type: 'and', dx: 560, dy: 350, state: {} },
  ],
  wires: [
    ['@box', 'L1i', 'dec', 'in'],
    // HALT stops the stepping
    ['dec', 'd0', 'notHalt', 'a'], ['@box', 'L0i', 'andStep', 'a'], ['notHalt', 'out', 'andStep', 'b'],
    ['andStep', 'out', '@box', 'R4i'], ['dec', 'd0', '@box', 'R6i'],
    // LOAD, ADD or SUB store into the register
    ['dec', 'd1', 'or1', 'a'], ['dec', 'd2', 'or1', 'b'], ['or1', 'out', 'or2', 'a'], ['dec', 'd3', 'or2', 'b'],
    ['@box', 'L0i', 'andStore', 'a'], ['or2', 'out', 'andStore', 'b'], ['andStore', 'out', '@box', 'R0i'],
    ['dec', 'd1', '@box', 'R1i'], ['dec', 'd3', '@box', 'R2i'],
    // OUT stores into the output register
    ['@box', 'L0i', 'andOut', 'a'], ['dec', 'd4', 'andOut', 'b'], ['andOut', 'out', '@box', 'R3i'],
    // JUMP, or JUMP IF 0 when the register is 0
    ['dec', 'd6', 'and5', 'a'], ['@box', 'L2i', 'and5', 'b'], ['dec', 'd5', 'or3', 'a'], ['and5', 'out', 'or3', 'b'],
    ['@box', 'L0i', 'andJump', 'a'], ['or3', 'out', 'andJump', 'b'], ['andJump', 'out', '@box', 'R5i'],
  ].map(([fc, fp, tc, tp]) => ({ from: { c: fc, p: fp }, to: { c: tc, p: tp } })),
};
