// Z80 CPU core.
// Documented instruction set plus the commonly used undocumented behaviour
// (IXh/IXl/IYh/IYl registers, SLL, DDCB register copies, X/Y flag bits).

const FC = 0x01, FN = 0x02, FPV = 0x04, FX = 0x08, FH = 0x10, FY = 0x20, FZ = 0x40, FS = 0x80;

const sz53 = new Uint8Array(256);
const sz53p = new Uint8Array(256);
const parityTab = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  sz53[i] = (i & (FS | FX | FY)) | (i === 0 ? FZ : 0);
  let p = i, bits = 0;
  while (p) { bits += p & 1; p >>= 1; }
  parityTab[i] = (bits & 1) ? 0 : FPV;
  sz53p[i] = sz53[i] | parityTab[i];
}

export class Z80 {
  // bus: { read(addr), write(addr, v), in(port), out(port, v) }
  constructor(bus) {
    this.bus = bus;
    this.reset();
  }

  reset() {
    this.a = 0xff; this.f = 0xff;
    this.b = this.c = this.d = this.e = this.h = this.l = 0;
    this.a_ = this.f_ = this.b_ = this.c_ = this.d_ = this.e_ = this.h_ = this.l_ = 0;
    this.ix = this.iy = 0xffff;
    this.sp = 0xffff;
    this.pc = 0;
    this.i = 0; this.r = 0; this.r7 = 0;
    this.iff1 = 0; this.iff2 = 0; this.im = 0;
    this.halted = false;
    this.eiDelay = false;
    this.tstates = 0;
    this.idx = 0; // 0 = HL, 1 = IX, 2 = IY (active index prefix)
  }

  // ---------- register helpers ----------
  get bc() { return (this.b << 8) | this.c; }
  set bc(v) { this.b = (v >> 8) & 0xff; this.c = v & 0xff; }
  get de() { return (this.d << 8) | this.e; }
  set de(v) { this.d = (v >> 8) & 0xff; this.e = v & 0xff; }
  get hl() { return (this.h << 8) | this.l; }
  set hl(v) { this.h = (v >> 8) & 0xff; this.l = v & 0xff; }
  get af() { return (this.a << 8) | this.f; }
  set af(v) { this.a = (v >> 8) & 0xff; this.f = v & 0xff; }
  get rReg() { return (this.r & 0x7f) | this.r7; }
  set rReg(v) { this.r = v & 0x7f; this.r7 = v & 0x80; }

  incR() { this.r = (this.r + 1) & 0x7f; }

  read16(addr) { return this.bus.read(addr) | (this.bus.read((addr + 1) & 0xffff) << 8); }
  write16(addr, v) { this.bus.write(addr, v & 0xff); this.bus.write((addr + 1) & 0xffff, (v >> 8) & 0xff); }

  fetch() { const v = this.bus.read(this.pc); this.pc = (this.pc + 1) & 0xffff; return v; }
  fetch16() { const lo = this.fetch(); return lo | (this.fetch() << 8); }
  fetchD() { const d = this.fetch(); return d < 128 ? d : d - 256; }

  push(v) {
    this.sp = (this.sp - 1) & 0xffff; this.bus.write(this.sp, (v >> 8) & 0xff);
    this.sp = (this.sp - 1) & 0xffff; this.bus.write(this.sp, v & 0xff);
  }
  pop() {
    const lo = this.bus.read(this.sp); this.sp = (this.sp + 1) & 0xffff;
    const hi = this.bus.read(this.sp); this.sp = (this.sp + 1) & 0xffff;
    return lo | (hi << 8);
  }

  // HL / IX / IY depending on prefix
  getHLx() { return this.idx === 0 ? this.hl : this.idx === 1 ? this.ix : this.iy; }
  setHLx(v) {
    v &= 0xffff;
    if (this.idx === 0) this.hl = v; else if (this.idx === 1) this.ix = v; else this.iy = v;
  }

