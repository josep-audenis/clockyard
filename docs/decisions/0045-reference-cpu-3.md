# 0045. Reference CPU 3: an 8-bit CPU with four registers

- Status: Accepted
- Date: 2026-12-14
- Depends on: ADR 0043 (the Phase 8 plan, increment 2); ADR 0044 (bus
  conflicts named, built); ADR 0019 (the reference CPU, its assembler and
  the program editor); ADR 0036 (Reference CPU 2 and its stack); ADR
  0035 (four-state signals and tri-state buffers); ADR 0022 (memory-mapped
  I/O); ADR 0039 (computers
  laid out in regions); ADR 0020 item 3 (an instruction set changes in
  its specification first)

## Context

ADR 0043 makes Reference CPU 3 Phase 8's second increment: "an 8-bit
CPU with registers", whose registers share a bus through tri-state
buffers, specified first in `docs/reference-cpu-3.md`, with an assembler,
a generator and a model as the first two have. It leaves this ADR to
choose the number of registers, the encoding, and how the program editor
knows which instruction set a ROM holds. Its target: an example that uses
every register, such as a multiplication by shifts and adds, runs in the
browser and halts with the right product; each region fits the canvas at
100% when jumped to; the model and the circuit agree on every
instruction of a generated test program.

What there is to build on:

- **Two CPUs, one instruction set family.** Reference CPU 2 is the first
  with eleven instructions added in its reserved opcodes (ADR 0036). One
  assembler serves both; after Assemble the editor counts the
  instructions only Reference CPU 2 runs, since it cannot know which CPU
  a ROM feeds.
- **Both have one accumulator.** Every value passes through `A` and
  memory: a loop over a table keeps its pointer, its count and its sum in
  RAM, and reloads each one every round.
- **No indirect addressing.** ADR 0036 left it out because a read through
  a pointer held in RAM is two RAM reads. A pointer held in a register is
  one.
- **The instruction word is 16 bits,** which ADR 0043 keeps: the program
  ROM is 256 words of 16 bits, and the program editor assembles for any
  16-bit ROM (ADR 0019).
- **Tri-state buffers and bus conflicts.** A bus driven by buffers runs on
  the engine's four-state path, about a third slower than the two-state
  one (ADR 0035). When two enabled buffers disagree, the editor now names
  them (ADR 0044).
- **Generated sheets laid out in regions** of at most 44 × 40 cells, with
  net labels between them and a note titling each (ADR 0039). The first
  CPU's sheet is 81 parts; the second's 117.
- **The second CPU runs at 83% of the first natively,** and both hold the
  editor's 10,000 cycles per second setting in the browser
  (`docs/performance.md`).

## Decision

1. **A third CPU beside the first two,** not an extension of either. It
   has its own specification, `docs/reference-cpu-3.md`, its own
   instruction set and assembly language, its own generated example and
   its own tests. The first two keep their behaviour, examples and
   challenges, unchanged. It is called **Reference CPU 3**.

2. **What it keeps from the first two.** The specification says so in a
   few lines and gives only what differs:
   - 8-bit data; Harvard; a program ROM of 256 words of 16 bits; a data
     RAM of 256 bytes, of which `0xF0`–`0xFF` are the same devices (ADR
     0022: `KEY`, `SPTR`, `SDATA`, `HEX`), reached by every load and
     store.
   - **Timing:** two cycles an instruction, fetch then execute, so "after
     `2k` cycles, `k` instructions have executed" holds; the same halted
     state; the same status outputs, Fetch and Halted, for *Run until*.
   - **Flags** `Z` and `C`, set as the first CPU sets them (carry, no
     borrow), and kept by any instruction that does not say it sets them.
   - **The return stack of Reference CPU 2:** 16 bytes of its own, a
     4-bit `SP`, `CALL n` and `RET` with the same rules (wrapping, nothing
     detected). The `OUT` register, written by `OUT`.
   - **Reset:** every register, RAM byte, stack byte and device register
     is 0.

3. **Four registers, `R0` to `R3`,** 8 bits each, in place of `A`. All
   four are alike: none is wired to 0 or reserved for anything.
   - Eight would fit the word too, since no instruction uses `s` and `n`
     together. Four is chosen for the sheet: each bus has four buffers,
     not eight, and its decoder is 2-to-4, not 3-to-8 built from gates, so
     the register file stays readable in its region (ADR 0039) and is one
     a learner can build in challenge 17.
   - Four is enough for the target: a multiplication by shifts and adds
     keeps its multiplicand, multiplier, product and count in registers,
     one each, with no RAM.

