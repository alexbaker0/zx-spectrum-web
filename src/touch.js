// On-screen controls for touch devices: a joystick pad, a fire button,
// a few quick keys and a full 40-key Spectrum keyboard.
// CAPS SHIFT and SYMBOL SHIFT latch: tap one, then tap the key to combine it with.

const CAPS = [0, 0], SYM = [7, 1];

const KEYBOARD = [
  [['1', [3, 0]], ['2', [3, 1]], ['3', [3, 2]], ['4', [3, 3]], ['5', [3, 4]],
   ['6', [4, 4]], ['7', [4, 3]], ['8', [4, 2]], ['9', [4, 1]], ['0', [4, 0]]],
  [['Q', [2, 0]], ['W', [2, 1]], ['E', [2, 2]], ['R', [2, 3]], ['T', [2, 4]],
   ['Y', [5, 4]], ['U', [5, 3]], ['I', [5, 2]], ['O', [5, 1]], ['P', [5, 0]]],
  [['A', [1, 0]], ['S', [1, 1]], ['D', [1, 2]], ['F', [1, 3]], ['G', [1, 4]],
   ['H', [6, 4]], ['J', [6, 3]], ['K', [6, 2]], ['L', [6, 1]], ['ENTER', [6, 0]]],
  [['CAPS', CAPS, 'mod'], ['Z', [0, 1]], ['X', [0, 2]], ['C', [0, 3]], ['V', [0, 4]],
   ['B', [7, 4]], ['N', [7, 3]], ['M', [7, 2]], ['SYM', SYM, 'mod'], ['SPACE', [7, 0]]],
];
const QUICK = [['1', [3, 0]], ['2', [3, 1]], ['3', [3, 2]], ['4', [3, 3]], ['5', [3, 4]],
  ['ENTER', [6, 0]], ['SPACE', [7, 0]]];

// Kempston bits
const RIGHT = 1, LEFT = 2, DOWN = 4, UP = 8, FIRE = 16;

export function initTouch(root, onChange) {
  const state = {
    keys: new Map(),     // pointerId -> list of [row, bit]
    pad: new Map(),      // pointerId -> direction bits
    fire: new Set(),     // pointerIds holding fire
    latched: new Set(),  // 'CAPS' / 'SYM'
  };
  const modButtons = {};

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  function modMatrix() {
    const list = [];
    if (state.latched.has('CAPS')) list.push(CAPS);
    if (state.latched.has('SYM')) list.push(SYM);
    return list;
  }
  function refreshMods() {
    for (const [name, b] of Object.entries(modButtons)) b.classList.toggle('on', state.latched.has(name));
  }

  function keyButton(label, matrix, kind) {
    const b = el('button', 'tkey' + (label.length > 1 ? ' wide' : ''), label);
    b.type = 'button';
    if (kind === 'mod') {
      modButtons[label] = b;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (state.latched.has(label)) state.latched.delete(label); else state.latched.add(label);
        refreshMods();
      });
      return b;
    }
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      state.keys.set(e.pointerId, [matrix, ...modMatrix()]);
      b.classList.add('down');
      onChange();
    });
    const up = (e) => {
      if (!state.keys.has(e.pointerId)) return;
      state.keys.delete(e.pointerId);
      b.classList.remove('down');
      if (state.latched.size) { state.latched.clear(); refreshMods(); }
      onChange();
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    return b;
  }

  // ---- joystick pad (8-way, slide between directions) ----
  const pad = el('div', 'tpad');
  pad.setAttribute('aria-label', 'Joystick');
  for (const [cls, ch] of [['u', '▲'], ['d', '▼'], ['l', '◀'], ['r', '▶']]) pad.append(el('span', 'arrow ' + cls, ch));
  function padBits(e) {
    const r = pad.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    const dead = 0.12;
    let bits = 0;
    if (Math.hypot(x, y) < dead) return 0;
    const ang = Math.atan2(y, x); // 0 = right, +pi/2 = down
    const sector = Math.round(ang / (Math.PI / 4)); // -4..4
    switch ((sector + 8) % 8) {
      case 0: bits = RIGHT; break;
      case 1: bits = RIGHT | DOWN; break;
      case 2: bits = DOWN; break;
      case 3: bits = LEFT | DOWN; break;
      case 4: bits = LEFT; break;
      case 5: bits = LEFT | UP; break;
      case 6: bits = UP; break;
      case 7: bits = RIGHT | UP; break;
    }
    return bits;
  }
  function showPad() {
    let bits = 0;
    for (const v of state.pad.values()) bits |= v;
    pad.querySelector('.u').classList.toggle('on', !!(bits & UP));
    pad.querySelector('.d').classList.toggle('on', !!(bits & DOWN));
    pad.querySelector('.l').classList.toggle('on', !!(bits & LEFT));
    pad.querySelector('.r').classList.toggle('on', !!(bits & RIGHT));
  }
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    state.pad.set(e.pointerId, padBits(e));
    showPad(); onChange();
  });
  pad.addEventListener('pointermove', (e) => {
    if (!state.pad.has(e.pointerId)) return;
    const bits = padBits(e);
    if (bits !== state.pad.get(e.pointerId)) { state.pad.set(e.pointerId, bits); showPad(); onChange(); }
  });
  const padUp = (e) => { if (state.pad.delete(e.pointerId)) { showPad(); onChange(); } };
  pad.addEventListener('pointerup', padUp);
  pad.addEventListener('pointercancel', padUp);

  // ---- fire ----
  const fire = el('button', 'tfire', 'FIRE');
  fire.type = 'button';
  fire.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    fire.setPointerCapture(e.pointerId);
    state.fire.add(e.pointerId);
    fire.classList.add('down');
    onChange();
  });
  const fireUp = (e) => {
    if (state.fire.delete(e.pointerId)) { if (!state.fire.size) fire.classList.remove('down'); onChange(); }
  };
  fire.addEventListener('pointerup', fireUp);
  fire.addEventListener('pointercancel', fireUp);

  // ---- quick keys and full keyboard ----
  const quick = el('div', 'tquick');
  for (const [label, m] of QUICK) quick.append(keyButton(label, m));
  const kbToggle = el('button', 'tkey wide', '⌨ Keys');
  kbToggle.type = 'button';
  quick.append(kbToggle);

  const kb = el('div', 'tkeyboard');
  kb.hidden = true;
  for (const row of KEYBOARD) {
    const r = el('div', 'trow');
    for (const [label, m, kind] of row) r.append(keyButton(label, m, kind));
    kb.append(r);
  }
  kbToggle.addEventListener('click', () => { kb.hidden = !kb.hidden; kbToggle.classList.toggle('on', !kb.hidden); });

  const main = el('div', 'tmain');
  main.append(pad, quick, fire);
  root.append(main, kb);

  // Stop long-press menus and double-tap zoom on the controls.
  root.addEventListener('contextmenu', (e) => e.preventDefault());

  return {
    // Matrix entries currently held by on-screen keys
    keys() { const out = []; for (const list of state.keys.values()) out.push(...list); return out; },
    // Kempston-style bits from the pad and fire button
    joy() {
      let bits = state.fire.size ? FIRE : 0;
      for (const v of state.pad.values()) bits |= v;
      return bits;
    },
    releaseAll() { state.keys.clear(); state.pad.clear(); state.fire.clear(); showPad(); fire.classList.remove('down'); },
  };
}
