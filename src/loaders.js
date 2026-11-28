// Snapshot and tape loaders: .sna (48K), .z80 (v1/v2/v3, 48K), .tap

export function loadFile(spec, name, bytes) {
  const ext = name.toLowerCase().split('.').pop();
  switch (ext) {
    case 'sna': return loadSNA(spec, bytes);
    case 'z80': return loadZ80(spec, bytes);
    case 'tap': return loadTAP(spec, bytes);
    case 'rom': spec.setRom(bytes); spec.reset(); return 'rom';
    default: throw new Error(`Unsupported file type ".${ext}". Use .z80, .sna, .tap or .rom`);
  }
}

function w(b, o) { return b[o] | (b[o + 1] << 8); }

export function loadSNA(spec, b) {
  if (b.length !== 49179) throw new Error('Only 48K .sna snapshots are supported');
  spec.tape = null;
  spec.reset();
  const cpu = spec.cpu;
  cpu.i = b[0];
  cpu.l_ = b[1]; cpu.h_ = b[2]; cpu.e_ = b[3]; cpu.d_ = b[4];
  cpu.c_ = b[5]; cpu.b_ = b[6]; cpu.f_ = b[7]; cpu.a_ = b[8];
  cpu.hl = w(b, 9); cpu.de = w(b, 11); cpu.bc = w(b, 13);
  cpu.iy = w(b, 15); cpu.ix = w(b, 17);
  cpu.iff1 = cpu.iff2 = (b[19] & 4) ? 1 : 0;
  cpu.rReg = b[20];
  cpu.af = w(b, 21);
  cpu.sp = w(b, 23);
  cpu.im = b[25] & 3;
  spec.border = b[26] & 7;
  spec.memory.set(b.subarray(27, 27 + 49152), 0x4000);
  cpu.pc = cpu.pop(); // RETN
  cpu.halted = false;
  return 'snapshot';
}

function decompressZ80(src, start, end, dest, destOff, maxLen) {
  let i = start, o = destOff;
  const limit = destOff + maxLen;
  while (i < end && o < limit) {
    if (src[i] === 0xed && src[i + 1] === 0xed && i + 3 < end) {
      const count = src[i + 2], val = src[i + 3];
      for (let k = 0; k < count && o < limit; k++) dest[o++] = val;
      i += 4;
    } else if (src[i] === 0x00 && src[i + 1] === 0xed && src[i + 2] === 0xed && src[i + 3] === 0x00) {
      break; // v1 end marker
    } else {
      dest[o++] = src[i++];
    }
  }
}

export function loadZ80(spec, b) {
  spec.tape = null;
  spec.reset();
  const cpu = spec.cpu;
  cpu.a = b[0]; cpu.f = b[1];
  cpu.bc = w(b, 2); cpu.hl = w(b, 4);
  let pc = w(b, 6);
  cpu.sp = w(b, 8);
  cpu.i = b[10];
  let flags = b[12]; if (flags === 255) flags = 1;
  cpu.rReg = (b[11] & 0x7f) | ((flags & 1) << 7);
  spec.border = (flags >> 1) & 7;
  cpu.de = w(b, 13);
  cpu.c_ = b[15]; cpu.b_ = b[16]; cpu.e_ = b[17]; cpu.d_ = b[18];
  cpu.l_ = b[19]; cpu.h_ = b[20]; cpu.a_ = b[21]; cpu.f_ = b[22];
  cpu.iy = w(b, 23); cpu.ix = w(b, 25);
  cpu.iff1 = b[27] ? 1 : 0; cpu.iff2 = b[28] ? 1 : 0;
  cpu.im = b[29] & 3;
  const mem = spec.memory;

  if (pc !== 0) {
    // Version 1: single 48K block
    if (flags & 0x20) decompressZ80(b, 30, b.length, mem, 0x4000, 49152);
    else mem.set(b.subarray(30, 30 + 49152), 0x4000);
  } else {
    const extLen = w(b, 30);
    pc = w(b, 32);
    const hw = b[34];
    const v3 = extLen >= 54;
    const is48 = v3 ? (hw === 0 || hw === 1 || hw === 3) : (hw === 0 || hw === 1);
    if (!is48) throw new Error('This .z80 is for a 128K machine; only 48K snapshots are supported');
    let o = 32 + extLen;
    const pageAddr = { 8: 0x4000, 4: 0x8000, 5: 0xc000 };
    while (o + 3 <= b.length) {
      const len = w(b, o), page = b[o + 2];
      o += 3;
      const addr = pageAddr[page];
      const dataLen = len === 0xffff ? 16384 : len;
      if (addr !== undefined) {
        if (len === 0xffff) mem.set(b.subarray(o, o + 16384), addr);
        else decompressZ80(b, o, o + len, mem, addr, 16384);
      }
      o += dataLen;
    }
  }
  cpu.pc = pc;
  cpu.halted = false;
  return 'snapshot';
}

export function parseTAP(b) {
  const blocks = [];
  let o = 0;
  while (o + 2 <= b.length) {
    const len = w(b, o);
    o += 2;
    blocks.push(b.slice(o, o + len));
    o += len;
  }
  return blocks;
}

export function loadTAP(spec, b) {
  if (!spec.hasRealRom) {
    throw new Error('Loading .tap files needs the 48K BASIC ROM. Choose "48K BASIC" in the ROM menu first, or load a .z80/.sna snapshot instead.');
  }
  spec.reset();
  spec.tape = { blocks: parseTAP(b), pos: 0 };
  return 'tape';
}