  // 8-bit register by index (0..7 except 6), honouring IXh/IXl for 4/5
  getR(n) {
    switch (n) {
      case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return this.idx === 0 ? this.h : (this.getHLx() >> 8);
      case 5: return this.idx === 0 ? this.l : (this.getHLx() & 0xff);
      case 7: return this.a;
    }
    return 0;
  }
  setR(n, v) {
    switch (n) {
      case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: if (this.idx === 0) this.h = v; else this.setHLx((this.getHLx() & 0xff) | (v << 8)); break;
      case 5: if (this.idx === 0) this.l = v; else this.setHLx((this.getHLx() & 0xff00) | v); break;
      case 7: this.a = v; break;
    }
  }
  // Plain register access (used when the other operand is (IX+d))
  getRPlain(n) { const s = this.idx; this.idx = 0; const v = this.getR(n); this.idx = s; return v; }
  setRPlain(n, v) { const s = this.idx; this.idx = 0; this.setR(n, v); this.idx = s; }

  // Address of the (HL)/(IX+d)/(IY+d) operand. Consumes displacement byte.
  memAddr() {
    if (this.idx === 0) return this.hl;
    const d = this.fetchD();
    this.tstates += 8; // displacement fetch (3) + internal (5)
    return (this.getHLx() + d) & 0xffff;
  }

  getRP(p) { // rp table: BC DE HL SP
    switch (p) { case 0: return this.bc; case 1: return this.de; case 2: return this.getHLx(); default: return this.sp; }
  }
  setRP(p, v) {
    v &= 0xffff;
    switch (p) { case 0: this.bc = v; break; case 1: this.de = v; break; case 2: this.setHLx(v); break; default: this.sp = v; }
  }
  getRP2(p) { return p === 3 ? this.af : this.getRP(p); }
  setRP2(p, v) { if (p === 3) this.af = v & 0xffff; else this.setRP(p, v); }

  cond(y) {
    const f = this.f;
    switch (y) {
      case 0: return !(f & FZ); case 1: return !!(f & FZ);
      case 2: return !(f & FC); case 3: return !!(f & FC);
      case 4: return !(f & FPV); case 5: return !!(f & FPV);
      case 6: return !(f & FS); default: return !!(f & FS);
    }
  }

  // ---------- ALU ----------
  alu(op, v) {
    const a = this.a;
    let r;
    switch (op) {
      case 0: // ADD
        r = a + v;
        this.f = sz53[r & 0xff] | ((a ^ v ^ r) & FH) | (((a ^ ~v) & (a ^ r) & 0x80) >> 5) | (r >> 8);
        this.a = r & 0xff; break;
      case 1: // ADC
        r = a + v + (this.f & FC);
        this.f = sz53[r & 0xff] | ((a ^ v ^ r) & FH) | (((a ^ ~v) & (a ^ r) & 0x80) >> 5) | (r >> 8);
        this.a = r & 0xff; break;
      case 2: // SUB
        r = a - v;
        this.f = sz53[r & 0xff] | FN | ((a ^ v ^ r) & FH) | (((a ^ v) & (a ^ r) & 0x80) >> 5) | ((r >> 8) & FC);
        this.a = r & 0xff; break;
      case 3: // SBC
        r = a - v - (this.f & FC);
        this.f = sz53[r & 0xff] | FN | ((a ^ v ^ r) & FH) | (((a ^ v) & (a ^ r) & 0x80) >> 5) | ((r >> 8) & FC);
        this.a = r & 0xff; break;
      case 4: this.a = a & v; this.f = sz53p[this.a] | FH; break;
      case 5: this.a = (a ^ v) & 0xff; this.f = sz53p[this.a]; break;
      case 6: this.a = (a | v) & 0xff; this.f = sz53p[this.a]; break;
      case 7: // CP
        r = a - v;
        this.f = (sz53[r & 0xff] & ~(FX | FY)) | (v & (FX | FY)) | FN | ((a ^ v ^ r) & FH) |
          (((a ^ v) & (a ^ r) & 0x80) >> 5) | ((r >> 8) & FC);
        break;
    }
  }

