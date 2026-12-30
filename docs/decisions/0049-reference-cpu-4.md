# 0049. Reference CPU 4: a 16-bit CPU

- Status: Accepted
- Date: 2026-12-19
- Depends on: ADR 0047 item 2.2 (Phase 9, increment 2); ADR 0045
  (Reference CPU 3); ADRs 0018, 0019, 0022, 0035, 0036, 0039, 0044; ADR
  0020 item 3 (an instruction set changes in its specification first)

## Context

ADR 0047 makes a 16-bit CPU Phase 9's second increment. It fixes the
width of the data path, registers and buses (16 bits), the instruction
word (16 bits) and the target. It leaves this ADR to choose how a 16-bit
constant reaches a register, the number of registers, the size of RAM,
and where the devices sit.

What there is to build on:

- **Reference CPU 3 uses all 16 opcodes,** but `NOP`, `RET` and
  `HLT` take no operands, so they could share one. Its program is 256 words, and its instructions
  hold one 8-bit operand, `n`.
- **The inspector does not list every word,** as ADR 0047 assumed. A
  RAM's contents and a ROM's listing stop at the first 256 words
  (`DUMP_WORDS` in `App.tsx`), and only those cross from the worker.
  So a large RAM costs the editor nothing to show, but words past 255
  cannot be seen.
- **A large RAM costs the engine nothing measurable.** A 16-bit-wide RAM
  was added to Reference CPU 3's sheet and run through the WASM engine in
  Node, three rounds, each figure a median of 21:

  | RAM words | Open, ms | Edit's load, ms | Reset, ms | 2,000 ticks, ms |
  |---:|---:|---:|---:|---:|
  | 256 | 7.0–10.2 | 5.8–10.2 | 0.02–0.09 | 13.2–15.3 |
  | 4,096 | 7.8–9.0 | 7.6–9.6 | 0.05–0.06 | 11.1–14.6 |
  | 65,536 | 7.4–8.9 | 7.8–9.6 | 0.03–0.09 | 12.2–13.9 |

- **The I/O decoder is a ROM addressed by the whole data address** (ADR
  0022). With 16 address bits it would put 65,536 words in the file.
- **The program editor assumes two instruction sets.** When a program
  does not assemble, it tries "the other one" (ADR 0045 item 5).

## Decision

1. **A fourth CPU beside the first three,** called **Reference CPU 4**.
   It has its own specification, `docs/reference-cpu-4.md`, assembler,
   generator, model and examples. The first three do not change.

2. **It is Reference CPU 3 made 16 bits wide,** and differs only where the
   width demands it. Someone who can read that sheet can read this one,
   and the differences show what width costs. It keeps:
   - four registers, `R0` to `R3`, on two tri-state read buses;
   - the instruction word's fields, `r`, `s` and `n`;
   - two cycles an instruction, the halted state, Fetch and Halted;
   - the flags' rules and the register operations;
   - the 256-word program ROM, the 8-bit `PC`, and the stack of sixteen
     return addresses with `CALL` and `RET`.

3. **Sixteen bits wide:** the registers, both buses, the ALU, `OUT`,
   `HEX`, and RAM's words and addresses.
   - `C` is the carry out of bit 15, or "no borrow" on 16 bits. `SHL`
     drops bit 15 into `C`, and `SHR` bit 0.
   - `n` stays 8 bits, and is zero-extended wherever it is used: as a
     value, and as a data address. So `ANI` always clears the high byte,
     and `CPI` compares the whole register with a value up to 255.

4. **A 16-bit constant takes two instructions,** `LDI` then a new one:

   | Opcode | Fields used | Mnemonic | Effect | Z | C |
   |--------|-------------|----------|--------|---|---|
   | `0x0` | op 0 | `NOP` | nothing | – | – |
   | `0x0` | op 1 | `RET` | pop into `PC` | – | – |
   | `0x0` | op 2–15 | (reserved) | nothing | – | – |
   | `0x1` | `r`, `n` | `LDI r, n` | `r ← n`; the high byte becomes 0 | set | – |
   | `0xD` | `r`, `n` | `LDH r, n` | the high byte of `r` ← `n`; the low byte is kept | set | – |

   - Every other row is Reference CPU 3's. `RET` moves beside `NOP` to
     free an opcode for `LDH`. "op" is bits 3–0, as in a register
     operation.
   - `LDI R0, 0xC8` then `LDH R0, 0x01` loads 456. They are `0x10C8` and
     `0xD001`. `LDH` sets `Z` from the whole 16-bit value.
   - A constant up to 255 still takes one instruction.
   - **Bits ignored:** `NOP` and `RET` ignore bits 11–4, and `LDH` ignores
     `s`. A reserved op of opcode `0x0` ignores bits 11–4 too, and
     disassembles as `NOP` with its raw word in a comment.

