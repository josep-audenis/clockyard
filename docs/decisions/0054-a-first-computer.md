# 0054. A first computer

- Status: Proposed
- Date: 2027-01-01
- Depends on: ADR 0051 (the Phase 10 plan, increment 3); ADRs 0012,
  0018, 0019, 0021, 0039, 0052, 0053

## Context

ADR 0051 asks for the smallest machine that fetches, executes and jumps.
It is drawn as a block diagram of a few chips, each opened live, and its
instruction set is its own, held in the file as a table. This ADR chooses
its width, its registers, its program and a limit on its parts.

The examples go from an 8-bit counter to the reference CPU, which has
16-bit instructions, a RAM, devices, two cycles per instruction and a
sheet of eight regions. Nothing between them shows how a program runs at
all.

**Tried before writing this.** A throwaway script wrote the circuit of
items 1 to 5, and it ran in the engine and in the editor.

| Measured | Result |
|---|---|
| Parts on the main sheet | 11, five of them chips |
| Parts in all, chips opened out, without chips' pins | 90 |
| Problems reported on load | none |
| Cycles compared with a model, over 400 random programs, half of them with item 6's instruction added | 16,000, all equal |
| The shipped program | halts at cycle 46 with 15 on its output |
| The main sheet in a 1280 by 800 window | fits at 79%, no wire behind a chip |

In the browser, each of the five chips was opened live with a Step taken
inside it. Item 6 was then followed by hand, and its program counted down
and halted.

## Decision

1. **The machine is 4 bits wide, with 8-bit instructions.**
   - An instruction is a 4-bit opcode, then a 4-bit operand `n`. Data,
     operands and program addresses are all 4 bits. So every value is one
     hex digit, and an operand can name any address.
   - It has three registers: `PC`, the accumulator `A`, and `OUT`, which a
     seven-segment digit shows.
   - The program ROM has 16 words. There is no RAM, and there are no
     flags: a jump looks at `A` itself.

2. **Each instruction takes one cycle.** The ROM's word is decoded and
   acted on in the cycle in which `PC` points at it. So the editor's
   *Step* is one instruction, and no instruction register or phase is
   needed. The reference CPU, next in the list, shows two cycles.

3. **It has seven instructions.** Arithmetic is modulo 16.

   | Opcode | Mnemonic | Effect |
   |---|---|---|
   | `0x0` | `NOP` | nothing |
   | `0x1` | `LDI n` | `A ← n` |
   | `0x2` | `ADI n` | `A ← A + n` |
   | `0x3` | `JMP n` | `PC ← n` |
   | `0x4` | `JNZ n` | if `A` is not 0: `PC ← n` |
   | `0x5` | `OUT` | `OUT ← A` |
   | `0x6` | `HLT` | `PC` stays |
   | `0x7`–`0xF` | none | nothing, as `NOP` |

   - Unless the table says otherwise, `PC ← PC + 1`, from 15 to 0.
   - `HLT` needs no register. `PC` stays on it, so nothing changes until
     Reset. The *Halted* LED is lit while `PC` is on a `HLT`, and *Run
     until* stops when `PC` reaches one. It stops as the LED lights
     (ADR 0019), so a program that starts with `HLT`, or a second *Run*
     without a Reset, runs on with nothing changing.
   - The registers change together, on the clock's rising edge, from the
     values they had before it. Reset sets all three to 0.

4. **The main sheet is the block diagram.**
   - **Five chips:** *Program counter*, *Control*, *ALU*, *Accumulator*
     and *Output*. Beside them are the clock, the program ROM, a splitter
     for its word, the digit, and LEDs for `OUT` and *Halted*.
   - **The program ROM is not inside a chip.** Selecting it then shows the
     program editor, with no sheet to open first.
   - *Program counter* and *ALU* each hold the same 4-bit adder, and three
     of the chips the same register. Opened live, each shows its own
     values.
   - Two rows: the path of an instruction above, the path of data below.
   - **Limits:** at most 12 parts on the main sheet, at most 100 in all,
     and the sheet fits a 1280 by 800 window at 75% or more. No wire runs
     behind a part.

5. **The control ROM holds one 7-bit word per opcode.** Each bit is a
   control line:

   | Bit | Line | Does |
   |---|---|---|
   | 0 | `load` | `A` takes the ALU's result |
   | 1 | `keep` | the ALU adds to `A`, not to 0 |
   | 2 | `sub` | the ALU subtracts `n` |
   | 3 | `show` | `OUT` takes `A` |
   | 4 | `jmp` | jump |
   | 5 | `jnz` | jump if `A` is not 0 |
   | 6 | `halt` | `PC` stays |

   Its words are `00 01 03 10 20 08 40`, and the file stores only these
   seven. The rest read 0, which is why `0x7` to `0xF` do nothing. `sub`
   is wired, and no instruction uses it.

   The specification also says what other words do, since a user can write
   them: `halt` wins over a jump, and `sub` without `keep` gives `0 − n`.