  inc8(v) {
    const r = (v + 1) & 0xff;
    this.f = (this.f & FC) | (r === 0x80 ? FPV : 0) | ((r & 0x0f) === 0 ? FH : 0) | sz53[r];
    return r;
  }
  dec8(v) {
    const r = (v - 1) & 0xff;
    this.f = (this.f & FC) | FN | (v === 0x80 ? FPV : 0) | ((v & 0x0f) === 0 ? FH : 0) | sz53[r];
    return r;
  }

  add16(a, b) {
    const r = a + b;
    this.f = (this.f & (FS | FZ | FPV)) | ((r >> 16) & FC) | (((a ^ b ^ r) >> 8) & FH) | ((r >> 8) & (FX | FY));
    return r & 0xffff;
  }
  adc16(a, b) {
    const r = a + b + (this.f & FC);
    this.f = ((r >> 16) & FC) | (((a ^ b ^ r) >> 8) & FH) | ((((a ^ ~b) & (a ^ r)) >> 13) & FPV) |
      ((r >> 8) & (FS | FX | FY)) | ((r & 0xffff) === 0 ? FZ : 0);
    return r & 0xffff;
  }
  sbc16(a, b) {
    const r = a - b - (this.f & FC);
    this.f = FN | ((r >> 16) & FC) | (((a ^ b ^ r) >> 8) & FH) | ((((a ^ b) & (a ^ r)) >> 13) & FPV) |
      ((r >> 8) & (FS | FX | FY)) | ((r & 0xffff) === 0 ? FZ : 0);
    return r & 0xffff;
  }

  rot(op, v) {
    let r, c;
    switch (op) {
      case 0: c = v >> 7; r = ((v << 1) | c) & 0xff; break;            // RLC
      case 1: c = v & 1; r = (v >> 1) | (c << 7); break;               // RRC
      case 2: c = v >> 7; r = ((v << 1) | (this.f & FC)) & 0xff; break; // RL
      case 3: c = v & 1; r = (v >> 1) | ((this.f & FC) << 7); break;   // RR
      case 4: c = v >> 7; r = (v << 1) & 0xff; break;                  // SLA
      case 5: c = v & 1; r = (v >> 1) | (v & 0x80); break;             // SRA
      case 6: c = v >> 7; r = ((v << 1) | 1) & 0xff; break;            // SLL
      default: c = v & 1; r = v >> 1; break;                           // SRL
    }
    this.f = sz53p[r] | c;
    return r;
  }

  bit(b, v, xy) {
    this.f = (this.f & FC) | FH | (xy & (FX | FY)) |
      ((v & (1 << b)) ? (b === 7 ? FS : 0) : (FZ | FPV));
  }

  // ---------- interrupts ----------
  interrupt() {
    if (!this.iff1 || this.eiDelay) return false;
    if (this.halted) { this.halted = false; this.pc = (this.pc + 1) & 0xffff; }
    this.iff1 = this.iff2 = 0;
    this.incR();
    this.push(this.pc);
    if (this.im === 2) {
      this.pc = this.read16((this.i << 8) | 0xff);
      this.tstates += 19;
    } else {
      this.pc = 0x38;
      this.tstates += 13;
    }
    return true;
  }

  nmi() {
    if (this.halted) { this.halted = false; this.pc = (this.pc + 1) & 0xffff; }
    this.iff1 = 0;
    this.incR();
    this.push(this.pc);
    this.pc = 0x66;
    this.tstates += 11;
  }