5. **RAM is 65,536 words of 16 bits,** one for every address; the sixteen
   at the devices' addresses are never reached (item 6). The table above
   shows no reason for less.
   - An address names a word, not a byte. There are no byte loads and no
     alignment rules.
   - `LD` and `ST` reach addresses 0 to 255, since `n` is 8 bits. `LDR`
     and `STR` reach all of them through a register.
   - **The inspector gains a "From address" field** for a RAM with more
     than 256 words, and lists 256 words from there. It serves any large
     RAM, not only this CPU's.
     - It takes decimal, hex or binary, starts at 0, and is not saved in
       the file. Near the end it lists the words that remain.
     - It is not for screens, whose canvas shares the same read.
     - `sim-wasm`'s memory reads, the worker's message and its answer
       carry the start, so a late answer is never shown under another
       address.

6. **The devices stay at `0x00F0`–`0x00FF`,** at Reference CPU 3's
   addresses.
   - `LD` and `ST` then reach them in one instruction. The decoder stays
     a 256-word ROM on the low byte. **All five of its outputs are 0
     unless the high byte is 0,** so neither a load nor a store at `0x01FC`
     meets `HEX`.
   - At these addresses a store never writes the RAM and a load never
     reads it. `0x00F0`–`0x00FB` read 0 and ignore stores, and `KEY`
     ignores stores, as on Reference CPU 3.
   - The cost is a 16-word hole: RAM is free from 0 to `0x00EF` and from
     `0x0100` to `0xFFFF`. The specification says to start tables at
     `0x0100`.
   - **On a 16-bit bus:** `KEY`, `SPTR` and `SDATA` read with a high byte
     of 0. `SPTR` and `SDATA` keep the low byte of what is stored. `HEX`
     is 16 bits, on four digits. The keyboard and screen are the same
     parts as before.

7. **The program editor gets a third instruction set.**
   - A ROM's `isa` may be `"cpu4"`, and the choice lists "Reference CPU
     4". The file format becomes version 15, and older files open
     unchanged. `sim-wasm` and the worker take the new value.
   - Where the editor now tries the other set, it tries each of the other
     two. Both its notes name the set or sets that fit: the one for source
     that assembles only elsewhere, and the one for words assembled for
     another set. The hint names the set's own specification page. As now,
     changing the set never changes the words.
   - The language is Reference CPU 3's with `LDH` added. A number over
     255 is an error, as there, and the error says what to do instead:
     - `LDI`: use `LDI` for the low byte and `LDH` for the high one;
     - `LD`, `ST`: put the address in a register and use `LDR` or `STR`;
     - `ADI`, `SBI`, `CPI`, `ANI`: put the value in a register and use
       `ADD`, `SUB`, `CMP` or `AND`;
     - `LDH`, the jumps and `CALL`: only the range.
   - One line still makes one word. No shorthand expands to two, so the
     listing, the addresses and the instruction step stay in line with
     the source.

8. **The circuit,** `examples/reference-cpu-4.clockyard.json`, is generated
   by `scripts/reference-cpu-4.mjs` from Reference CPU 3's regions and
   wiring where they fit.
   - **New blocks:** a 16-bit multiplexer, register and adder. The adder
     is two of the 8-bit adders, the carry of one feeding the next.
   - **`LDH`** goes through the ALU's `B`, as `LDI` does, so the write
     multiplexer needs no new input. For `LDH`, `B`'s high byte is `n` and
     its low byte is bus `A`'s. That takes one 8-bit multiplexer, one 8-bit
     AND and one control line.
   - **Regions** are at most 44 × 40 cells (ADR 0039), and everything
     stays on the main sheet. Reference CPU 3's twelve already fill the
     grid: three across and four down, where a fifth row would open below
     25%. So there are twelve here too, and what does not fit moves to a
     region with room. Devices (two more digits) and ALU grow the most. If
     that fails, the step amends this ADR with the layout it needs.
   - **Its own program** copies `KEY` to `HEX` and `OUT` for ever, as
     Reference CPU 3's does.
   - **Speed:** in one browser session the four CPUs run in turn at the
     10,000 setting. This one should reach at least 95% of the first
     CPU's median. If it does not, this ADR records what it holds and
     why. Native speed goes in `docs/performance.md`.

   *As built (step 4):*
   - The twelve regions held it, so the layout above stands. The new
     parts for `LDH` are in the Control region, and the data address moved
     from the ALU's region to the Shifts', which needs four small splits
     and merges where Reference CPU 3 had three of eight fields.
   - The read bus chooses among the 8-bit devices before it is extended to
     16 bits, so that takes one merge, not three.
   - Speed: 98.6% of the first CPU's median at the 10,000 setting, and 44%
     natively.

9. **The target,** `examples/multiply-16.clockyard.json`: 456 × 123 =
   56,088, shown as `DB18` on the four digits and on `OUT`, then a halt.

   ```
           LDI R0, 0xC8    ; multiplicand 456: low byte
           LDH R0, 0x01    ;   high byte
           LDI R1, 123     ; multiplier
           LDI R2, 0       ; product
           LDI R3, 8       ; rounds left
   loop:   SHR R1          ; the low bit goes to C
           JNC skip
           ADD R2, R0
   skip:   SHL R0
           SBI R3, 1
           JNZ loop
           ST R2, 0xFC     ; HEX
           OUT R2
           HLT
   ```

   The loop is Reference CPU 3's, unchanged, so the two examples can be
   compared. It runs 54 instructions, 108 cycles. The notes say to watch
   `R2` go 456, 1368, 5016, 12312, 26904, 56088.

