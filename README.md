# ZX Spectrum Web

A ZX Spectrum 48K emulator that runs in a browser tab. It is plain JavaScript
(ES modules) with no build step and no dependencies.

The repository contains **no game code and no Sinclair ROM**. You load your own
files at runtime: drop them on the page or use **Open file…**.

## Running it

ES modules need to be served over HTTP, so opening `index.html` straight from
disk won't work. Any static server will do:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. GitHub Pages works too: enable Pages for the
`main` branch, root folder.

## What it emulates

| Part | Details |
| --- | --- |
| CPU | Z80 core with documented and common undocumented behaviour (IXh/IXl, SLL, DDCB register copies, X/Y flags). Passes ZEXDOC. |
| Video | 256×192 bitmap with attributes, BRIGHT and FLASH, and a 32-pixel border whose colour is tracked per scanline. |
| Timing | 69,888 T-states per frame, maskable interrupt at the start of each 50 Hz frame (IM 1 and IM 2). No memory contention. |
| Input | Keyboard matrix on port `$FE`. Joysticks: Kempston (port `$1F`), Sinclair Interface 2 (keys 6–0) or Cursor (keys 5–8, 0), driven by the arrow keys + Tab, touch pad or a gamepad. |
| Sound | 1-bit beeper, box-filtered to the audio sample rate and played through an AudioWorklet. |
| Files | `.z80` (v1, v2, v3; 48K only), `.sna` (48K), `.tap` (instant load via a trap on the ROM's LD-BYTES routine), `.rom`. |

### The stub ROM

Without a real ROM there is no BASIC, so the emulator boots a tiny ROM of its own
(`src/stubrom.js`). It provides:

* an IM 1 interrupt handler at `$0038` that advances the `FRAMES` system variable,
* an original 5×7 character set at `$3D00` for games that print with the ROM font,
* `RET` everywhere else, so stray calls into ROM routines return harmlessly.

Most machine-code snapshots run fine with it.

### 48K BASIC

The **ROM** menu switches between **48K BASIC** and the **Stub ROM**. BASIC is
the default. It boots the original Sinclair ROM from `roms/48.rom`, so you can
type programs and load `.tap` files. Snapshots run under either ROM.

The ROM is © 1982 Sinclair Research Ltd. Amstrad, which owns the copyright, has
allowed it to be distributed with emulators provided the copyright message is
kept intact; see `roms/README.md`. You can also open your own 16 KB `.rom`
file. It is saved in this browser, and **Help → Forget saved ROM** removes it.

## Controls

| PC | Spectrum |
| --- | --- |
| Letters, digits, Enter, Space | Same key |
| Shift | CAPS SHIFT |
| Ctrl / Left Alt | SYMBOL SHIFT |
| Backspace | DELETE (CAPS + 0) |
| Arrow keys | Joystick directions, using the type chosen in the **Joystick** menu |
| Tab / Numpad 0 | Joystick fire |
| Gamepad | D-pad or left stick, face buttons fire |
| Touch | On-screen pad (8-way, slide between directions), FIRE, quick keys and a full 40-key keyboard (**⌨ Keys**). CAPS and SYM latch for the next key. Shown automatically on touch screens; toggle with **Touch controls**. |

### Joystick types

Games expect different joystick interfaces, so the **Joystick** menu picks which
one the arrow keys, touch pad and gamepad drive:

| Option | Behaviour |
| --- | --- |
| Kempston + Sinclair (default) | Both at once, which suits most games |
| Kempston | Port `$1F` only |
| Sinclair (6–0) | Interface 2 port 1: 6 left, 7 right, 8 down, 9 up, 0 fire |
| Cursor (5–8, 0) | 5 left, 6 down, 7 up, 8 right, 0 fire |
| Off | Arrow keys act as BASIC cursor keys (CAPS + 5–8) |

## My games

Every file you open is kept in a **My games** shelf under the controls, so it
starts again with one tap. Files are stored in the browser's IndexedDB on that
device only. Nothing is uploaded, and **×** removes a file.

## Making a snapshot from a SkoolKit disassembly

If you have a [SkoolKit](https://skoolkit.ca) `.skool` disassembly of a program,
you can rebuild a runnable snapshot from it with SkoolKit's own tools:

```bash
pip install skoolkit
```

```bash
skool2bin.py -s game.skool game.bin
```

`-s` applies the `@ssub` directives. Some disassemblies use these to relocate
data that originally lived in a cartridge or ROM, so leave it off and the game
may draw garbage. `skool2bin.py` prints the start address it used. Pass it to
`bin2sna.py` as `-o`, together with the program's entry point:

```bash
bin2sna.py -o START -s ENTRY -p STACK -S im=1 -S iff=1 game.bin game.z80
```

Then drop `game.z80` onto the page. The entry point is usually given by an
`@start` directive near the top of the `.skool` file.

## Tests

The CPU can be checked with the standard ZEXDOC exerciser (a CP/M program,
not included):

```bash
node test/zex.mjs path/to/zexdoc.com
```

## Layout

```
index.html        page and styles
src/z80.js        Z80 CPU
src/spectrum.js   48K machine: memory, ULA, border, keyboard, beeper, Kempston, tape trap
src/loaders.js    .z80 / .sna / .tap / .rom loaders
src/stubrom.js    replacement ROM used when no real ROM is loaded
src/font.js       original character set for the stub ROM
src/main.js       UI, input, audio and the 50 Hz main loop
src/touch.js      on-screen joystick, fire button and keyboard
src/library.js    "My games" shelf (IndexedDB)
test/zex.mjs      ZEXDOC/ZEXALL runner
```