  // ---------- execution ----------
  // Execute one instruction. Returns nothing; updates this.tstates.
  step() {
    this.eiDelay = false;
    if (this.halted) { this.incR(); this.tstates += 4; return; }
    this.idx = 0;
    this.incR();
    let op = this.fetch();
    this.tstates += 4;
    // DD/FD prefixes (possibly chained)
    while (op === 0xdd || op === 0xfd) {
      this.idx = op === 0xdd ? 1 : 2;
      this.incR();
      op = this.fetch();
      this.tstates += 4;
    }
    if (op === 0xcb) {
      if (this.idx) this.execIndexCB(); else this.execCB();
    } else if (op === 0xed) {
      this.idx = 0;
      this.execED();
    } else {
      this.execMain(op);
    }
  }

  execMain(op) {
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7, p = y >> 1, q = y & 1;
    const bus = this.bus;
    switch (x) {
      case 0:
        switch (z) {
          case 0:
            switch (y) {
              case 0: break; // NOP
              case 1: { // EX AF,AF'
                let t = this.a; this.a = this.a_; this.a_ = t;
                t = this.f; this.f = this.f_; this.f_ = t; break;
              }
              case 2: { // DJNZ
                this.tstates += 1;
                const d = this.fetchD();
                this.b = (this.b - 1) & 0xff;
                if (this.b) { this.pc = (this.pc + d) & 0xffff; this.tstates += 8; } else this.tstates += 3;
                break;
              }
              case 3: { const d = this.fetchD(); this.pc = (this.pc + d) & 0xffff; this.tstates += 8; break; }
              default: {
                const d = this.fetchD();
                if (this.cond(y - 4)) { this.pc = (this.pc + d) & 0xffff; this.tstates += 8; } else this.tstates += 3;
              }
            }
            break;
          case 1:
            if (q === 0) { this.setRP(p, this.fetch16()); this.tstates += 6; }
            else { this.setHLx(this.add16(this.getHLx(), this.getRP(p))); this.tstates += 7; }
            break;
          case 2:
            if (q === 0) {
              switch (p) {
                case 0: bus.write(this.bc, this.a); this.tstates += 3; break;
                case 1: bus.write(this.de, this.a); this.tstates += 3; break;
                case 2: this.write16(this.fetch16(), this.getHLx()); this.tstates += 12; break;
                case 3: bus.write(this.fetch16(), this.a); this.tstates += 9; break;
              }
            } else {
              switch (p) {
                case 0: this.a = bus.read(this.bc); this.tstates += 3; break;
                case 1: this.a = bus.read(this.de); this.tstates += 3; break;
                case 2: this.setHLx(this.read16(this.fetch16())); this.tstates += 12; break;
                case 3: this.a = bus.read(this.fetch16()); this.tstates += 9; break;
              }
            }
            break;
          case 3:
            this.setRP(p, this.getRP(p) + (q === 0 ? 1 : -1)); this.tstates += 2;
            break;
          case 4:
            if (y === 6) { const a = this.memAddr(); bus.write(a, this.inc8(bus.read(a))); this.tstates += 7; if (this.idx) this.tstates -= 4; }
            else this.setR(y, this.inc8(this.getR(y)));
            break;
          case 5:
            if (y === 6) { const a = this.memAddr(); bus.write(a, this.dec8(bus.read(a))); this.tstates += 7; if (this.idx) this.tstates -= 4; }
            else this.setR(y, this.dec8(this.getR(y)));
            break;
          case 6:
            if (y === 6) {
              if (this.idx) {
                const d = this.fetchD(); const n = this.fetch();
                bus.write((this.getHLx() + d) & 0xffff, n); this.tstates += 11;
              } else { bus.write(this.hl, this.fetch()); this.tstates += 6; }
            } else { this.setR(y, this.fetch()); this.tstates += 3; }
            break;
          case 7: {
            const a = this.a, f = this.f;
            switch (y) {
              case 0: this.a = ((a << 1) | (a >> 7)) & 0xff; this.f = (f & (FS | FZ | FPV)) | (this.a & (FX | FY | FC)); break;
              case 1: { const c = a & 1; this.a = (a >> 1) | (c << 7); this.f = (f & (FS | FZ | FPV)) | (this.a & (FX | FY)) | c; break; }
              case 2: { const c = a >> 7; this.a = ((a << 1) | (f & FC)) & 0xff; this.f = (f & (FS | FZ | FPV)) | (this.a & (FX | FY)) | c; break; }
              case 3: { const c = a & 1; this.a = (a >> 1) | ((f & FC) << 7); this.f = (f & (FS | FZ | FPV)) | (this.a & (FX | FY)) | c; break; }
              case 4: { // DAA
                let t = 0, c = f & FC;
                if ((f & FH) || (a & 0x0f) > 9) t = 6;
                if (c || a > 0x99) { t |= 0x60; c = 1; }
                let h, r;
                if (f & FN) { h = (f & FH) && (a & 0x0f) < 6; r = (a - t) & 0xff; }
                else { h = (a & 0x0f) > 9; r = (a + t) & 0xff; }
                this.a = r;
                this.f = (f & FN) | sz53p[r] | (h ? FH : 0) | c;
                break;
              }
              case 5: this.a = a ^ 0xff; this.f = (f & (FS | FZ | FPV | FC)) | FH | FN | (this.a & (FX | FY)); break;
              case 6: this.f = (f & (FS | FZ | FPV)) | FC | (a & (FX | FY)); break;
              case 7: this.f = (f & (FS | FZ | FPV)) | ((f & FC) ? FH : FC) | (a & (FX | FY)); break;
            }
            break;
          }
        }
        break;

      case 1:
        if (op === 0x76) { // HALT
          this.halted = true;
          this.pc = (this.pc - 1) & 0xffff;
        } else if (y === 6) {
          const a = this.memAddr(); bus.write(a, this.getRPlain(z)); this.tstates += 3;
        } else if (z === 6) {
          const a = this.memAddr(); this.setRPlain(y, bus.read(a)); this.tstates += 3;
        } else {
          this.setR(y, this.getR(z));
        }
        break;

      case 2:
        if (z === 6) { const a = this.memAddr(); this.alu(y, bus.read(a)); this.tstates += 3; }
        else this.alu(y, this.getR(z));
        break;

      case 3:
        switch (z) {
          case 0:
            this.tstates += 1;
            if (this.cond(y)) { this.pc = this.pop(); this.tstates += 6; }
            break;
          case 1:
            if (q === 0) { this.setRP2(p, this.pop()); this.tstates += 6; }
            else switch (p) {
              case 0: this.pc = this.pop(); this.tstates += 6; break;
              case 1: { // EXX
                let t;
                t = this.b; this.b = this.b_; this.b_ = t; t = this.c; this.c = this.c_; this.c_ = t;
                t = this.d; this.d = this.d_; this.d_ = t; t = this.e; this.e = this.e_; this.e_ = t;
                t = this.h; this.h = this.h_; this.h_ = t; t = this.l; this.l = this.l_; this.l_ = t;
                break;
              }
              case 2: this.pc = this.getHLx(); break;
              case 3: this.sp = this.getHLx(); this.tstates += 2; break;
            }
            break;
          case 2: {
            const nn = this.fetch16(); this.tstates += 6;
            if (this.cond(y)) this.pc = nn;
            break;
          }
          case 3:
            switch (y) {
              case 0: this.pc = this.fetch16(); this.tstates += 6; break;
              case 1: break; // CB handled earlier
              case 2: { const n = this.fetch(); this.bus.out((this.a << 8) | n, this.a); this.tstates += 7; break; }
              case 3: { const n = this.fetch(); this.a = this.bus.in((this.a << 8) | n); this.tstates += 7; break; }
              case 4: { // EX (SP),HL
                const v = this.read16(this.sp); this.write16(this.sp, this.getHLx()); this.setHLx(v); this.tstates += 15; break;
              }
              case 5: { // EX DE,HL (unaffected by prefix)
                let t = this.d; this.d = this.h; this.h = t; t = this.e; this.e = this.l; this.l = t; break;
              }
              case 6: this.iff1 = this.iff2 = 0; break;
              case 7: this.iff1 = this.iff2 = 1; this.eiDelay = true; break;
            }
            break;
          case 4: {
            const nn = this.fetch16(); this.tstates += 6;
            if (this.cond(y)) { this.push(this.pc); this.pc = nn; this.tstates += 7; }
            break;
          }
          case 5:
            if (q === 0) { this.push(this.getRP2(p)); this.tstates += 7; }
            else if (p === 0) { const nn = this.fetch16(); this.push(this.pc); this.pc = nn; this.tstates += 13; }
            break; // DD/ED/FD prefixes handled in step()
          case 6: this.alu(y, this.fetch()); this.tstates += 3; break;
          case 7: this.push(this.pc); this.pc = y * 8; this.tstates += 7; break;
        }
        break;
    }
  }

