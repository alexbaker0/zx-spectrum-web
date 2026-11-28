import { Spectrum, SCREEN_W, SCREEN_H } from './spectrum.js';
import { loadFile } from './loaders.js';
import { saveGame, listGames, getGame, deleteGame, markPlayed } from './library.js';
import { initTouch } from './touch.js';

const spec = new Spectrum();
const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const ctx = canvas.getContext('2d');
canvas.width = SCREEN_W;
canvas.height = SCREEN_H;
const image = ctx.createImageData(SCREEN_W, SCREEN_H);
const pixels = new Uint32Array(image.data.buffer);

let paused = false;
// Joystick type: which interface the arrow keys, touch pad and gamepad drive.
//   both     Kempston and Sinclair Interface 2 at once (works for most games)
//   kempston Kempston interface (port $1F)
//   sinclair Sinclair Interface 2, port 1: keys 6 left, 7 right, 8 down, 9 up, 0 fire
//   cursor   Cursor/Protek: keys 5 left, 6 down, 7 up, 8 right, 0 fire
//   off      Arrow keys are BASIC cursor keys (CAPS + 5-8)
let joyType = 'both';
try { joyType = localStorage.getItem('zxweb.joy') || 'both'; } catch { /* ignore */ }
let soundOn = true;

// ---------------- status ----------------
function status(msg, isError = false) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
}
function updateRomLabel() {
  $('romState').textContent = spec.hasRealRom
    ? 'Sinclair 48K ROM (© 1982 Sinclair Research, distributed with permission of Amstrad)'
    : 'Built-in stub ROM: runs snapshots, no BASIC';
}

// ---------------- ROM selection ----------------
// realRom is the user's saved ROM if any, otherwise the one shipped at roms/48.rom.
const ROM_KEY = 'zxweb.rom';
function toB64(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
function fromB64(str) { const s = atob(str); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; }
let realRom = null, bundledRom = null;
const romSelect = $('romSelect');

function refreshRomOptions() {
  const opt = romSelect.querySelector('option[value="basic"]');
  opt.disabled = !realRom;
  opt.textContent = realRom ? '48K BASIC' : '48K BASIC (no ROM)';
  if (!realRom) romSelect.value = 'stub';
}

// Boot the machine with the chosen ROM.
function applyRomChoice() {
  const basic = romSelect.value === 'basic' && realRom;
  spec.setRom(basic ? realRom : null);
  spec.reset();
  updateRomLabel();
  $('overlay').hidden = !!basic;
  status(basic ? 'Booted 48K BASIC' : 'Stub ROM: open a snapshot to play');
}

romSelect.addEventListener('change', () => { applyRomChoice(); canvas.focus(); });

try {
  const saved = localStorage.getItem(ROM_KEY);
  if (saved) realRom = fromB64(saved);
} catch { /* storage unavailable */ }
refreshRomOptions();
if (realRom) { romSelect.value = 'basic'; applyRomChoice(); } else updateRomLabel();

fetch('roms/48.rom').then((r) => (r.ok ? r.arrayBuffer() : null)).then((buf) => {
  if (!buf || buf.byteLength !== 16384) return;
  bundledRom = new Uint8Array(buf);
  if (!realRom) {
    realRom = bundledRom;
    refreshRomOptions();
    romSelect.value = 'basic';
    applyRomChoice();
  }
}).catch(() => { /* no bundled ROM */ });

// ---------------- file loading ----------------
async function handleFile(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await runBytes(file.name, bytes, true);
  } catch (e) {
    status(e.message, true);
  }
}

// Load a file's bytes into the machine. remember = add it to "My games".
async function runBytes(name, bytes, remember) {
  try {
    const kind = loadFile(spec, name, bytes);
    if (kind === 'rom') {
      if (bytes.length !== 16384) throw new Error('A 48K ROM image must be exactly 16384 bytes');
      try { localStorage.setItem(ROM_KEY, toB64(bytes)); } catch { /* ignore */ }
      realRom = bytes;
      refreshRomOptions();
      romSelect.value = 'basic';
      applyRomChoice();
      status(`ROM loaded from ${name}. It will be remembered in this browser.`);
      return;
    }
    if (kind === 'tape') {
      status(`Tape ${name} inserted. Typing LOAD "" for you…`);
      autoTypeLoad();
    } else {
      status(`Running ${name}`);
    }
    $('overlay').hidden = true;
    paused = false;
    $('pauseBtn').textContent = 'Pause';
    spec.releaseAllKeys();
    touch.releaseAll();
    canvas.focus();
    try {
      if (remember) await saveGame(name, bytes); else await markPlayed(name);
      renderShelf();
    } catch { /* storage unavailable */ }
  } catch (e) {
    status(e.message, true);
  }
}

