# 0046. Challenges 17 and 18: a register file on one bus, and a program that fills a table through a pointer

- Status: Accepted
- Date: 2026-12-14
- Depends on: ADR 0043 (the Phase 8 plan, increment 3); ADR 0045
  (Reference CPU 3); ADR 0041 (challenges 13 to 16, the `cpu2` bench and
  the run budget); ADR 0034 (bench challenges); ADR 0035 (four-state
  signals and tri-state buffers); ADR 0044 (bus conflicts named); ADR
  0040 (challenge text in paragraphs, and the mismatch's width left out)

## Context

ADR 0043 item 2.3 asks for two challenges on what Reference CPU 3 adds
(`docs/reference-cpu-3.md`):

- a register file: several registers, a write select and a read select,
  on one bus;
- a program for Reference CPU 3, checked on a bench built around it, as
  challenge 16's is built around Reference CPU 2.

Each is checked by its behaviour, as in ADRs 0025 and 0034. A challenge
that allows tri-state buffers needs a mismatch to report its width,
which ADR 0040 left out until one did. This ADR chooses the two
challenges and settles the width.

What exists to build on:

- **Challenges 1 to 9 and 13 to 15** are components whose bench is built
  in code. A clocked one toggles `clk` in its steps, with data changed
  only while `clk` is low. Challenge 15 provides parts (`reg4`,
  `full-adder`) that the user wires but need not build.
- **Challenges 10 to 12 and 16** run on benches in `challenges/benches/`.
  Their runs set the key and expect RAM bytes, screen bytes and LEDs, and
  no run may take more than 4,000 cycles (`MAX_RUN_CYCLES`, ADR 0041 item
  7).
- **A check** compares each expected output with the net's value and its
  unknown bits. A `Mismatch` carries `name`, `expected`, `got` and
  `unknown`. The editor writes `got` with `showUnknown`
  (`apps/web/src/storage/challenges.ts`): `X` or `Z` alone when only bit 0
  is set in `got | unknown`, and otherwise hex digits with leading zeros
  dropped. A bus conflict is a warning (ADR 0044), so the check does not
  refuse on it. The output reads `X` where the drivers differ, and the
  step fails on that.
- **Reference CPU 3** exists only as a flat example sheet, written by
  `scripts/reference-cpu-3.mjs` and held to the model in
  `crates/sim-core/tests/common/cpu3.rs`, cycle by cycle. Its register
  file is four `reg8`s, two 2-to-4 decoders of gates, and eight tri-state
  buffers onto buses A and B.

## Decision

1. **The two challenges.**

   | # | Build | Checked by |
   |---|-------|------------|
   | 17 | `regfile`: four 8-bit registers, written through a write select and read onto one bus through a read select | Clocked steps: each register written and read, writes with `we` at 0, a read of a register while it is written, and data changed while `clk` is high |
   | 18 | A program, in the ROM of a component `program`, for Reference CPU 3, that fills a table in RAM through a register used as a pointer | Runs on a new bench, `cpu3`, by RAM bytes and `halt` |

   17 is a component with its bench built in code, as 15 is. 18 needs a
   bench file.

2. **17, the register file.**
   - **Pins:** inputs `clk`, `we` (1 each), `wsel` and `rsel` (2 each) and
     `d` (8); output `q` (8).
   - **Behaviour:** on a rising edge of `clk` with `we` 1, register
     `wsel` takes `d`; the other three keep their values. `q` is always
     register `rsel`. Every register starts at 0, and there is no reset
     input.
   - **Allowed parts:** gates, split, merge and `tri`. An 8-bit register
     with a load input is provided: `reg8`, built by the same
     `register()` as the CPUs', as challenge 15 provides `reg4`. No
     multiplexer is provided, and `dff` is not allowed, so the four
     registers are the provided one.
   - **The text** says how Reference CPU 3 builds this: a 2-to-4 decoder
     of `rsel` enables one of four buffers onto the bus, and a decoder of
     `wsel` ANDed with `we` drives each register's load. It also says the
     CPU has two read buses, while the challenge has one.
   - **The check cannot see a buffer.** A file that chooses `q` with
     gates (AND each register with its decode line, then OR the four)
     passes too. The text says so, as ADR 0041 says challenge 16's check
     cannot see a `CALL`.
   - **The steps:**
     - write four distinct values, one to each register, then read each
       one back, in both orders;
     - write with `we` at 0, which changes nothing;
     - write register k while reading it: before the edge `q` shows the
       old value, after it the new one;
     - change `d` and `wsel` while `clk` is high during a write, which
       must change nothing;
     - while any register is read, all four hold different values. A read
       decoder that enables two buffers then reads `X` in the bits where
       they differ, and any unknown bit fails the step, so it can never
       pass by reading a value that happens to match.

3. **The mismatch's width** (ADR 0040, out of scope until now):
   - **`Mismatch` gains `width`:** the pin's width, the LED's, or the
     memory part's word width, as the check already knows each.
   - **`showUnknown(value, unknown, width)`** writes a 1-bit value as `0`,
     `1`, `X` or `Z`. A wider value is written as `0x` and
     `ceil(width / 4)` hex digits, leading zeros kept. A digit is `Z` when
     every bit of it within the width is `Z`, `X` when any bit is unknown
     and not all are `Z`, and its hex value otherwise.
   - **What changes for the user:** an 8-bit `q` that nothing drives reads
     "q should be 7 but is 0xZZ", as now. One with only bit 0 in conflict
     reads "is 0x0X" where it now reads "is X", which looked like a 1-bit
     value. A 2-bit output that is fully `Z` reads `0xZ`, not `0xX`.
   - Nothing else in the report changes. The check still does not name
     the buffers in conflict. A bench run's canvas already does that
     (ADR 0044), and a challenge's bench is built in code and never
     shown.

4. **18, the table.**
   - **The task:** the key holds n, from 1 to 32. The program writes the
     first n terms of the Fibonacci sequence, modulo 256, at RAM 0 to
     n − 1, then halts:
     - `RAM[0] = RAM[1] = 1`;
     - `RAM[k] = RAM[k−1] + RAM[k−2]` modulo 256.

     Every other RAM byte stays 0, as the bench starts it. The 32 terms
     are 1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233, 121, 98, 219,
     61, 24, 85, 109, 194, 47, 241, 32, 17, 49, 66, 115, 181, 40, 221, 5.
   - **Why this program:** the natural one holds the last two terms, a
     pointer and a count in `R0` to `R3`, and writes with `STR` through
     the pointer. That is all four registers and the addressing mode the
     first two CPUs lack. A program for those CPUs could not write at an
     address held in a register at all. The terms wrap past 255 from the
     fourteenth, so `ADD`'s carry is met and ignored.
   - **The check cannot see a pointer.** A program can write all 32 terms
     with `ST` to fixed addresses and stop at n by comparing a count
     (about 4 words a term, 128 in all, which fits in the ROM). It passes.
     The text says so.
   - **The text** carries Reference CPU 3's instruction table, its
     operand fields and its assembly forms (`LDR R0, [R1]`), as challenge
     16's text carries Reference CPU 2's table. It also gives `KEY` at
     `0xFF` and the run's cycle limit. It says the program ROM is set to
     Reference CPU 3's instruction set, so Assemble reads that language.
   - **The runs:** keys 1, 2, 3, 13 and 32. Each expects RAM 0 to 47 (the
     terms, then zeros, so writing one term too many fails) and `halt`.
     The expected bytes are computed in `scripts/challenges.mjs` from the
     sequence, not from a model running a program.
   - **Allowed parts:** only a `rom` in `program`, as in challenges 11 and
     16. The starter's empty ROM carries `isa: "cpu3"`, so Assemble uses
     the right set from the start. A ROM the user adds and leaves on the
     first set gets the program editor's hint to choose Reference CPU 3
     (ADR 0045 step 2).

5. **The `cpu3` bench.** It is challenge 16's bench with Reference CPU 3
   in place of Reference CPU 2: a definition `bench-cpu3`, the third CPU
   cut along its memory boundary with the same pins as `bench-cpu2`, its
   register file, buses and stack inside it. The bench keeps the screen
   pointer, the screen, the key and the `HEX` register, as the others do.
   - `scripts/cpu3-pieces.mjs` takes the control ROM and the parts and
     wires that Reference CPU 3 adds to the first CPU. Both
     `reference-cpu-3.mjs` and `computer.mjs` import them, as ADR 0041 step
     3 did with `cpu2-pieces.mjs`. The example sheets do not change, and
     `--check` holds them.
   - LEDs inside the cut would be pins, so the register and bus LEDs are
     left out, as the cut of CPU 2 leaves out its SP LED.
   - `cpu3.rs` holds the cut CPU on the bench to the model over the
     specification's examples and 40 random programs of 128 cycles, as
     `cpu2.rs` does. Each cycle on the bench it checks that `bus_drivers`
     finds two buses and that the cycle reports no bus conflict.

6. **The run budget.** The reference program's loop is about seven
   instructions a term (`MOV`, `ADD`, `STR`, `ADI`, `MOV`, `SBI`, `JNZ`).
   That is 14 cycles a term and about 470 cycles for n = 32, far under
   `MAX_RUN_CYCLES`, which stays at 4,000.
   - As for challenge 16, the reference's cycles to halt for n = 32 are
     written by hand in `scripts/cpu-runs.mjs`. `challenges.rs` runs the
     reference on `cpu3.rs`'s model and fails if the count differs.
   - Each run allows twice that count, rounded up to a hundred, and the
     text states the limit.

7. **Solutions, starters, tests,** as ADRs 0025, 0034 and 0041:
   - **Solutions:** 17 from four `reg8`s, two decoders of gates and four
     buffers, written in `scripts/challenges.mjs`. 18 a program in
     assembly beside its words in `scripts/cpu-runs.mjs`, held to
     `asm::cpu3` of its source by `challenges.rs`.
   - **Starters:** 17 the pins and the provided `reg8`. 18 a copy of its
     bench with an empty `program` ROM set to `cpu3`, and an 8-bit switch
     on `KEY`, so the user can run their program before checking it.
   - **Native tests:** every solution passes and every starter fails.
     - Each of these miswired register files fails: a read decoder that
       enables two buffers for one `rsel` (the step reads `X`, with its
       width); a write that ignores `we`; `wsel`'s two bits swapped; a
       register that loads on every edge.
     - For 18: a program that writes one term too many fails, one that
       stops one early fails, and one with only `ST` to fixed addresses
       passes.
     - For the width: `check.rs` reports `width` for a pin, an LED and a
       RAM byte. `challenges.test.ts` covers `showUnknown` at widths 1, 2,
       4 and 8, for `X`, `Z` and a mix.
   - **Playwright, the target:** each starter fails and each solution
     passes through the Check button. Challenge 17's miswired file with
     two buffers enabled shows its `X` in hex digits at the pin's width.
   - **The about page's** list of challenges grows from sixteen to
     eighteen, and the README's table counts them.

8. **Order of work.** Each step is one pull request:
   1. The mismatch's width: `check.rs`, the protocol, `showUnknown`, and
      their tests. No challenge yet.
   2. Challenge 17, with its solution, starter and tests.
   3. The `cpu3` bench: the shared module, the cut CPU, and the model test
      against it. No challenge yet.
   4. Challenge 18 and its count.
   5. The Playwright target, the about page, the README's table and the
      roadmap. It closes increment 3, and with it Phase 8.

   *As built (step 1):*
   - **`Mismatch.width`** is always serialized. A component check takes
     its output pin's width. A bench run takes the width of the part a
     name points to, an LED or a memory (`ram[16]` the RAM's word), from
     the bench's own description, by `ports_shape`.
   - **`showUnknown(value, width, unknown)`** takes the width before
     `unknown`, not after it as item 3 writes it, so `unknown` keeps its
     default of 0. With unknown bits it is the readout's `showValue`
     (`editor/document.ts`; since step 2 it calls it outright), so the
     report and the canvas's readout write them alike, and the shortcut
     comment about a narrow top digit is gone. A known value is still
     written in decimal.
   - **A digit with some bits unknown and the rest known is `X`,** as
     `hex` has it and item 3 says: an 8-bit value with only bit 0
     floating reads `0x0X`, not `0x0Z`. A digit reads `Z` only when all
     its bits float.
   - **Tests:** `tristate.rs` checks an 8-bit pin's width on a floating
     output. The bench tests in `challenges.rs` check width 1 for `halt`
     and 8 for `out`, a RAM byte and a screen byte. `challenges.test.ts`
     covers widths 1, 2, 4, 8 and 12, and a report at width 8.

   *As built (step 2):*
   - **`dff` is allowed,** unlike item 2. The parts check looks inside the
     provided `reg8` too, and it is built from flip-flops, as challenge
     15 allows `dff` for its `reg4`. A user can therefore build a register
     from flip-flops rather than use the one provided; the check reads
     behaviour, so both pass.
   - **The steps:** 66, from a model in `scripts/challenges.mjs`
     (`regfileSteps`). `q` is expected from step 8, once all four
     registers differ, and the model throws if a later step would read
     `q` while two are equal. The rule they follow: once `q` is checked,
     every `wsel` gets a write with `we` at 1 and an edge with `we` at 0,
     and every register is read after both. Without the edges at `we` 0,
     a write that ignored `we` for R2 alone passed; without a later write
     to R1, a register that also loaded on `wsel` 1 passed (the review
     found it).
   - **The solution** loads each register from a 3-input AND (`we` and
     the two `wsel` terms) and reads through four 8-bit buffers onto
     `q`.
   - **Native tests:** the solution passes and the starter fails. A write
     that ignores `we`, line 1 decoding `wsel` 2, a register loaded on
     every `we`, and one that also loads on `wsel` 1 fail. A read line that enables two buffers fails with one
     mismatch on `q`, width 8, its unknown bits `X`.
   - **Playwright:** challenge 17 joins 13 to 15 in the test that fails
     each starter and passes each solution through Check. Its starter's
     `q` is wired to nothing, so it reads ground, a known 0; the width in
     the browser is left to step 5's miswired file, as item 7 says.

   *As built (step 3):*
   - **No `cpu3-pieces.mjs`.** Reference CPU 3 is not the first CPU with
     parts added, as Reference CPU 2 is: it drops A, the phase gates and
     the jump logic. So `computer.mjs` cuts it from the example's own
     `components` and `pairs`, which `reference-cpu-3.mjs` now exports.
     The bench's parts (program ROM, RAM, I/O, devices), the LEDs and
     `irmerge`, which only feeds an LED, stay out. Each wire that crosses
     the cut maps to the pin it becomes, and the others go. A wire the
     map names but the sheet lacks stops the script, so the two cannot
     drift apart. The example sheets do not change.
   - **Renamed in the cut:** `pc` is `pcr` and `fetch` (the gate) is
     `fetchg`, as in the first CPU's cut, since the pins have those
     names. The sheet's clock part is the `clk` pin.
   - **The buses:** on the sheet the four buffers of a bus meet at its
     LED. In the cut they meet at the bus's first reader instead: the
     ALU's `a` for bus A, the B multiplexer's `a` for bus B.
   - **The slot's ROM** carries `isa: "cpu3"` already: `programDefinition`
     takes it, and the cpu3 bench's empty program passes it.
   - **`cpu3.rs`** loads `challenges/benches/cpu3.clockyard.json` and
     compares the cut CPU with the model after every cycle. It runs both
     examples' programs, three from the specification (a sum through a
     pointer; loads and stores through registers to `KEY`, `HEX`, `SPTR`
     and `SDATA`; two calls in a row) and 40 random programs of 128 cycles.
     Each cycle it checks that `bus_drivers` finds two buses, that each
     decoder enables one line, that each bus carries its register, that
     no step reports anything (so no bus conflict), and that every port
     is known except the buffers' outputs. Inside an instance
     `net_drivers` names only the instance, so the test finds nets by
     their ports.

   *As built (step 4):*
   - **The reference program** is not the loop of item 6. With all four
     registers in use (two terms, the pointer, n) there is none left for
     the `MOV` of a swap. So `R0` and `R1` take turns: each is written,
     then moves two terms on with `ADD`. The loop is unrolled by two and
     ends when `CMP R2, R3` finds the pointer at n. That is about five
     instructions a term. `challenges.rs` holds the budget to twice the
     model's count for 32 terms, rounded up to a hundred: 800 cycles.
   - **The words** sit beside the source in `scripts/cpu-runs.mjs`. The
     scripts have no assembler for Reference CPU 3, so `challenges.rs`
     holds them to `asm::cpu3` and checks the ROM's `isa` is `cpu3`.
     `program()` in `computer.mjs` now passes `isa` on.
   - **Too few, tested from n = 2.** The reference with its count one
     less fails the first run with n at least 2. With n = 1 its count
     starts at 0, and it writes until the count wraps, which fails too
     but for "too many". The test checks "too few" on the runs from 2.
   - **Playwright:** challenge 18's starter and solution go through Check
     now, beside 16's, rather than in step 5.
   - **From step 3's review:** `cpu3.rs` no longer exempts the buffers'
     `out` ports from the known check. Each is its bus's net, so every
     port must read known.

   *As built (step 5):*
   - **Playwright:** challenge 18's starter and solution went in with step
     4. This step adds challenge 17's file with line 0 of the read
     decoder also enabling R1's buffer. Reading R0 (`0x3C`) with R1
     (`0xA5`, written at step 5) differs in both nibbles, so the report says `q should be 60
     but is 0xXX`. The test edits the solution in memory and imports it.
   - **The about page** lists 17 and 18 and a done Phase 8. The README
     counts eighteen challenges. The roadmap marks Phase 8 done.

## Alternatives considered

- **A register file with two read ports,** as Reference CPU 3 has. That
  is eight buffers and two decoders with the same wiring twice. ADR 0043
  asks for one bus, and a second port teaches nothing the first does
  not.
- **Requiring buffers,** for example by not allowing AND and OR. The
  decoders need gates. The two ways to choose a value differ only on the
  sheet, not in behaviour, and the check reads behaviour.
- **Refusing a check on a bus conflict,** or naming the buffers in its
  report. A conflict already fails the step through its `X`. Naming the
  buffers would need the report to point into a bench the user never
  sees. The width makes the `X` readable, which is what ADR 0040 left
  open.
- **Sorting, or copying a block, for 18.** Those need data in RAM before
  the run, and a run can set only the key: the bench's RAM starts at 0.
  A table the program computes needs no preloaded data.
- **Multiplication, or decimal digits on `HEX`, for 18.** The first is
  the `multiply` example, and neither needs a pointer. The table is the
  one task here where `STR` through a register is the natural way.
- **Building Reference CPU 3 as a challenge,** as challenge 10 builds the
  first CPU. It would be the largest challenge by far, and most of it
  would be challenge 10 again. The register file is the part that is
  new.

## Consequences

- The challenge list grows to eighteen. 17 needs no engine change
  besides the mismatch's width. 18 needs a bench and the CPU's pieces in
  a shared module.
- Reference CPU 3 exists as two circuits, flat in its examples and cut in
  the `cpu3` bench, held to one model, as the first two CPUs are.
- Every mismatch report carries a width. Reports with unknown bits read
  differently, so tests that match their text change in step 1.
- Phase 8 ends with step 5. Not decided here: challenges beyond 18, and
  what Phase 9 holds.
