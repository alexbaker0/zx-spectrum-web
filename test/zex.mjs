// Runs a CP/M Z80 instruction exerciser (e.g. zexdoc.com) against the CPU core.
// Usage: node test/zex.mjs path/to/zexdoc.com
import { readFileSync } from 'node:fs';
import { Z80 } from '../src/z80.js';

const mem = new Uint8Array(0x10000);
mem.set(readFileSync(process.argv[2]), 0x100);
mem[0x0005] = 0xc9; // BDOS entry: RET (handled by trap below)
const cpu = new Z80({ read: (a) => mem[a], write: (a, v) => { mem[a] = v; }, in: () => 0xff, out: () => {} });
cpu.pc = 0x100; cpu.sp = 0xf000;
let out = '';
for (;;) {
  if (cpu.pc === 0x0005) {
    if (cpu.c === 2) out += String.fromCharCode(cpu.e);
    else if (cpu.c === 9) { for (let a = cpu.de; mem[a] !== 0x24; a++) out += String.fromCharCode(mem[a]); }
    if (out.includes('\n')) { process.stdout.write(out); out = ''; }
  } else if (cpu.pc === 0) break;
  cpu.step();
}
process.stdout.write(out + '\n');
