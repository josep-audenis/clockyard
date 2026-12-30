# Challenges

The challenges of ADRs 0025, 0034, 0041, 0046 and 0050, each a custom
component to build. Do not edit these files by hand: `node scripts/challenges.mjs`
writes them, and `pnpm verify` fails if they are out of date.

- `NN-name.json`: the challenge. Its title and text, the definition to
  build, its pins (by part ID) and widths, the parts it allows, and its
  steps: inputs to set, then outputs to expect. In the text a blank line
  starts a paragraph and a single newline breaks a line (ADR 0040).
- `solutions/NN-name.clockyard.json`: a reference solution.
- `starters/NN-name.clockyard.json`: what the editor opens. The definition
  holds only its pins; parts the challenge provides are kept.

- `benches/cpu`, `program`, `display` (`.clockyard.json`): the computers of
  ADR 0034, for challenges 10 to 12. Each is a sheet with a program ROM, a
  data RAM, a key read at `0xFF`, the I/O decoding, a `HEX` register, a
  screen, a clock switch and LEDs, round one slot: the `cpu`, the `program`
  ROM, or the `display` that drives the screen. The slot's definition is
  empty (its pins only; an empty ROM for `program`). Definitions the bench
  owns have IDs starting `bench-`.
- `benches/cpu2`: the `program` bench round Reference CPU 2 (ADR 0041), its
  CPU cut the same way, with the return stack inside it, for challenge 16.
  Its solution, `solutions/16-drawing`, is a program that calls a routine once
  a pixel; the expected screens are the picture itself.
- `benches/cpu3`: the `program` bench round Reference CPU 3 (ADR 0046), its
  CPU cut from the example sheet's own parts, its register file, buses and
  stack inside it, and its slot's ROM set to Reference CPU 3's instruction
  set, for challenge 18. Its solution, `solutions/18-table`, writes each
  term through a pointer in `R2`; the expected bytes are the sequence itself.
- `benches/cpu4`: the `program` bench round Reference CPU 4 (ADR 0050), cut
  as Reference CPU 3 is. Its data, data addresses, RAM words, `HEX` and
  output are 16 bits wide, its RAM holds 65,536 words, and the devices
  answer only when an address's high byte is 0. For challenge 20, whose
  solution, `solutions/20-collatz`, writes each term through a pointer in
  `R1`; the expected words come from the sequence's rule.
- `solutions/10-cpu`, `11-program` and `12-display` are those benches with
  the reference part in the slot: the reference CPU cut along its memory
  boundary, a program that sums 1 to the key, and the screen interface. A
  bench challenge's starter is its bench with the slot empty and the parts
  it provides.
- A bench challenge (`"bench": "cpu"`) has `runs` in place of steps: each a
  program (`words`, beside the `source` they were assembled from by hand)
  run on a fresh bench, and steps that set bench switches, run `cycles`
  clock cycles `until` an LED lights, then `expect` LEDs and `memory`
  words. `scripts/cpu-runs.mjs` holds the programs and the model the
  expected values come from.

`crates/sim-core/tests/challenges.rs` checks that every solution passes and
every starter fails, through the engine. `crates/sim-core/tests/cpu.rs`
holds the cut CPU and the display, on their benches, to the same model of
`docs/reference-cpu.md` as the example sheet.

| File | Build | Parts |
|------|-------|-------|
| `01-inverter` | `A` → `Y` | NAND |
| `02-xor` | `A`, `B` → `Y` | NAND |
| `03-half-adder` | `A`, `B` → `S`, `C` | gates |
| `04-full-adder` | `A`, `B`, `Cin` → `S`, `Cout` | gates |
| `05-adder8` | `A[8]`, `B[8]`, `Cin` → `S[8]`, `Cout` | gates, split, merge (full adder provided) |
| `06-register` | `D`, `load`, `clk` → `Q` | gates, dff |
| `07-register8` | `D[8]`, `load`, `clk` → `Q[8]` | gates, dff, split, merge |
| `08-counter8` | `en`, `clr`, `clk` → `Q[8]` | gates, dff, split, merge |
| `09-alu` | `A[8]`, `B[8]`, `sub` → `Y[8]`, `C`, `Z` | gates, split, merge (8-bit adder provided) |
| `10-cpu` | `clk`, `instr[16]`, `din[8]` → `pc[8]`, `addr[8]`, `dout[8]`, `we`, `out[8]`, `halt`, `fetch` | gates, dff, split, merge, rom (registers, multiplexer and 8-bit adder provided) |
| `11-program` | `addr[8]` → `word[16]`: a program in its ROM | rom (the CPU provided on the bench) |
| `12-display` | `clk`, `addr[8]`, `dout[8]`, `we` → `sptr[8]`, `swe` | gates, dff, split, merge (8-bit register provided; the CPU on the bench) |
| `13-decoder` | `hi[8]` → `y[16]`: one line for each word `0xF0` to `0xFF` | gates, split, merge |
| `14-shifter` | `A[8]`, `right` → `Y[8]`, `C`: `SHL` and `SHR` | gates, split, merge |
| `15-stack` | `clk`, `push`, `pop`, `din[8]` → `top[8]`, `sp[4]`: 16 bytes pushed and popped | gates, dff, split, merge, ram (4-bit register and full adder provided) |
| `16-drawing` | `addr[8]` → `word[16]`: a program for Reference CPU 2 that draws | rom (Reference CPU 2 provided on the bench) |
| `17-register-file` | `clk`, `we`, `wsel[2]`, `rsel[2]`, `d[8]` → `q[8]`: four registers on one bus | gates, dff, split, merge, tri (8-bit register provided) |
| `18-table` | `addr[8]` → `word[16]`: a program for Reference CPU 3 that writes Fibonacci terms through a pointer | rom (Reference CPU 3 provided on the bench) |
| `19-alu16` | `A[16]`, `B[16]`, `sub`, `high` → `Y[16]`, `C`, `Z`: `ADD`, `SUB` and `LDH` | gates, split, merge (8-bit adder and multiplexer provided) |
| `20-collatz` | `addr[8]` → `word[16]`: a program for Reference CPU 4 that writes a Collatz sequence from `0x0100` | rom (Reference CPU 4 provided on the bench) |

A clocked challenge changes its data inputs with `clk` low, and nothing
else in the step that raises `clk`, so every edge samples settled inputs.
Some pulses also change an input while `clk` is high, which must change
nothing.
