# 0050. Challenges 19 and 20: a 16-bit ALU made from bytes, and a sequence written above address 0x00FF

- Status: Accepted
- Date: 2026-12-30
- Depends on: ADR 0047 (the Phase 9 plan, increment 3); ADR 0049
  (Reference CPU 4); ADR 0046 (challenges 17 and 18, the `cpu3` bench);
  ADR 0041 (the run budget); ADR 0034 (bench challenges); ADR 0025
  (challenges)

## Context

ADR 0047 asks for two challenges on what Reference CPU 4 adds
(`docs/reference-cpu-4.md`):

- a component of its 16-bit data path;
- a program for Reference CPU 4, checked on a bench built around it, as
  challenges 16 and 18 are.

What exists to build on:

- **Challenge 9** is an 8-bit ALU: `A`, `B` and `sub` in, `Y`, `C` and `Z`
  out, with an 8-bit adder provided. No challenge has a data value wider
  than 8 bits.
- **Challenge 18** fills a table through a pointer. Its check cannot see
  the pointer: a program that uses `ST` to fixed addresses passes.
- **Benches** are `benchSheet` in `scripts/computer.mjs`, whose data path
  is 8 bits wide, round a CPU cut from its example. A trial cut of
  Reference CPU 4's exported parts and wires crosses at the same signals
  as Reference CPU 3's: `pc`, the instruction, the data address, the word
  stored, the word read and the write line. The wires that feed the
  address's high-byte check start at the data address, so that check
  falls outside the cut, with the I/O decoder.
- **The engine needs nothing new.** Pins, steps and memory words are
  already checked at any width up to 32.
- **A report calls every memory value a byte** ("RAM byte 16") and gives
  its address in decimal.

## Decision

1. **The two challenges.**

   | # | Build | Checked by |
   |---|-------|------------|
   | 19 | `alu16`: add, subtract and load a high byte, on 16 bits, from 8-bit parts | Steps on its pins, chosen where the two bytes meet |
   | 20 | A program, in the ROM of a component `program`, for Reference CPU 4, that writes a Collatz sequence at `0x0100` and up | Runs on a new bench, `cpu4`, by RAM words and `halt` |

2. **19, the 16-bit ALU.**
   - **Pins,** named as challenge 9's: inputs `A` and `B` (16 each), `sub`
     and `high` (1 each); outputs `Y` (16), `C` and `Z` (1 each).
   - **Behaviour:**
     - `high` 0: `Y` is `A + B`, or `A − B` when `sub` is 1, modulo
       65,536. `C` is the carry out of bit 15; when subtracting it is 1
       when nothing is borrowed.
     - `high` 1: `Y` is `A` with its high byte replaced by `B`'s low
       byte, which is what `LDH` does. `C` is not checked, and `sub` is 0.
     - `Z` is 1 when all 16 bits of `Y` are 0, whatever `high` is.
   - **Allowed parts:** gates, split and merge, as in 9. `adder8` and
     `mux8` are provided, the CPUs' own blocks. There is no 16-bit adder,
     so the user joins two.
   - **What it teaches** is what widening a data path costs: the low
     byte's carry feeds the high byte, `Z` needs both bytes, and `LDH`
     mixes a byte of each operand.
   - **The text** says that Reference CPU 4 builds its adder this way, and
     that it makes `LDH`'s value beside its ALU, not in it. It also says
     that `C` is not checked while `high` is 1, and that `sub` and `high`
     are never 1 together.
   - **The steps:**
     - carries and borrows across bit 8 and out of bit 15, and sums that
       have neither;
     - `Y` as each single bit in turn, so `Z` must read all sixteen;
     - `Y` equal to 0 by adding, by subtracting and by `high`, the last
       with `A + B` not 0 (`A` 0x5500, `B` 0x1200), so `Z` must read `Y`
       and not the adder;
     - `high` with a value in `B`'s high byte, which must be ignored, and
       in `A`'s, which must be replaced; and loading 0 over a low byte
       that is not 0, where `Z` is 0.