  execCB() {
    this.incR();
    const op = this.fetch();
    this.tstates += 4;
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
    if (z === 6) {
      const addr = this.hl;
      const v = this.bus.read(addr);
      if (x === 1) { this.bit(y, v, v); this.tstates += 4; return; }
      let r;
      if (x === 0) r = this.rot(y, v);
      else if (x === 2) r = v & ~(1 << y);
      else r = v | (1 << y);
      this.bus.write(addr, r);
      this.tstates += 7;
      return;
    }
    const v = this.getR(z);
    if (x === 0) this.setR(z, this.rot(y, v));
    else if (x === 1) this.bit(y, v, v);
    else if (x === 2) this.setR(z, v & ~(1 << y));
    else this.setR(z, v | (1 << y));
  }

  execIndexCB() {
    const d = this.fetchD();
    const op = this.fetch();
    const addr = (this.getHLx() + d) & 0xffff;
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7;
    const v = this.bus.read(addr);
    if (x === 1) { this.bit(y, v, addr >> 8); this.tstates += 12; return; }
    let r;
    if (x === 0) r = this.rot(y, v);
    else if (x === 2) r = v & ~(1 << y);
    else r = v | (1 << y);
    this.bus.write(addr, r);
    if (z !== 6) this.setRPlain(z, r);
    this.tstates += 15;
  }

