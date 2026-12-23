# Clockyard film: storyboard

Status: finished at full quality on 2026-12-23 in both formats, plus a copy for WhatsApp. Times and
texts live in [src/timeline.ts](src/timeline.ts), which picture and sound both read; this page explains them.

- **Product:** a free sandbox in the browser where you build a computer from logic gates, program it, and watch it run.
- **One idea:** a computer is not a black box. It is gates, and you can build it.
- **Feeling:** dark, physical, precise, like relays and heavy switches. Not cheerful corporate tech, not neon hacker.
- **Length:** 42.0 s, 84 beats at 120 BPM (a beat is exactly 30 frames at 60 fps).
- **Carried through:** one amber pulse, a logic 1. It is the falling block, then the point, then the 1 on the wires, then
  the lit end of the logo. In Clockyard amber means a 1 and nothing else, so no headline is ever amber.

## Scenes

| Time | Beats | What happens | On-screen text |
|---|---|---|---|
| 0.0-2.0 | 0-4 | A block is already falling. It slams onto the paddle at 1.0 s; the score turns 00 to 01. | One point. |
| 2.0-4.0 | 4-8 | The camera pulls back from the screen; the amber point slides off it down a wire. | Where did it come from? |
| 4.0-6.0 | 8-12 | A lid slams shut on the machine. Only the pulse shows, through a slit; something knocks from inside on each beat. | Computers are black boxes. |
| 6.0-8.0 | 12-16 | The lid is knocked off. The whole CPU is underneath, running. | This one opens. |
| 8.0-12.0 | 16-24 | Dive after the pulse, one level a second. | Reference CPU / ALU / 8-bit adder / Full adder |
| 12.0-16.0 | 24-32 | One gate fills the frame. 0 and 1 go in; "= 1" is said when the gate answers, on beat 26. Music thins to a tick. | 0 XOR 1 / = 1 / Your point. One gate. |
| 16.0-20.0 | 32-40 | Everything but that gate drops away: an empty sheet. Cursor places switches, drags wires, flips B; it lights. | So start with one gate. |
| 20.0-24.0 | 40-48 | The circuit folds into a chip, eight chips into an adder, eight regions slam together into the CPU. | Stack them into a CPU. |
| 24.0-27.25 | 48-54.5 | The program ROM's editor. Catch's three scoring lines are typed; click Assemble; all 89 words run past. | Write its program. / Assembled 89 words. |
| 27.25-28.0 | 54.5-56 | Near silence. The cursor presses Run. | (the Run button) |
| 28.0-36.0 | 56-72 | The drop: eight catches, one on every beat 1 and 3, score 01 to 08, the CPU alive behind. | Every pixel goes through the gates. |
| 36.0-42.0 | 72-84 | The last block bends into the logo's lit end. | Build computers from their very first pulse. / Free. Open source. In your desktop browser. / clockyard.josepaudenis.com |

## Numbers and states

All from `data/catch.json`, recorded by `scripts/trace.src.ts` from Clockyard's own engine running
`examples/catch.clockyard.json`.

| What | Value | Where it shows |
|---|---|---|
| Score in the hook | 00, then 01 at the hit | 0-8 s, and on the CPU's own digits when the box opens |
| First catch | lane 3, paddle in lane 3 | hook, and first catch of the drop |
| ALU at that point | A 0, B 1, Cin 0, Sum 1, Cout 0 | dive |
| Full adder 0 | A 0, B 1, Cin 0, S 1, Cout 0 | dive, gate |
| XOR gate | 0, 1 in; 1 out | gate |
| The built circuit | the same Full adder, all inputs 0, then B 1 | build |
| Program | 89 words, instruction set "Reference CPU 1 and 2" | program editor |
| Score after Assemble | 00 (Assemble resets the circuit) | before Run |
| Speed | 10,000 Hz | toolbar, during the drop |
| Catches in the drop | 1 to 8, in lanes 3, 0, 5, 2, 7, 4, 1, 6 | drop |
| Score at the end | 08 | drop, end card |

## Where the film departs from the app

- The camera dives into chips. In the app a component opens on its own sheet instead. The values shown are the ones the
  engine gives for those inputs.
- The first block's fall is animated by hand: it speeds up and glides between rows, where the game moves it a whole row at
  a time, evenly. Its lane, the paddle's and the score are the game's.
- A 1 is drawn running along a wire. The engine gives the settled value of each wire, not a position on it.
- Each catch in the drop shows about the last second of its fall, at real speed; the time between is cut.
- The block is held on the paddle for a few frames so the hit can be read. In the game it is gone within one frame.
- The machine as a slab with a lid is an image, not something in the app.
- The program editor is the app's, without the ROM's other fields (label, width, address), and larger.
- The regions of the CPU fall into place whole. In the app they are parts of one sheet.
- The film's game is played by a script that presses Left and Right just in time; the CPU, its program and its speed are
  the app's own.

## Rights

| Item | Source | Licence | Paid ads |
|---|---|---|---|
| Interface, logo, Catch | this repository | MIT OR Apache-2.0 | yes |
| IBM Plex Sans, Mono, Sans Condensed | @fontsource packages | SIL OFL 1.1 | yes |
| Remotion 4.0.551 | npm | Remotion License | free for individuals and companies of up to 3 people; larger companies need a paid licence |
| React | npm | MIT | yes |
| Music and effects | synthesized by `scripts/sound.mjs` | ours | yes |

No photos, no third-party logos, no testimonials.

## Making it

The finished films were made from the app at commit 54b4734. Rendered again from a later one, they show the app as it is
then.

Needs Windows x64 (the scripts use the ffmpeg in Remotion's package for it) and Python with numpy and Pillow. Run
`pnpm install` and `pnpm wasm` in the repository first, then `pnpm install --ignore-workspace` in this folder, and here:

| Command | Does |
|---|---|
| `node scripts/trace.mjs` | plays Catch on the engine and records `data/catch.json` |
| `node scripts/check-timeline.mjs` | reading times, hits and cuts on beats |
| `node scripts/sound.mjs` | synthesizes `out/sound/film.wav` and measures its loudness |
| `node scripts/render.mjs 9x16 0.4 plain` | a draft: the picture in pieces, small and without blur; again only what changed |
| `python scripts/motion.py <draft 9x16> <draft 4x5>` | how many moments each frame is averaged from, after the draft's speed (`data/blur.json`) |
| `node scripts/render.mjs 9x16` | the picture at full size with motion blur, in pieces; again only what changed. Moments in which the browser lost a layer are found (`scripts/lost.py`) and rendered again |
| `node scripts/join.mjs 9x16` (draft: `9x16 0.4 plain draft`) | puts pieces and sound together as the next version in `out/film` |
| `node scripts/small.mjs <film.mp4>` | a copy under 16 MB, 720 wide |
| `ffmpeg -i <4x5 film> -vf scale=720:-2:flags=lanczos -c:v libx264 -preset slower -crf 26 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart ../apps/web/about/film/clockyard.mp4` | the about page's copy |
| `python scripts/check-film.py <film.mp4> 15` | measures a finished film, and lays out every 15th frame |