3. **20, the sequence.**
   - **The task:** the key holds n, at least 1. From n, each term is half
     the one before if that is even, or three times it plus 1 if odd. The
     program writes n and every term after it, up to and including the
     first 1, at `0x0100`, `0x0101` and so on, then halts. From 7 that is
     7, 22, 11, 34, 17, 52, 26, 13, 40, 20, 10, 5, 16, 8, 4, 2, 1.
   - **Why this program:** it needs what Reference CPU 4 adds.
     - Terms pass 255: from 255 they reach 13,120. No n that fits the key
       takes a term past 13,120, so nothing wraps.
     - The table is above `0x00FF`, where only `STR` reaches, through a
       16-bit register. So unlike 18, a program with `ST` to fixed
       addresses cannot pass. `LDI` then `LDH` is the usual way to make
       the address, but the check cannot see it: `LDI R1, 255` then
       `ADI R1, 1` does as well. The text does not say `LDH` is checked.
     - Its length is not known in advance. The loop ends on a value, not
       a count.
   - **The runs:** keys 1, 2, 7, 39, 135 and 255, with 1, 2, 17, 35, 42
     and 48 terms. 1 must halt at once. 39, 135 and 255 pass 255. Each run expects
     `halt` and the 64 words from `0x0100`: the terms, then zeros, so one
     term too many fails. The expected words are computed from the rule in
     `scripts/cpu-runs.mjs`, not from a model.
   - **Why 135 is there:** without it, a program that only stores constants
     chosen by the key passes. The sequences share their ends, and one
     written that way took 231 words of the ROM's 256. With 135 the same
     method takes 316. That is evidence, not proof, that no such program
     fits.
   - **RAM below `0x00F0` is not checked,** so a program may keep values
     there. The text says so.
   - **The text** carries Reference CPU 4's instruction table, as 18's
     carries Reference CPU 3's. It says that `LDI` clears the high byte,
     so `LDH` comes second, and that the ROM is set to Reference CPU 4's
     instruction set.
   - **Allowed parts:** only a `rom` in `program`, as in 11, 16 and 18.

4. **The run budget.** A trial reference program has 18 words. On the
   native model it halts after 950 cycles for n = 255, the longest run.
   - Each run allows twice the reference's longest count, rounded up to a
     hundred, as for 16 and 18: 1,900 cycles with that program.
     `MAX_RUN_CYCLES` stays at 4,000. `challenges.rs` holds the number to
     the model.
   - **Some n take longer than that.** 27, the example usually given,
     has 112 terms and takes 2,258 cycles; 231 and 235 take 2,576, the
     most of any key. Twice either is over 4,000, so no run uses them. The
     text says the check starts from numbers with at most 48 terms and
     gives the limit, so a correct program that is slow for 27 is not a
     surprise.

5. **The `cpu4` bench.**
   - **`bench-cpu4`** is cut from `reference-cpu-4.mjs`'s exported parts
     and wires by the function that cuts `bench-cpu3`, given each CPU's
     parts left out and pins. `din`, `dout`, `addr` and `out` are 16 bits
     wide.
   - **`benchSheet`** gains the 16-bit data path for this bench: a RAM of
     65,536 words of 16 bits, `HEX` and the read bus at 16 bits, bytes
     read from the key, the screen and its pointer extended with a high
     byte of 0, and the low byte of `dout` split off for the screen and
     its pointer. The I/O decoder reads the low byte of `addr` and is
     gated by the high byte being 0. The bench owns the 16-bit blocks,
     which `reference-cpu-4.mjs` exports for it. The other benches' files do not change, and `--check` holds them.
   - **`cpu4.rs`** holds the cut CPU on the bench to the model over both
     examples' programs, the specification's sum through a pointer, loads
     and stores at every device and at the same low bytes under another
     high byte, and 40 random programs of 128 cycles. The checks each
     cycle are those `cpu3.rs` makes on its bench, but for the RAM, which
     is too large to compare every cycle. As on the sheet (ADR 0049 item
     10), that is the words written so far and the one addressed each
     cycle, and the whole RAM at each program's end.

6. **A memory word in a report.** A mismatch in a memory wider than 8 bits
   reads "RAM word 0x0100 should be 7 but is 0". Bytes read as they do
   now. The mismatch already carries its width (ADR 0046), so only
   `named` in `apps/web/src/storage/challenges.ts` and its call change. Without it the
   report would say "RAM byte 256" for the address the text calls
   `0x0100`.