4. **The instruction word:**

   ```
    15     12 11  10 9    8 7               0
   +---------+-------+------+-----------------+
   | opcode  |   r   |  s   |        n        |
   +---------+-------+------+-----------------+
   ```

   `r` is the register an instruction writes or stores, `s` the second
   register it reads, `n` an immediate value, a RAM address or a ROM
   address. A jump uses bits 11–8 as one 4-bit condition instead. A
   register operation uses bits 3–0 of `n` to choose the operation. Bits
   an instruction does not use are ignored by the CPU, and the assembler
   writes 0 there.

   | Opcode | Fields used | Mnemonic | Effect | Z | C |
   |--------|-------------|----------|--------|---|---|
   | `0x0` | – | `NOP` | nothing | – | – |
   | `0x1` | `r`, `n` | `LDI r, n` | `r ← n` | set | – |
   | `0x2` | `r`, `n` | `LD r, n` | `r ← RAM[n]` | set | – |
   | `0x3` | `r`, `n` | `ST r, n` | `RAM[n] ← r` | – | – |
   | `0x4` | `r`, `s` | `LDR r, [s]` | `r ← RAM[s]` | set | – |
   | `0x5` | `r`, `s` | `STR r, [s]` | `RAM[s] ← r` | – | – |
   | `0x6` | `r`, `s`, op 0 | `MOV r, s` | `r ← s` | set | – |
   | `0x6` | `r`, `s`, op 1 | `ADD r, s` | `r ← r + s` | set | carry |
   | `0x6` | `r`, `s`, op 2 | `SUB r, s` | `r ← r − s` | set | no borrow |
   | `0x6` | `r`, `s`, op 3 | `AND r, s` | `r ← r and s` | set | – |
   | `0x6` | `r`, `s`, op 4 | `OR r, s` | `r ← r or s` | set | – |
   | `0x6` | `r`, `s`, op 5 | `XOR r, s` | `r ← r xor s` | set | – |
   | `0x6` | `r`, `s`, op 6 | `CMP r, s` | the flags of `r − s`; `r` kept | set | no borrow |
   | `0x6` | `r`, op 7 | `SHL r` | `r` shifted left, a 0 in at bit 0 | set | old bit 7 |
   | `0x6` | `r`, op 8 | `SHR r` | `r` shifted right, a 0 in at bit 7 | set | old bit 0 |
   | `0x6` | op 9–15 | (reserved) | nothing | – | – |
   | `0x7` | `r`, `n` | `ADI r, n` | `r ← r + n` | set | carry |
   | `0x8` | `r`, `n` | `SBI r, n` | `r ← r − n` | set | no borrow |
   | `0x9` | `r`, `n` | `CPI r, n` | the flags of `r − n`; `r` kept | set | no borrow |
   | `0xA` | `r`, `n` | `ANI r, n` | `r ← r and n` | set | – |
   | `0xB` | cond 0, `n` | `JMP n` | `PC ← n` | – | – |
   | `0xB` | cond 1, `n` | `JZ n` | if `Z`: `PC ← n` | – | – |
   | `0xB` | cond 2, `n` | `JNZ n` | if not `Z`: `PC ← n` | – | – |
   | `0xB` | cond 3, `n` | `JC n` | if `C`: `PC ← n` | – | – |
   | `0xB` | cond 4, `n` | `JNC n` | if not `C`: `PC ← n` | – | – |
   | `0xB` | cond 5–15 | (reserved) | nothing: never taken | – | – |
   | `0xC` | `n` | `CALL n` | push `PC`, then `PC ← n` | – | – |
   | `0xD` | – | `RET` | pop into `PC` | – | – |
   | `0xE` | `r` | `OUT r` | `OUT ← r` | – | – |
   | `0xF` | – | `HLT` | `H ← 1` | – | – |

   "op" is bits 3–0 of a register operation, "cond" bits 11–8 of a jump.
   So `ADD R2, R0` is `0x6801`: opcode `0x6`, `r` = 2 and `s` = 0 in bits
   11–8 (`0b1000`), op 1.

   - **Bits not used are ignored:** `SHL` and `SHR` ignore `s` and bits
     7–4; every register operation ignores bits 7–4; `LDR` and `STR`
     ignore `n`; `OUT` ignores `s` and `n`; a jump ignores nothing else;
     `CALL` ignores bits 11–8; `NOP`, `RET` and `HLT` ignore all but the
     opcode. The disassembler shows a word the assembler would not write
     with the raw word in a comment (`SHL R1 ; 0x6517`), as `crates/asm`
     does now, so a listing still assembles to a program that behaves the
     same.
   - **"No borrow"** is `C ← 1` if `r ≥` the second operand (`s` or `n`),
     unsigned, before the subtraction: for `SUB`, `SBI`, `CMP` and `CPI`.
     So `CMP r, r` sets both `Z` and `C`.
   - **After reset** `Z` and `C` are 0, as on the first two, though every
     register is 0; a `JNZ` that comes first is taken.
   - **One rule for `Z`:** every instruction that writes a register sets
     `Z` from the value written, and `CMP` and `CPI` set it from the
     difference. So a load sets `Z`, as `LDI` and `LDA` do on the first
     CPU.
   - **`LDR` and `STR` read and write through a register,** in one RAM
     access, so a loop over a table keeps its pointer in a register. They
     reach the devices as `LD` and `ST` do.
   - **`CMP` and `CPI`** set the flags without writing, so a loop's
     bound does not cost a register. `JNC` makes "if `r < n`" one jump.
   - **Reserved encodings do nothing,** as on the first CPU: a register
     operation `0x9`–`0xF` changes no register and no flag, and a jump
     with condition 5 to 15 is not taken.
   - **`ANI` without `ORI`:** clearing bits with a mask is what loops
     and tests do most (a low bit, a nibble); setting them is an `OR` with
     a register holding the mask, one `LDI` more, which a routine that
     sets pixels loads once.
   - **Not added:** `ORI`, `XRI`, push and pop, a rotate, indexed
     addressing (`n + s`), jumps through a register. Each is a few
     instructions without it, and each costs a part or a control bit on a
     sheet that already grows (item 6).

