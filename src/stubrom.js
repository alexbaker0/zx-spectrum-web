import { buildFont } from './font.js';

// A tiny replacement ROM, used when no real 48K ROM has been loaded.
// It is enough to run most snapshots (.z80/.sna) that don't call into BASIC:
//   0x0000  DI; LD SP,$FF00; IM 1; EI; HALT; JR -3   (idle loop)
//   0x0038  IM 1 handler: increments FRAMES ($5C78) then EI; RET
//   0x0066  NMI: RETN
//   0x3D00  character set (an original 5x7 font)
// Every other byte is RET, so stray CALLs into ROM routines return harmlessly.
const rom = new Uint8Array(16384).fill(0xc9);
rom.set([0xf3, 0x31, 0x00, 0xff, 0xed, 0x56, 0xfb, 0x76, 0x18, 0xfd], 0x0000);
rom.set([
  0xf5,             // PUSH AF
  0xe5,             // PUSH HL
  0x2a, 0x78, 0x5c, // LD HL,($5C78)
  0x23,             // INC HL
  0x22, 0x78, 0x5c, // LD ($5C78),HL
  0x7c, 0xb5,       // LD A,H : OR L
  0x20, 0x04,       // JR NZ,+4
  0x21, 0x7a, 0x5c, // LD HL,$5C7A
  0x34,             // INC (HL)
  0xe1,             // POP HL
  0xf1,             // POP AF
  0xfb,             // EI
  0xc9,             // RET
], 0x0038);
rom.set([0xed, 0x45], 0x0066);
rom.set(buildFont(), 0x3d00);
export const STUB_ROM = rom;