7. **Solutions, starters, tests,** as ADR 0046 item 7:
   - **Solutions:** 19 in `scripts/challenges.mjs`; 20 a program beside
     its words in `scripts/cpu-runs.mjs`, held to `asm::cpu4` of its
     source by `challenges.rs`.
   - **Starters:** 19 the pins and the provided parts. 20 a copy of its
     bench with an empty `program` ROM set to `cpu4`, and an 8-bit switch
     on `KEY`.
   - **Native tests:** every solution passes and every starter fails.
     - Each of these ALUs fails: the low byte's carry left out; the high
       adder's carry in taken from `sub`; `C` taken from the low adder;
       `Z` from one byte only; `Z` from the adder and not `Y`; `high` taking `B`'s high byte; `high`
       losing `A`'s low byte.
     - For 20, these programs fail: one that writes a term after the 1;
       one that stops before writing the 1; one that leaves out `LDH`, so
       its table starts at 0.
   - **Lists kept by hand:** `challenges/README.md`, its table and its
     benches; the names in `challenges.rs`; and in
     `challenges.test.ts` the names and the bench challenges whose text
     has paragraphs. Each changes in the step that adds the file.
   - **Playwright, the target:** each starter fails and each solution
     passes through the Check button, and 20's failing starter names
     `0x0100`.
   - **The about page** and the README count twenty challenges.

8. **Order of work.** Each step is one pull request:
   1. Challenge 19, with its solution, starter and tests.
   2. The `cpu4` bench and the model test against it. No challenge yet.
   3. Challenge 20, its count, and the memory word in a report.
   4. The about page, the README and the roadmap. It closes increment 3,
      and with it Phase 9.

   Each challenge's Playwright test goes in with the challenge.

   *As built (step 1):*
   - **The adder provided is challenge 9's,** with its full adder, since
     the user built that one in challenge 5 and used it in 9. The
     multiplexer is the CPUs' `mux8`.
   - **61 steps.** No step sets `sub` and `high` together, and none with
     `high` 1 expects `C`. Eight wrong ALUs fail: those of item 7, with
     `Z` from one byte tried for each byte.

   *As built (step 2):*
   - **One cut for both sheets:** `cutDefinition` in `scripts/computer.mjs`
     takes a sheet's parts and wires, the parts left out and the width.
     The `cpu3` bench it writes is the same as before.
   - **The bench's read bus is the sheet's:** the devices' bytes are
     chosen first and extended once, then `HEX`, then RAM or a device.
   - **`cpu4.rs`** runs the bench through the same `Run` as the sheet, with
     a reader of its own and the clock set as a switch. It stores to and
     loads from each device and the RAM at its low byte under each bit of
     the high byte.

   *As built (step 3):*
   - **The reference** is the trial program of item 4: 18 words, 950 cycles
     from 255, so the limit is 1,900. The text gives 27's 112 terms as an
     example of a sequence the check leaves out.
   - **`challenges.rs`** checks both table challenges' solutions and budgets
     with one function. Besides the wrong programs of item 7, it passes a
     program that makes the address without `LDH`, as item 3 says it must.

## Alternatives considered

- **The memory map for 19:** decode a 16-bit address, gate the RAM's
  write, and extend each device's byte. It is as particular to Reference
  CPU 4, but challenge 12 already decodes device addresses. The ALU meets
  the byte boundary in three ways, and follows on from challenge 9.
- **Only the 16-bit adder for 19.** Two provided adders and one wire
  between them is too little for the nineteenth challenge.
- **Not providing `mux8` in 19.** The user has built wider choices since
  challenge 9; building two more teaches nothing about 16 bits.
- **Fibonacci again for 20, at 16 bits, or a table of squares.** Both are
  challenge 18 with wider words: a counted loop and a pointer.
- **A 16-bit multiplication for 20.** It is the `multiply-16` example.
- **Also asking for the largest term on `OUT`.** It would add a 16-bit
  comparison, but it is a second task, and the table already checks the
  values.
- **Raising `MAX_RUN_CYCLES` to include 27.** It would need about 4,600
  cycles for one run. 255 has a higher peak in fewer than half the terms.

## Consequences

- The challenge list grows to twenty, with no engine change and no new
  file format.
- Reference CPU 4 exists as two circuits, flat in its examples and cut in
  the `cpu4` bench, held to one model, as the other three are.
- `benchSheet` has two data path widths to keep.
- Phase 9 ends with step 4. Not decided here: challenges beyond 20, and
  what comes after Phase 9.