// ---------------- My games shelf ----------------
async function renderShelf() {
  const list = $('shelfList');
  let games = [];
  try { games = await listGames(); } catch { /* no IndexedDB */ }
  list.replaceChildren();
  $('shelfEmpty').hidden = games.length > 0;
  for (const g of games) {
    const item = document.createElement('div');
    item.className = 'game';
    const play = document.createElement('button');
    play.className = 'play';
    play.textContent = g.name.replace(/\.[^.]+$/, '');
    play.title = `Play ${g.name}`;
    play.addEventListener('click', async () => {
      const rec = await getGame(g.name);
      if (rec) runBytes(rec.name, new Uint8Array(rec.bytes), false);
    });
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = `Remove ${g.name} from this device`;
    del.setAttribute('aria-label', `Remove ${g.name}`);
    del.addEventListener('click', async () => {
      if (!confirm(`Remove ${g.name} from My games?`)) return;
      await deleteGame(g.name);
      renderShelf();
    });
    item.append(play, del);
    list.append(item);
  }
}
renderShelf();

$('fileInput').addEventListener('change', (e) => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ''; });
$('openBtn').addEventListener('click', () => $('fileInput').click());
$('overlay').addEventListener('click', () => $('fileInput').click());

document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const f = e.dataTransfer.files[0];
  if (f) handleFile(f);
});

$('resetBtn').addEventListener('click', () => {
  spec.reset();
  if (spec.tape) spec.tape.pos = 0;
  status('Reset');
  canvas.focus();
});
$('pauseBtn').addEventListener('click', () => {
  paused = !paused;
  $('pauseBtn').textContent = paused ? 'Resume' : 'Pause';
  status(paused ? 'Paused' : 'Running');
});
$('clearRomBtn').addEventListener('click', () => {
  try { localStorage.removeItem(ROM_KEY); } catch { /* ignore */ }
  realRom = bundledRom;
  refreshRomOptions();
  applyRomChoice();
  status(bundledRom ? 'Forgot your saved ROM; using the bundled 48K ROM' : 'Forgot saved ROM; using the built-in stub ROM');
});
const joySelect = $('joySelect');
joySelect.value = joyType;
if (joySelect.value !== joyType) { joyType = 'both'; joySelect.value = 'both'; }
joySelect.addEventListener('change', () => {
  joyType = joySelect.value;
  try { localStorage.setItem('zxweb.joy', joyType); } catch { /* ignore */ }
  pressed.clear();
  refreshInput();
  canvas.focus();
});
$('soundToggle').addEventListener('change', (e) => { soundOn = e.target.checked; if (soundOn) startAudio(); });
$('scaleSelect').addEventListener('change', (e) => { document.documentElement.style.setProperty('--scale', e.target.value); });