10. **Tests,** as for Reference CPU 3:
    - A model written from the specification
      (`crates/sim-core/tests/common/cpu4.rs`), compared with the circuit
      after every cycle: registers, flags, stack and devices, and the RAM
      words written so far and the one addressed. The whole RAM is compared
      at the end of each program, since 65,536 words every cycle is too
      many.
    - Programs covering every register operation with each flag both
      ways, every `r`, `s` pair, every jump, the reserved encodings, the
      stack's corner cases, 200 random programs and both examples.
    - **What width adds:**
      - carries and borrows across bit 8 and out of bit 15;
      - `Z` with only the high or only the low byte 0;
      - `LDH` on each register;
      - RAM at `0x00EF`, `0x0100`, `0x01FC` and `0xFFFF`, so a device is
        never reached through a wrong high byte, and each device's low byte
        with each bit of the high byte set alone;
      - stores of values over 255 to each device.
    - **Layout:** both new sheets join the layout and wiring tests
      (`cpu-layout.test.ts`, `cpu-wiring.test.ts`), and the new CPU joins
      the Playwright test that jumps to each region at 100%.
    - Every cycle has one driver on each bus and no diagnostic.
    - The assembler takes every word to text and back with the same
      effect.
    - Playwright: the third set's choice, the "From address" field, and
      the target, which halts at cycle 108 with `DB18`.

11. **Order of work.** Each step is one pull request:
    1. `docs/reference-cpu-4.md`, marked designed and not built.
    2. The assembler, `isa: "cpu4"` with format 15, the program editor's
       third choice, and the model with its own tests;
       `docs/architecture.md` for the format.
    3. The "From address" field, from `sim-wasm` to the inspector.
    4. The circuit, held to the model, with its speed recorded. It joins
       the examples list, `examples/README.md`, `CONTRIBUTING.md`'s table
       of generators and `pnpm verify`'s `--check`.
    5. The multiplication example and the Playwright target; then
       `docs/reference-cpu.md`, the about page, the README and the
       roadmap. This closes the increment.

## Alternatives considered

- **A constant in a second word.** It reads better: `LDI R0, 456`. But the
  instruction needs a second fetch, so instructions would take different
  numbers of cycles. The sheet would need another phase, and "after `2k`
  cycles, `k` instructions" would no longer hold. `LDI` and `LDH` take the
  same two words of ROM and no new timing.
- **Sign-extending `n`.** `LDI R0, -1` would take one instruction, and
  devices at the top of memory would be in reach of `LD`. But `ADI R0, 200`
  would subtract 56, and constants from 128 to 255 would need two
  instructions. `SBI` already covers small negative steps.
- **Eight registers.** They would fit the word, since no instruction uses
  `s` and `n` together. But each bus would have eight buffers and a 3-to-8
  decoder, as ADR 0045 found, the encoding would differ from Reference CPU
  3's throughout, and the target needs four.
- **Devices at the top, `0xFFF0`–`0xFFFF`.** RAM would be one unbroken
  range, `0x0000` to `0xFFEF`. But with `n` zero-extended, every device
  access would need a pointer in one of the four registers, and two
  instructions to load it.
- **A smaller RAM,** such as 4,096 words. Addresses above it would have to
  read 0 or repeat, which is one more rule, and the measurement shows
  nothing gained.
- **A program ROM over 256 words.** The longest shipped program, Catch 2,
  is 189 words, so 256 is not roomy. But a jump carries 8 bits beside its
  condition. A longer program needs a wider jump encoding or jumps through
  a register, a wider `PC` and stack, and a longer listing and assembler
  limit. Nothing in this phase needs it. If a program does, it gets its
  own ADR.
- **Add with carry, indexed addressing, byte loads.** Each adds control
  lines and parts for something the target does not use. All can be done
  in a few instructions now.

## Consequences

- The brief's third computer (§2.3) exists once this is built.
- It is a 16-bit machine for data, not for program size: programs stay
  within 256 words.
- **A Reference CPU 3 program assembles here unchanged,** and only `RET`
  gets another word. Without `RET` the words are the same, so the editor
  cannot tell which of the two machines a program was written for: `isa`
  says what the user chose. Such a program may still behave differently
  where it relied on values wrapping at 256. `RET`'s old word, `0xD000`, is
  `LDH R0, 0` here.
- There are three instruction sets to maintain. The editor's "other set"
  code becomes a list, so a fourth would cost less.
- The carry now crosses sixteen full adders, so a settle takes more
  deltas. Stepping one delta (ADR 0048) can show it.
- The inspector can show any part of a large RAM. The listing of a ROM
  over 256 words still stops at 256.
- Challenges 19 and 20 get a 16-bit data path, and a CPU to cut a program
  bench from, as ADR 0046 did. The generator exports its parts and wires
  for that, as `reference-cpu-3.mjs` does for `scripts/computer.mjs`.
