// ZX Spectrum 48K machine: memory, ULA (video, keyboard, border, beeper),
// Kempston joystick and a tape-loading trap for the ROM's LD-BYTES routine.
import { Z80 } from './z80.js';
import { STUB_ROM } from './stubrom.js';

export const T_PER_LINE = 224;
export const LINES = 312;
export const T_PER_FRAME = T_PER_LINE * LINES; // 69888
const FIRST_SCREEN_LINE = 64;

// Visible area: 256x192 paper plus a 32-pixel border all round.
export const BORDER = 32;
export const SCREEN_W = 256 + BORDER * 2;
export const SCREEN_H = 192 + BORDER * 2;

// RGBA packed as little-endian ABGR for a Uint32Array view on ImageData.
function rgb(r, g, b) { return (0xff << 24) | (b << 16) | (g << 8) | r; }
const PALETTE = new Uint32Array([
  rgb(0, 0, 0), rgb(0, 0, 0xd7), rgb(0xd7, 0, 0), rgb(0xd7, 0, 0xd7),
  rgb(0, 0xd7, 0), rgb(0, 0xd7, 0xd7), rgb(0xd7, 0xd7, 0), rgb(0xd7, 0xd7, 0xd7),
  rgb(0, 0, 0), rgb(0, 0, 0xff), rgb(0xff, 0, 0), rgb(0xff, 0, 0xff),
  rgb(0, 0xff, 0), rgb(0, 0xff, 0xff), rgb(0xff, 0xff, 0), rgb(0xff, 0xff, 0xff),
]);

export class Spectrum {
  constructor() {
    this.memory = new Uint8Array(0x10000);
    this.rom = STUB_ROM;
    this.hasRealRom = false;
    this.keyRows = new Uint8Array(8).fill(0x1f); // active-low key matrix
    this.kempston = 0;
    this.border = 7;
    this.borderEvents = [];   // [tstate, colour]
    this.beeperEvents = [];   // [tstate, level]
    this.beeperLevel = 0;
    this.earBit = 0;
    this.frameCount = 0;
    this.tape = null;         // { blocks: [Uint8Array], pos }
    const self = this;
    const mem = this.memory;
    this.cpu = new Z80({
      read: (a) => mem[a],
      write: (a, v) => { if (a >= 0x4000) mem[a] = v; },
      in: (port) => self.portIn(port),
      out: (port, v) => self.portOut(port, v),
    });
    this.reset();
  }

  setRom(bytes) {
    if (bytes) {
      this.rom = new Uint8Array(16384);
      this.rom.set(bytes.subarray(0, 16384));
      this.hasRealRom = true;
    } else {
      this.rom = STUB_ROM;
      this.hasRealRom = false;
    }
    this.memory.set(this.rom, 0);
  }

  reset() {
    this.memory.fill(0);
    this.memory.set(this.rom, 0);
    this.cpu.reset();
    this.border = 7;
    this.borderEvents = [];
    this.beeperEvents = [];
    if (!this.hasRealRom) this.bootStub();
  }

  // Without a real ROM there is no BASIC: show a blank screen and idle.
  bootStub() {
    const m = this.memory;
    m.fill(0, 0x4000, 0x5800);
    m.fill(0x38, 0x5800, 0x5b00); // white paper, black ink
    this.cpu.sp = 0xff00;
    this.cpu.pc = 0x0000;
  }

  portIn(port) {
    if ((port & 1) === 0) {
      // ULA: keyboard half-rows selected by low bits of the high byte
      const hi = port >> 8;
      let v = 0x1f;
      for (let row = 0; row < 8; row++) {
        if ((hi & (1 << row)) === 0) v &= this.keyRows[row];
      }
      return v | 0xa0 | (this.earBit ? 0x40 : 0);
    }
    if ((port & 0xff) === 0x1f) return this.kempston;
    return 0xff;
  }

  portOut(port, v) {
    if ((port & 1) === 0) {
      const t = this.cpu.tstates;
      const border = v & 7;
      if (border !== this.border) {
        this.border = border;
        this.borderEvents.push(t, border);
      }
      const level = (v >> 4) & 1;
      this.earBit = level;
      if (level !== this.beeperLevel) {
        this.beeperLevel = level;
        this.beeperEvents.push(t, level);
      }
    }
  }