// ---------------- keyboard ----------------
// Spectrum matrix: [row, bit]
const CAPS = [0, 0], SYM = [7, 1];
const KEYMAP = {
  ShiftLeft: [CAPS], ShiftRight: [CAPS],
  KeyZ: [[0, 1]], KeyX: [[0, 2]], KeyC: [[0, 3]], KeyV: [[0, 4]],
  KeyA: [[1, 0]], KeyS: [[1, 1]], KeyD: [[1, 2]], KeyF: [[1, 3]], KeyG: [[1, 4]],
  KeyQ: [[2, 0]], KeyW: [[2, 1]], KeyE: [[2, 2]], KeyR: [[2, 3]], KeyT: [[2, 4]],
  Digit1: [[3, 0]], Digit2: [[3, 1]], Digit3: [[3, 2]], Digit4: [[3, 3]], Digit5: [[3, 4]],
  Digit0: [[4, 0]], Digit9: [[4, 1]], Digit8: [[4, 2]], Digit7: [[4, 3]], Digit6: [[4, 4]],
  KeyP: [[5, 0]], KeyO: [[5, 1]], KeyI: [[5, 2]], KeyU: [[5, 3]], KeyY: [[5, 4]],
  Enter: [[6, 0]], NumpadEnter: [[6, 0]], KeyL: [[6, 1]], KeyK: [[6, 2]], KeyJ: [[6, 3]], KeyH: [[6, 4]],
  Space: [[7, 0]], ControlLeft: [SYM], ControlRight: [SYM], AltLeft: [SYM],
  KeyM: [[7, 2]], KeyN: [[7, 3]], KeyB: [[7, 4]],
  // Convenience combinations
  Backspace: [CAPS, [4, 0]],
  Comma: [SYM, [7, 3]], Period: [SYM, [7, 2]], Quote: [SYM, [5, 0]],
  Minus: [SYM, [6, 3]], Equal: [SYM, [6, 1]], Semicolon: [SYM, [5, 1]], Slash: [SYM, [0, 4]],
};
const CURSOR_KEYS = {
  ArrowLeft: [CAPS, [3, 4]], ArrowDown: [CAPS, [4, 4]], ArrowUp: [CAPS, [4, 3]], ArrowRight: [CAPS, [4, 2]],
};
// Kempston bits: right 1, left 2, down 4, up 8, fire 16
const JOY_KEYS = { ArrowRight: 1, ArrowLeft: 2, ArrowDown: 4, ArrowUp: 8, Tab: 16, Numpad0: 16 };

const pressed = new Set();
const touch = initTouch($('touch'), () => { startAudio(); refreshInput(); });
const touchToggle = $('touchToggle');
function setTouchVisible(on) {
  $('touch').hidden = !on;
  touchToggle.checked = on;
  try { localStorage.setItem('zxweb.touch', on ? '1' : '0'); } catch { /* ignore */ }
}
{
  let pref = null;
  try { pref = localStorage.getItem('zxweb.touch'); } catch { /* ignore */ }
  setTouchVisible(pref === null ? matchMedia('(pointer: coarse)').matches : pref === '1');
}
touchToggle.addEventListener('change', (e) => setTouchVisible(e.target.checked));
let gamepadBits = 0;
let autoKeys = []; // injected key matrix entries from the auto-typer

// Joystick bits (Kempston layout): right 1, left 2, down 4, up 8, fire 16
const SINCLAIR_KEYS = [[1, [4, 3]], [2, [4, 4]], [4, [4, 2]], [8, [4, 1]], [16, [4, 0]]];
const CURSOR_JOY_KEYS = [[1, [4, 2]], [2, [3, 4]], [4, [4, 4]], [8, [4, 3]], [16, [4, 0]]];
const BASIC_CURSOR = [[1, [CAPS, [4, 2]]], [2, [CAPS, [3, 4]]], [4, [CAPS, [4, 4]]], [8, [CAPS, [4, 3]]], [16, [[4, 0]]]];

function refreshInput() {
  spec.keyRows.fill(0x1f);
  const apply = (list) => { for (const [row, bit] of list) spec.keyRows[row] &= ~(1 << bit); };
  let joy = gamepadBits | touch.joy();
  for (const code of pressed) {
    if (joyType !== 'off' && JOY_KEYS[code] !== undefined) { joy |= JOY_KEYS[code]; continue; }
    const k = KEYMAP[code] || CURSOR_KEYS[code];
    if (k) apply(k);
  }
  apply(autoKeys);
  apply(touch.keys());
  spec.kempston = (joyType === 'both' || joyType === 'kempston') ? joy : 0;
  if (joyType === 'both' || joyType === 'sinclair') {
    for (const [bit, key] of SINCLAIR_KEYS) if (joy & bit) apply([key]);
  } else if (joyType === 'cursor') {
    for (const [bit, key] of CURSOR_JOY_KEYS) if (joy & bit) apply([key]);
  } else if (joyType === 'off') {
    for (const [bit, keys] of BASIC_CURSOR) if (joy & bit) apply(keys);
  }
}

function isOurKey(code) {
  return KEYMAP[code] || CURSOR_KEYS[code] || (joyType !== 'off' && JOY_KEYS[code] !== undefined);
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT' || e.metaKey) return;
  startAudio();
  if (!isOurKey(e.code)) return;
  e.preventDefault();
  pressed.add(e.code);
  refreshInput();
});
window.addEventListener('keyup', (e) => {
  if (!pressed.has(e.code)) return;
  e.preventDefault();
  pressed.delete(e.code);
  refreshInput();
});
window.addEventListener('blur', () => { pressed.clear(); refreshInput(); });

function pollGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let bits = 0;
  for (const gp of pads) {
    if (!gp) continue;
    const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
    const btn = (i) => gp.buttons[i] && gp.buttons[i].pressed;
    if (ax > 0.5 || btn(15)) bits |= 1;
    if (ax < -0.5 || btn(14)) bits |= 2;
    if (ay > 0.5 || btn(13)) bits |= 4;
    if (ay < -0.5 || btn(12)) bits |= 8;
    if (btn(0) || btn(1) || btn(2) || btn(3)) bits |= 16;
  }
  if (bits !== gamepadBits) { gamepadBits = bits; refreshInput(); }
}

// Types LOAD "" ENTER once the ROM has booted (48K keyword entry: J = LOAD, SYM+P = ").
const STEP_FRAMES = 4;
let autoScript = null;
function autoTypeLoad() {
  const J = [[6, 3]], QUOTE = [SYM, [5, 0]], ENTER = [[6, 0]];
  const seq = [J, [], QUOTE, [], QUOTE, [], ENTER, []];
  autoScript = { wait: 150, steps: seq.map((keys) => ({ keys, frames: STEP_FRAMES })) };
}
function runAutoScript() {
  if (!autoScript) return;
  if (autoScript.wait > 0) { autoScript.wait--; return; }
  const step = autoScript.steps[0];
  if (!step) { autoScript = null; autoKeys = []; refreshInput(); status('Loading from tape…'); return; }
  if (step.frames === STEP_FRAMES) { autoKeys = step.keys; refreshInput(); }
  if (--step.frames <= 0) autoScript.steps.shift();
}

// ---------------- audio ----------------
let audioCtx = null, audioNode = null, samplesPerFrame = 882, sampleBuf = null;
const WORKLET = `
class BeeperProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(32768); this.r = 0; this.w = 0; this.last = 0;
    this.port.onmessage = (e) => {
      const d = e.data, mask = 32767;
      for (let i = 0; i < d.length; i++) { this.buf[this.w] = d[i]; this.w = (this.w + 1) & mask; }
      const fill = (this.w - this.r) & mask;
      if (fill > 8192) this.r = (this.w - 4096) & mask; // drop if we fall too far behind
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0], mask = 32767;
    for (let i = 0; i < out.length; i++) {
      if (this.r !== this.w) { this.last = this.buf[this.r]; this.r = (this.r + 1) & mask; }
      else this.last *= 0.995;
      out[i] = this.last;
    }
    return true;
  }
}
registerProcessor('beeper', BeeperProcessor);
`;
async function startAudio() {
  if (!soundOn) return;
  if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume(); return; }
  try {
    audioCtx = new AudioContext();
    samplesPerFrame = Math.round(audioCtx.sampleRate / 50);
    sampleBuf = new Float32Array(samplesPerFrame);
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await audioCtx.audioWorklet.addModule(url);
    audioNode = new AudioWorkletNode(audioCtx, 'beeper');
    const gain = audioCtx.createGain();
    gain.gain.value = 0.5;
    audioNode.connect(gain).connect(audioCtx.destination);
  } catch (e) {
    console.warn('Audio unavailable', e);
    audioCtx = null;
  }
}
function pushAudio() {
  if (!audioNode || !soundOn || audioCtx.state !== 'running') return;
  spec.beeperSamples(sampleBuf, samplesPerFrame);
  audioNode.port.postMessage(sampleBuf);
}
document.addEventListener('pointerdown', startAudio);

// ---------------- main loop ----------------
const FRAME_MS = 20;
let last = performance.now(), acc = 0;
function tick(now) {
  acc += now - last;
  last = now;
  if (acc > 100) acc = 100; // don't try to catch up after a stall
  let ran = false;
  if (!paused) {
    pollGamepad();
    while (acc >= FRAME_MS) {
      runAutoScript();
      spec.runFrame();
      pushAudio();
      acc -= FRAME_MS;
      ran = true;
    }
  } else acc = 0;
  if (ran) {
    spec.render(pixels);
    ctx.putImageData(image, 0, 0);
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// For debugging / automated tests
window.zx = { spec, loadBytes: (name, bytes) => loadFile(spec, name, bytes) };