5. **Its own assembly language, and the ROM says which.**
   - **Syntax:** as the first CPU's (labels, `;` comments, decimal, `0x`
     and `0b` numbers, case-insensitive), with registers written `R0` to
     `R3` and operands separated by a comma: `ADD R2, R0`, `LDI R3, 8`,
     `LDR R1, [R2]`, `JNC skip`. `R0` to `R3`, in any case, are register
     names and cannot be labels in this set. `crates/asm` gains the set,
     and its disassembler; an operand of the wrong kind (`ADD R1, 5`,
     `LDI 5`, `JMP R1`) is an error that names what the instruction
     takes.
   - **The engine's boundary:** `sim-wasm`'s `assemble` and `disassemble`
     take the set, and the worker passes it. The count of instructions only
     Reference CPU 2 runs is given for the first set only.
   - **A ROM part gains a property, `isa`:** absent for the first two
     CPUs' set, as every ROM is today, or `"cpu3"`. A ROM saved without it
     reads as before, and the file format moves to version 14. Reading a
     file, `isa` on a part that is not a ROM, or any value but `"cpu3"`,
     is an error, as the other properties are checked. It belongs to the
     editor, not the engine: it is not in the circuit description, so
     changing it neither reloads nor resets. Links, copy and paste, and
     ROMs inside component definitions carry it as they carry `source`.
   - **The program editor shows an "Instruction set" choice** above the
     assembly: "Reference CPU 1 and 2" or "Reference CPU 3". Assemble
     uses the ROM's set, and so do the listing and the check that the
     words still match the source.
   - **Changing the choice changes nothing else.** It is one undoable
     edit of the property; the words and the source stay as they are, and
     the listing and the check follow the new set at once. A source
     written for the other set then shows as no longer assembling, or the
     words as not matching it, until the user assembles. Many mnemonics
     read the same in both sets and give other words (`JMP 5` is
     `0x8005` in the first, `0xB005` in the third), so the notes say what
     happened: "These words were assembled for the other instruction set:
     Assemble to write them for this one." when the source assembles in
     both, and, when it fails in the chosen set but assembles in the
     other, "This is Reference CPU 3 assembly: choose that instruction
     set." (or the first set's name). The status after Assemble, and the
     note that names the specification pages, follow the set too. So a
     program is never assembled for another machine without the user
     saying so, and a source pasted into a ROM still set for the first
     two says why it fails.
   - **The Reference CPU 2 count stays.** The first two CPUs still share
     one set, and the editor still cannot tell which of them a ROM feeds.
     ADR 0043's consequence that this warning "is replaced by the choice"
     is narrowed: the choice is between families, and the count stays
     within the first.
   - The examples and benches for Reference CPU 3 set `isa` on their ROM.