6. **The notes say what to open, then what to change.**
   - **Open:** the *Program counter*, then the *Accumulator*, each with
     *Look inside*. Press *Step* in each, and watch `PC` go back to the
     loop and `A` go up by one.
   - **Change:** add `SBI n`, `A ← A − n`, and count down with it:
     1. Select *Control*, press *Edit component*, and select its ROM. Add
        `0x07` at the end of its contents. That is `load`, `keep` and
        `sub`, at opcode `0x7`, the first free one.
     2. Go back to the main circuit and select *Program*. In *Instruction
        sets…*, add the line `SBI n = 0111 nnnn` and save.
     3. Write this program and press *Assemble*. It ends at cycle 29 with
        0 on the digit.

        ```
               LDI 9
        loop:  OUT
               SBI 1
               JNZ loop
               OUT
               HLT
        ```

   - Step 1 starts the circuit again, and so does *Assemble*.
   - **What to try without step 1:** the program still assembles, but
     `SBI` does nothing and the countdown never ends. That is ADR 0053's
     rule, seen at work.
   - **The machine could already subtract:** modulo 16, `SBI 1` is
     `ADI 15`. The notes say so. The new instruction makes a program
     easier to read, as many real ones do.

7. **The shipped program counts from 1 to 15 and halts:**

   ```
          LDI 1
   loop:  OUT
          ADI 1
          JNZ loop
          HLT
   ```

   The digit changes every three steps. When `A` wraps to 0 the jump is
   not taken, so the end of the program follows from the machine's width.

8. **Files and names.**
   - The example is `first-computer`, titled *First computer*, between
     *Devices* and *Reference CPU*. Its set is also named *First computer*,
     with the ID `first-computer`, and is 8 bits wide.
   - `docs/first-computer.md` is the specification, and comes first. It
     holds the set as a table, as `docs/instruction-sets.md` does.
   - `scripts/first-computer.mjs` writes the example from the shared
     pieces, and `pnpm verify` checks the file is what it writes.
   - File format 16 already holds everything. `sim-core`, `sim-wasm` and
     the editor's code do not change, except the list of examples.

9. **The about page names it** in "A computer", before the reference CPU,
   with a link that opens it. It gets one figure: the *Accumulator* chip
   opened while the program runs, photographed from the app in both themes
   as the page's other figures are.

## Tests

- **Native, `crates/sim-core/tests/first.rs`,** against a model written
  from the specification:
  - every instruction word with every value of `A`, which is 4,096 cases.
    Cases share a program where they can, if a load for each is slow;
  - every opcode at address 15, where `PC` wraps, and a taken jump there;
  - random programs from a fixed seed, compared after every cycle;
  - `SBI`, with the word of item 6 added to the control ROM, for every `n`
    and `A`;
  - the control words of item 5 that no instruction uses;
  - the limits on parts in item 4, and no diagnostics.
- **Unit, `cpu-layout.test.ts`,** which checks the reference CPUs' sheets:
  the main sheet fits a 1280 by 800 window at 75% or more, and every wire
  is routed clear of the parts.
- **Native, `crates/asm`:** the specification's table is the example's.
  The example's source, assembled with it, gives its ROM's words.
- **Browser, the target:**
  - the example runs to *Halted* with 15 on `OUT`;
  - each of the five chips opens live, and the program counter and the
    accumulator show the right values after a Step;
  - the steps of item 6 are followed as the notes give them, and the
    countdown ends with 0 at cycle 29.

## Order of work

Each step is one pull request.

1. The specification, the script, the example with its notes, the native
   tests, and the example lists.
2. The browser test, the about page with its figure, and the roadmap and
   README. This closes Phase 10.

## Alternatives considered

- **8-bit data, as the reference CPU has.** Programs could count further.
  But an 8-bit operand makes the instruction word 12 bits or more, and a
  4-bit one cannot reach most values. Two digits and a second decoder
  would be needed to show a result.
- **A RAM.** It makes a machine that can compute more, and adds an address
  path, a write line and two instructions. Running a program does not need
  it, and the reference CPU has one.
- **Two cycles, fetch then execute.** It is how the reference CPUs work.
  It needs an instruction register and a phase, and half the steps would
  show nothing happening at the output.
- **A zero flag.** `JNZ` could then test an earlier result. With one
  register, the last result is always in `A`.
- **Control from gates instead of a ROM.** It shows more logic, but adding
  an instruction would mean rewiring, where a ROM needs one word.
- **Adding something other than `SBI`.** Other control words also work
  with no new wire: `0x48` shows `A` and halts. `SBI` uses a line that is
  otherwise idle, and its effect is easy to see on the digit.
- **Labels instead of wires between the chips.** The sheet would be
  tidier, but the path of the data is what it is there to show.
- **A challenge on this machine.** ADR 0051 leaves new challenges out of
  Phase 10.

## Consequences

- The Examples list has a step between the counter and the reference CPU.
- A fifth machine has a specification, a model and a generator to keep.
  It is much smaller than the others.
- The machine is a toy: 16 instructions, one register to work in, and no
  memory. Its page says so and points to the reference CPU.
- The assembler refuses a program longer than 16 words, since for a set
  like this one it is given the ROM's size (ADR 0053).
- Phase 10 ends with step 2. What comes next is not decided here.