  // Tape trap: the ROM's LD-BYTES routine at 0x0556.
  // Entry: A = flag byte, DE = length, IX = address, carry set = LOAD (else VERIFY).
  tapeTrap() {
    const cpu = this.cpu;
    const tape = this.tape;
    if (!tape || tape.pos >= tape.blocks.length) return false;
    const block = tape.blocks[tape.pos++];
    const flag = cpu.a;
    const isLoad = cpu.f & 1;
    let ok = block.length > 0 && block[0] === flag;
    if (ok && isLoad) {
      const len = cpu.de;
      const avail = block.length - 2; // exclude flag and checksum
      const n = Math.min(len, Math.max(0, avail));
      for (let i = 0; i < n; i++) {
        const addr = (cpu.ix + i) & 0xffff;
        if (addr >= 0x4000) this.memory[addr] = block[i + 1];
      }
      cpu.ix = (cpu.ix + n) & 0xffff;
      cpu.de = (len - n) & 0xffff;
      ok = n === len;
    }
    // Return to caller with carry set on success
    cpu.f = ok ? (cpu.f | 1) : (cpu.f & ~1);
    cpu.pc = cpu.pop();
    return true;
  }

  runFrame() {
    const cpu = this.cpu;
    this.borderEvents.length = 0;
    this.beeperEvents.length = 0;
    this.frameStartBorder = this.border;
    this.frameStartBeeper = this.beeperLevel;
    cpu.interrupt();
    const trap = this.hasRealRom && this.tape;
    while (cpu.tstates < T_PER_FRAME) {
      if (trap && cpu.pc === 0x0556) { this.tapeTrap(); cpu.tstates += 100; continue; }
      cpu.step();
    }
    cpu.tstates -= T_PER_FRAME;
    this.frameCount++;
  }

  // Render current frame into a Uint32Array of SCREEN_W * SCREEN_H pixels.
  render(out) {
    const mem = this.memory;
    const flash = (this.frameCount >> 4) & 1;
    // Border, one colour per scanline taken at the start of the line.
    const ev = this.borderEvents;
    let ei = 0;
    let colour = this.frameStartBorder;
    for (let y = 0; y < SCREEN_H; y++) {
      const t = (FIRST_SCREEN_LINE - BORDER + y) * T_PER_LINE;
      while (ei < ev.length && ev[ei] <= t) { colour = ev[ei + 1]; ei += 2; }
      const c = PALETTE[colour];
      const row = y * SCREEN_W;
      if (y < BORDER || y >= BORDER + 192) {
        out.fill(c, row, row + SCREEN_W);
      } else {
        out.fill(c, row, row + BORDER);
        out.fill(c, row + BORDER + 256, row + SCREEN_W);
      }
    }
    // Paper
    for (let y = 0; y < 192; y++) {
      const pixBase = 0x4000 | ((y & 0xc0) << 5) | ((y & 7) << 8) | ((y & 0x38) << 2);
      const attrBase = 0x5800 + ((y >> 3) << 5);
      let o = (y + BORDER) * SCREEN_W + BORDER;
      for (let x = 0; x < 32; x++) {
        let bits = mem[pixBase + x];
        const attr = mem[attrBase + x];
        const bright = (attr & 0x40) >> 3;
        let ink = PALETTE[(attr & 7) | bright];
        let paper = PALETTE[((attr >> 3) & 7) | bright];
        if ((attr & 0x80) && flash) { const t = ink; ink = paper; paper = t; }
        for (let b = 0x80; b; b >>= 1) out[o++] = (bits & b) ? ink : paper;
      }
    }
  }

  // Produce `count` audio samples covering the last frame (box-filtered).
  beeperSamples(out, count) {
    const ev = this.beeperEvents;
    let level = this.frameStartBeeper;
    let ei = 0;
    const tPerSample = T_PER_FRAME / count;
    let t0 = 0;
    for (let i = 0; i < count; i++) {
      const t1 = t0 + tPerSample;
      let acc = 0, t = t0;
      while (ei < ev.length && ev[ei] < t1) {
        acc += level * (ev[ei] - t);
        t = ev[ei]; level = ev[ei + 1]; ei += 2;
      }
      acc += level * (t1 - t);
      out[i] = (acc / tPerSample) * 0.5 - 0.25;
      t0 = t1;
    }
  }

  // ---------- keyboard ----------
  // Matrix positions: [row, bit]
  setKey(row, bit, down) {
    if (down) this.keyRows[row] &= ~(1 << bit);
    else this.keyRows[row] |= (1 << bit);
  }
  releaseAllKeys() { this.keyRows.fill(0x1f); this.kempston = 0; }
}