6. **The circuit,** `examples/reference-cpu-3.clockyard.json`, generated
   by `scripts/reference-cpu-3.mjs`, which reuses what the first two's
   generators share (`cpu-pieces.mjs`, `cpu2-pieces.mjs`) where it fits.
   - **The register file on two read buses.** Bus `A` carries the
     register `r` names and bus `B` the one `s` names. Each bus has four
     tri-state buffers, one per register, enabled by a 2-to-4 decoder of
     its field. The enables follow `IR` alone, so exactly one buffer
     drives each bus once a settle ends: at reset `IR` is 0 and `R0`
     drives both, and during a fetch `IR` still holds the word executed.
     A learner who wires a decoder wrong is told which buffers are in
     conflict where their values differ (ADR 0044).
   - **One write port.** The value written comes through a multiplexer
     (`n`, the RAM or device byte, the ALU's result, bus `B` for `MOV`);
     register `r` loads it when the instruction writes, by its decoder
     ANDed with the write signal. Multiplexers here, not a third bus:
     ADR 0036's reasons hold, and the two read buses already show what a
     shared bus is.
   - **The ALU** takes bus `A` and a second operand, bus `B` or `n`. The
     RAM's address is `n` or bus `B` (for `LDR` and `STR`); its data in
     is bus `A`.
   - **Control:** one ROM, as Reference CPU 2's, addressed by what
     decides the control word: the opcode, and bits 3–0 for a register
     operation or bits 11–8 for a jump. Opcodes that use neither field
     must not depend on it (masked, or their word repeated), and a jump's
     condition needs `Z` and `C` as well. The step chooses how, and
     whether `MOV` takes bus `B` straight into the write multiplexer or
     through the ALU.
   - **Regions** as ADR 0039 lays out: Clock and phase; Fetch; Control;
     Registers (the four, the two buses and their decoders); ALU; Memory
     and I/O; Devices; Stack. The generator checks them as the first
     two's do, and the layout test covers the new sheet. Each fits the
     canvas at 100% when jumped to. Registers holds the most (four
     registers, eight buffers, two decoders made of gates, the write
     enables); the step may split it in two, such as Register file and
     Read buses, if it does not fit.
   - **Its own program** in the example's ROM, with `isa` set: a loop
     that reads `KEY` and writes it to `HEX` and `OUT` through the
     registers, running until reset, so the CPU can be watched and timed.
   - **Speed** is recorded, not gated on a number the benchmarks' noise
     would decide: in one browser session the three CPUs' examples run in
     turn at the 10,000 setting, each running its own endless loop (for
     Reference CPU 3, the program above), and Reference CPU 3 must hold it (at
     least 95% of the first CPU's median). Its native cycles per second
     go in `docs/performance.md` beside the first two's. The buses put it
     on the four-state path, so it is expected to be slower than the
     second.

7. **The example,** the target: `examples/multiply.clockyard.json`, on
   Reference CPU 3. A program that multiplies two bytes by shifts and
   adds, using all four registers: `R0` the multiplicand, shifted left;
   `R1` the multiplier, shifted right, its low bit into `C`; `R2` the
   product; `R3` the count of bits left. It writes the product to `HEX`
   and `OUT` and halts. The factors are two `LDI`s at the top, 13 and 11
   to start (143, `0x8F`, on `HEX`). Its notes say which register holds
   what, to step it one instruction at a time and watch `R2` grow, and to
   change the two `LDI`s and Assemble again.

8. **Tests,** as for the first two:
   - A model of Reference CPU 3 written from its specification, in the
     native tests (`crates/sim-core/tests/cpu3.rs`).
   - Programs run on the circuit and the model together, compared after
     every cycle (every register, the flags, `SP`, the stack, RAM and
     devices). Among them: every register operation with every flag both
     ways; each of the sixteen `r`, `s` pairs, `r = s` included;
     `LDR` and `STR` through each register, to the devices too; every
     jump condition taken and not; the reserved encodings against `NOP`;
     the stack's corner cases as for Reference CPU 2; 200 random
     programs; and the example.
   - **The buses:** every cycle of every program on the circuit reports
     no `busConflict`, and each bus's four enables are exactly one, as the
     `bus` benchmark's test checks: a conflict is reported only where the
     drivers' values differ, and every register starts at 0.
   - The assembler: the specification's examples, every mnemonic, each
     kind of operand error, and a round trip through the disassembler.
   - Playwright: the program editor's choice (step 2); the example runs
     to its halt with 143 on `HEX` (step 4).

9. **Order of work.** Each step is one pull request:
   1. `docs/reference-cpu-3.md`: the machine, the instruction set, the
      assembly language and the example's program, marked as designed
      and not built.
   2. The assembler, `sim-wasm`'s `assemble` and `disassemble` taking the
      set, the `isa` property and the program editor's choice and notes,
      with format 14; the model, with tests of its own against programs
      worked out by hand. No circuit yet.
   3. The circuit and its generator, laid out in regions, with its own
      `KEY` loop in its ROM, held to the model, and its speed recorded
      with the three CPUs timed in the browser.
   4. The multiplication example and the Playwright target. Then the
      about page, the README, `docs/simulation-model.md` where it lists
      the CPUs, and the roadmap.

   *As built (step 2):*
   - **`crates/asm`** shares its first pass (labels, lines, the ROM's
     size) between the two languages; `asm::cpu3` reads operands
     between commas and checks them in the specification's order. A
     test assembles every word's disassembly back to a word with the same
     effect, all 65,536 of them.
   - **`sim-wasm`'s `assemble` and `disassemble`** take the set, `""` or
     `"cpu3"`, and refuse any other; the worker passes the ROM's.
   - **The program editor** shows the choice above the assembly. Errors
     from assembling in one set are cleared when the set changes. When
     Assemble fails in the chosen set and the source assembles in the
     other, the errors end with "This is Reference CPU 3 assembly: choose
     that instruction set." (or the first set's name).
   - **Format 14** reads and writes `isa`; `setIsa` is one undoable edit
     that keeps the words and the source.
   - **The model** is `crates/sim-core/tests/common/cpu3.rs`, held by
     `tests/cpu3.rs` to results worked out by hand: the page's three
     programs, every flag rule each way, `r = s`, loads and stores through
     a register to the devices, every jump condition, the stack, words
     with ignored bits set, and the reserved encodings.

   *As built (step 3):*
   - **The control ROM** is addressed by the opcode, `sel`, `Z`, `C` and
     Execute: 11 bits, 2,048 words of 19 lines. `sel` is bits 3–0 for
     opcodes 0–7 and bits 11–8 for 8–F, chosen by bit 15 alone; a word
     that uses neither is repeated over all sixteen. A jump's condition is
     worked out in the ROM from `Z` and `C`, so no gate decides it. With
     Execute in the address, the word is 0 outside the execute cycle, and
     no line needs an AND with the phase: seven gates fewer than the
     first CPU's way, and Reference CPU 2's `CALL` and `RET` gates go too.
   - **`MOV` and `LDI`** take one path: `W` is the ALU's `B` (bus `B`, or
     `n`), so `MOV` needs no input of its own on the write multiplexer.
   - **The data address multiplexer** (`n`, or bus `B` for `LDR` and
     `STR`) is in the ALU region, beside `B`, which takes the same two:
     Memory and I/O then keeps the first CPU's wiring, with `addr` where
     it had `n`.
   - **Twelve regions,** not eight: the ADR's, with the registers split
     into Registers (the four, their write enables and the eight buffers)
     and Decoders (two 2-to-4 decoders of gates, each with its own split
     of `IR`'s high byte), and Reference CPU 2's Logic unit and Shifts,
     and Write and Z (`W`, and `Z` from an 8-input NOR). 134 parts.
   - **Tests** (`crates/sim-core/tests/cpu3.rs`): every program runs on
     the circuit and the model, compared after every cycle. Each cycle
     also checks that each decoder enables exactly one buffer, that each
     bus LED shows the register its field names, that no net but a
     disabled buffer's own output is unknown, and that the cycle reports
     no diagnostic, a bus conflict included. Added to step 2's: the
     sixteen `r`, `s` pairs, each register as a pointer to RAM and every
     device, the stack's corner cases, 200 random programs and the
     example's program. Corrupting one decoder wire fails them.
   - **The sheet's program** reads `KEY` and writes `HEX` through `R1`
     and `R2` holding their addresses (`LDR`, `STR`), not by `LD` and
     `ST` to fixed addresses as the spec first had it, so the program
     the sheet opens with uses two registers, both buses and the
     address multiplexer; the spec's example is now this one.
   - **Speed:** at the 10,000 setting, the three CPUs in turn in one
     browser session, four rounds: medians of 10,013, 10,019 and 9,983
     cycles per second, 99.7% of the first CPU's. Natively about 367,000
     ticks per second, 47% of the first CPU's (`docs/performance.md`).

   *As built (step 4):*
   - **`examples/multiply.clockyard.json`** is the CPU's sheet with the
     specification's program in its ROM, written by
     `scripts/reference-cpu-3.mjs` beside the CPU's own file, as Catch 2
     is beside Reference CPU 2; `--check` holds both.
   - **The native test** checks that its words are its source as
     assembled and the thirteen the specification lists, then runs it
     on the circuit and the model together: it halts after 100 cycles
     with 143 on `HEX` and `OUT` and `R0` to `R3` at 0, 0, 143 and 0.
   - **Playwright** opens it from the Examples list, runs it until
     Halted lights and reads cycle 100, `8F` on the two digits and 143
     on `OUT`. It is in the layout and wiring tests with the others.
   - **`docs/simulation-model.md`** names no CPU, so it is unchanged;
     the README, `examples/README.md`, `CONTRIBUTING.md`'s generated
     files, the about page and the roadmap list the third CPU.

## Alternatives considered

- **Reference CPU 2 with registers added,** a superset again. Its
  encoding has no room: bits 11–8 already choose among its eleven, and a
  register field would have to come from the 8-bit operand. A third
  family is what ADR 0043 expected ("the program editor no longer
  assumes one family").
- **Eight registers.** They fit the word (opcode, a 3-bit `r` and an
  8-bit `n` is 15 bits; with `s` and an op it is 14). But each bus would
  have eight buffers and a 3-to-8 decoder, doubling the register file the
  sheet shows and challenge 17 asks a learner to build, for registers the
  target and Catch-sized programs do not need.
- **Two registers.** Fits easily, but the target's loop would keep two
  of its four values in RAM again, which is what the accumulator CPUs
  already do.
- **One bus for both operands,** an ALU with a latch in front, read in
  two cycles. Real machines of the brief's era did this. It needs a third
  cycle for every register operation, breaking "two cycles an
  instruction" that the editor's instruction step relies on (ADR 0019).
- **A third bus for writes,** the write data put on a bus by tri-state
  buffers too. More buffers to enable from the phase, so control can put
  two on at once by design and not only by mistake. Item 6 keeps buses
  where the enables follow `IR` alone.
- **The assembler guesses the set from the source.** `ADD 5` and
  `ADD R1, R2` differ, but `NOP`, `HLT`, `JMP` and `CALL` read the same in
  both, and a ROM of words with no source (imported, or edited directly)
  gives nothing to guess from. The listing must know too.
- **A directive in the source** (`.cpu 3`). The words, the listing and
  the check need the set when there is no source, and a directive can be
  deleted by mistake without the words changing.
- **The set chosen in the editor only, not saved.** A reopened file would
  show its listing in the wrong set until the user chose again.
- **Three choices, one per CPU,** with assembling for the first an error
  when a program uses Reference CPU 2's instructions. Every ROM saved
  today would then need a set: the first's would refuse Catch 2, so the
  default would be the second's, which is today's behaviour under
  another name. Two choices change nothing for files that exist.
- **Indexed addressing (`n + s`).** One more adder on the address path,
  and `LDR` and `STR` with an `ADD` before them reach any table entry.

## Consequences

- There are three instruction sets in two families to keep, and two
  assembly languages. The editor shows which one a ROM holds.
- The file format moves to version 14; older files open unchanged.
- Reference CPU 3 is the first reference sheet with tri-state buffers,
  so it is the first to run on the four-state path; its speed is
  recorded, and the 10,000 setting must hold.
- A one-bus version of its register file is what challenge 17 asks a
  learner to build (ADR 0043 item 2.3), and the bus conflict diagnostic is what a learner
  sees when its decoders are wrong.
- Programs keep values in registers and reach tables through a pointer,
  so the example's loop has no RAM traffic; larger programs than Catch 2
  fit the 256-word ROM more easily.
- Not done here: a 16-bit CPU, push and pop, indexed addressing,
  interrupts, `ORI` and `XRI`.