  execED() {
    this.incR();
    const op = this.fetch();
    this.tstates += 4;
    const x = op >> 6, y = (op >> 3) & 7, z = op & 7, p = y >> 1, q = y & 1;
    const bus = this.bus;
    if (x === 1) {
      switch (z) {
        case 0: { // IN r,(C)
          const v = bus.in(this.bc);
          if (y !== 6) this.setR(y, v);
          this.f = (this.f & FC) | sz53p[v];
          this.tstates += 4; break;
        }
        case 1: bus.out(this.bc, y === 6 ? 0 : this.getR(y)); this.tstates += 4; break;
        case 2:
          this.hl = q === 0 ? this.sbc16(this.hl, this.getRP(p)) : this.adc16(this.hl, this.getRP(p));
          this.tstates += 7; break;
        case 3: {
          const nn = this.fetch16();
          if (q === 0) this.write16(nn, this.getRP(p)); else this.setRP(p, this.read16(nn));
          this.tstates += 12; break;
        }
        case 4: { const v = this.a; this.a = 0; this.alu(2, v); break; } // NEG
        case 5: // RETN / RETI
          this.iff1 = this.iff2;
          this.pc = this.pop(); this.tstates += 6; break;
        case 6: this.im = [0, 0, 1, 2, 0, 0, 1, 2][y]; break;
        case 7:
          switch (y) {
            case 0: this.i = this.a; this.tstates += 1; break;
            case 1: this.rReg = this.a; this.tstates += 1; break;
            case 2: this.a = this.i; this.f = (this.f & FC) | sz53[this.a] | (this.iff2 ? FPV : 0); this.tstates += 1; break;
            case 3: this.a = this.rReg; this.f = (this.f & FC) | sz53[this.a] | (this.iff2 ? FPV : 0); this.tstates += 1; break;
            case 4: { // RRD
              const v = bus.read(this.hl);
              bus.write(this.hl, ((this.a << 4) | (v >> 4)) & 0xff);
              this.a = (this.a & 0xf0) | (v & 0x0f);
              this.f = (this.f & FC) | sz53p[this.a];
              this.tstates += 10; break;
            }
            case 5: { // RLD
              const v = bus.read(this.hl);
              bus.write(this.hl, ((v << 4) | (this.a & 0x0f)) & 0xff);
              this.a = (this.a & 0xf0) | (v >> 4);
              this.f = (this.f & FC) | sz53p[this.a];
              this.tstates += 10; break;
            }
          }
          break;
      }
      return;
    }
    if (x === 2 && z <= 3 && y >= 4) {
      const dec = (y & 1) === 1;      // LDD/CPD/IND/OUTD
      const rep = y >= 6;             // xxIR / xxDR
      const step = dec ? -1 : 1;
      switch (z) {
        case 0: { // LDI/LDD/LDIR/LDDR
          const v = bus.read(this.hl);
          bus.write(this.de, v);
          this.hl = (this.hl + step) & 0xffff;
          this.de = (this.de + step) & 0xffff;
          this.bc = (this.bc - 1) & 0xffff;
          const n = (v + this.a) & 0xff;
          this.f = (this.f & (FS | FZ | FC)) | (this.bc ? FPV : 0) | (n & FX) | ((n & 0x02) ? FY : 0);
          this.tstates += 8;
          if (rep && this.bc) { this.pc = (this.pc - 2) & 0xffff; this.tstates += 5; }
          break;
        }
        case 1: { // CPI/CPD/CPIR/CPDR
          const v = bus.read(this.hl);
          const r = (this.a - v) & 0xff;
          this.hl = (this.hl + step) & 0xffff;
          this.bc = (this.bc - 1) & 0xffff;
          let f = (this.f & FC) | (this.bc ? FPV : 0) | FN | ((this.a ^ v ^ r) & FH) | (r ? 0 : FZ) | (r & FS);
          const n = (r - ((f & FH) ? 1 : 0)) & 0xff;
          f |= (n & FX) | ((n & 0x02) ? FY : 0);
          this.f = f;
          this.tstates += 8;
          if (rep && this.bc && r) { this.pc = (this.pc - 2) & 0xffff; this.tstates += 5; }
          break;
        }
        case 2: { // INI/IND/INIR/INDR
          const v = bus.in(this.bc);
          bus.write(this.hl, v);
          this.b = (this.b - 1) & 0xff;
          this.hl = (this.hl + step) & 0xffff;
          const k = v + ((this.c + step) & 0xff);
          this.f = sz53[this.b] | ((v & 0x80) ? FN : 0) | (k > 255 ? (FH | FC) : 0) | parityTab[(k & 7) ^ this.b];
          this.tstates += 8;
          if (rep && this.b) { this.pc = (this.pc - 2) & 0xffff; this.tstates += 5; }
          break;
        }
        case 3: { // OUTI/OUTD/OTIR/OTDR
          const v = bus.read(this.hl);
          this.b = (this.b - 1) & 0xff;
          bus.out(this.bc, v);
          this.hl = (this.hl + step) & 0xffff;
          const k = v + this.l;
          this.f = sz53[this.b] | ((v & 0x80) ? FN : 0) | (k > 255 ? (FH | FC) : 0) | parityTab[(k & 7) ^ this.b];
          this.tstates += 8;
          if (rep && this.b) { this.pc = (this.pc - 2) & 0xffff; this.tstates += 5; }
          break;
        }
      }
      return;
    }
    // Everything else is a two-byte NOP.
  }
}
