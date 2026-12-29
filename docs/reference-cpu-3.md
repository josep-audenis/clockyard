# Reference CPU 3: specification

Status: **built** (ADR 0045, accepted), with the `multiply` example
(see Multiply). The circuit, `examples/reference-cpu-3.clockyard.json`, is
held to a model written from this page: native tests run the same
programs on both, compare them after every clock cycle and check that
each bus has exactly one driver (`crates/sim-core/tests/cpu3.rs`). The
assembler (`crates/asm`, `cpu3`) and the program editor's instruction
set choice are built. Change this page first to change the instruction
set.

Reference CPU 3 is an 8-bit CPU with four registers in place of the
accumulator, and an instruction set of its own. It keeps much of the
[reference CPU](reference-cpu.md) and of
[Reference CPU 2](reference-cpu-2.md); this page says what it keeps and
gives in full what differs. Programs for the first two do not run here,
and programs for this one do not run there.

## What it keeps

- **The machine around the registers:** 8-bit data; Harvard; a program
  ROM of 256 words of 16 bits addressed by the `PC`; a data RAM of 256
  bytes of which `0x00`–`0xEF` are reached and `0xF0`–`0xFF` are the
  devices. The `PC`, `IR`, `OUT`, `T` and `H` registers, as on the
  reference CPU.
- **The I/O** of the reference CPU, unchanged: `KEY` at `0xFF`, `SPTR` at
  `0xFE`, `SDATA` at `0xFD`, `HEX` at `0xFC`, `0xF0`–`0xFB` reading 0 and
  ignoring writes, and the screen and digits they drive. Every load and
  store here reaches them as `LDA` and `STA` do there, `LDR` and `STR`
  included, with the register stored where that page writes `A`
  (`SPTR ← r`).
- **The timing:** two clock cycles an instruction, fetch then execute,
  the halted state, and the instruction step, as the reference CPU's
  Timing section gives them. After reset and `2k` cycles, exactly `k`
  instructions have executed (fewer if one was `HLT`).
- **The status outputs,** Fetch and Halted, as there.
- **The return stack of Reference CPU 2:** a 4-bit `SP`, sixteen stack bytes,
  `CALL n` and `RET`, with every rule of that page's "Call and return":
  the `PC` pushed is the address after the `CALL`, `SP` wraps, and
  nothing checks it. The registers and flags pass through both.
- **The flags** `Z` and `C`, and what "set", "carry" and "–" mean on the
  reference CPU. "No borrow" is restated below for registers.

## Machine

The accumulator `A` is gone. In its place:

| Register | Bits | Holds |
|----------|------|-------|
| `R0`, `R1`, `R2`, `R3` | 8 each | General registers |

All four are alike: none reads as 0 or has a use of its own.

- **Reset:** every register, `R0` to `R3` included, every RAM byte, `SP`,
  every stack byte, `SPTR`, `HEX`, `OUT` and every screen byte are 0. `Z`
  and `C` are 0 too, though every register is 0: no instruction has set
  them. A `JNZ` that comes first is taken. The ROM keeps its program.

## Instruction word

```
 15     12 11  10 9    8 7               0
+---------+-------+------+-----------------+
| opcode  |   r   |  s   |        n        |
+---------+-------+------+-----------------+
```

- **`r`** names the register an instruction writes, stores or shows.
- **`s`** names the second register it reads.
- **`n`** is an immediate value, a RAM address or a ROM address.
- A **jump** uses bits 11–8 as one 4-bit field, `cond`.
- A **register operation** (opcode `0x6`) uses bits 3–0 as `op`.

Bits an instruction does not use are ignored by the CPU, and the
assembler writes 0 there. The table below says which each one uses.

## Instructions

`RAM[x]` is the byte at data address `x`: a RAM byte for `x` up to
`0xEF`, a device for `0xF0`–`0xFF`. Additions and subtractions are
modulo 256.

| Opcode | Uses | Mnemonic | Effect | Z | C |
|--------|------|----------|--------|---|---|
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
| `0x6` | `r`, op 7 | `SHL r` | `r` shifted left one bit; bit 0 becomes 0 | set | the old bit 7 |
| `0x6` | `r`, op 8 | `SHR r` | `r` shifted right one bit; bit 7 becomes 0 | set | the old bit 0 |
| `0x6` | op 9–15 | (reserved) | nothing, as `NOP` | – | – |
| `0x7` | `r`, `n` | `ADI r, n` | `r ← r + n` | set | carry |
| `0x8` | `r`, `n` | `SBI r, n` | `r ← r − n` | set | no borrow |
| `0x9` | `r`, `n` | `CPI r, n` | the flags of `r − n`; `r` kept | set | no borrow |
| `0xA` | `r`, `n` | `ANI r, n` | `r ← r and n` | set | – |
| `0xB` | cond 0, `n` | `JMP n` | `PC ← n` | – | – |
| `0xB` | cond 1, `n` | `JZ n` | if `Z`: `PC ← n` | – | – |
| `0xB` | cond 2, `n` | `JNZ n` | if not `Z`: `PC ← n` | – | – |
| `0xB` | cond 3, `n` | `JC n` | if `C`: `PC ← n` | – | – |
| `0xB` | cond 4, `n` | `JNC n` | if not `C`: `PC ← n` | – | – |
| `0xB` | cond 5–15 | (reserved) | nothing, as `NOP`: never taken | – | – |
| `0xC` | `n` | `CALL n` | `STACK[SP] ← PC`, `SP ← SP + 1`, `PC ← n` | – | – |
| `0xD` | – | `RET` | `SP ← SP − 1`, `PC ← STACK[SP]` | – | – |
| `0xE` | `r` | `OUT r` | `OUT ← r` | – | – |
| `0xF` | – | `HLT` | `H ← 1` | – | – |

- **`Z`, "set":** `Z ← 1` if the value written to `r` is 0, else
  `Z ← 0`. For `CMP` and `CPI`, which write nothing, the value is the
  difference. Every instruction that writes a register sets `Z`, loads
  and `MOV` included; the others keep it.
- **`C`, "carry":** `C ← 1` if the 9-bit sum is 256 or more.
- **`C`, "no borrow":** `C ← 1` if `r ≥` the second operand (`s` or
  `n`), unsigned, before the subtraction; else `C ← 0`. So `CMP r, r`
  and `SUB r, r` set both `Z` and `C`, and after `CPI r, n`, `JNC`
  jumps exactly when `r < n`.
- **Several steps in a row** happen in that order: `CALL` writes
  `STACK` at the old `SP`, `RET` reads it at the new one.
- **`and`, `or`, `xor`** work on each of the eight bits.
- **Two operands from one register:** with `r = s` both read the same
  value, as it was before the instruction. `ADD R1, R1` doubles `R1`;
  `LDR R1, [R1]` loads the byte `R1` pointed at into `R1`.
- **Shifts** move one bit; to shift further, shift again.
- **What each instruction ignores:**
  - `LDI`, `LD`, `ST`, `ADI`, `SBI`, `CPI` and `ANI` ignore `s`.
  - `LDR`, `STR` and every register operation ignore bits 7–4; `LDR` and
    `STR` ignore bits 3–0 too.
  - `SHL` and `SHR` also ignore `s`.
  - A reserved register operation (op 9–15) ignores `r` and `s`.
  - A jump uses every bit.
  - `CALL` ignores bits 11–8.
  - `OUT` ignores `s` and `n`.
  - `NOP`, `RET` and `HLT` ignore every bit but the opcode.

  A word that differs from what the assembler writes only in bits its
  instruction ignores does what the assembler's word does.

### Examples of words

| Instruction | Word | |
|-------------|------|---|
| `LDI R3, 8` | `0x1C08` | `r` = 3 is `0b11` in bits 11–10 |
| `ST R2, 0xFC` | `0x38FC` | |
| `LDR R1, [R2]` | `0x4600` | `r` = 1, `s` = 2: bits 11–8 are `0b0110` |
| `ADD R2, R0` | `0x6801` | |
| `SHR R1` | `0x6408` | |
| `CMP R1, R1` | `0x6506` | |
| `JNC 7` | `0xB407` | |
| `OUT R2` | `0xE800` | |
| `HLT` | `0xF000` | |

## Timing

As the reference CPU's: every instruction takes two clock cycles, fetch
then execute, and does all of its work on the execute cycle's rising
edge. A load or store through `[s]` reads `s` as it was before that edge.
Once halted, the registers, the stack and everything else keep what they
hold.

## Assembly language

As the reference CPU's: one instruction a line, labels, `;` comments,
numbers in decimal, `0x` hex or `0b` binary from 0 to 255, labels where a
number goes, every error reported with its line. What differs:

- **Registers** are written `R0` to `R3`, in any case (`r2` is `R2`).
  In this set they are register names, never labels: `R1:` and `r1:` are
  errors. Only these four are reserved: `R4:` is an ordinary label.
- **Operands** follow the mnemonic and are separated by commas, with or
  without spaces around them. Each is the text between two commas (or the
  mnemonic and a comma, or a comma and the line's end), spaces trimmed,
  and none may be empty: `ADD R1,,R2`, `ADD ,R1` and `SHL R1,` are errors.
  A label may touch its instruction as on the reference CPU:
  `loop:LDR R1,[R2]`.
- **An operand's kind** is decided by its text alone:
  - `R0` to `R3`, in any case: a register;
  - `[`, a register, `]`, with spaces allowed inside (`[ R1 ]`): a
    register in brackets;
  - anything else: a number or a label, as on the reference CPU. So
    `R4` is a label, and `JMP R4` jumps to it if it is defined.
- **Each instruction takes** the operands its row shows, in that order:
  - a register: `SHL R2`, `OUT R3`;
  - two registers: `MOV R0, R1`, `ADD R2, R0`, `CMP R1, R1`;
  - a register then a number or label: `LDI R0, 13`, `LD R1, 0xFF`,
    `ST R2, total`;
  - a register then a register in brackets: `LDR R1, [R2]`,
    `STR R0, [R3]`;
  - a number or label: `JMP loop`, `CALL draw`;
  - nothing: `NOP`, `RET`, `HLT`.
- **Errors**, beside the reference CPU's, each with its line. They are
  checked in this order, and only the first for an instruction is given:
  1. **The count:** too few or too many operands for the mnemonic, saying
     how many it takes and of what kind: "LDI takes a register and a
     number or label". `LDI 5`, `ADD R1 R2` (one operand, since there is
     no comma) and `SHL R1, R2` are this error.
  2. **The text of an operand:** empty, or brackets that are not a
     register in brackets (`[R1`, `R1]`, `[5]`, `[loop]`, `[[R1]]`):
     "[5] is not a register in brackets".
  3. **The kind of an operand,** each in turn: a number or label where a
     register goes (`ADD R1, 5`), a register where a number or label goes
     (`JMP R1`), a register in brackets anywhere but the second operand of
     `LDR` and `STR` (`LD R0, [R1]`, `MOV R0, [R1]`), or a register
     without brackets there (`LDR R1, R2`): "ADD takes a register as its
     second operand, not 5".
  4. **The value:** a number out of range, or a label that is not
     defined, as on the reference CPU.

  A label named `R0` to `R3` is reported as the reference CPU reports a
  label defined twice: apart from the instruction on its line, which is
  still checked.
- **Disassembly** writes each word as the assembler would read it:
  mnemonics and registers in upper case, numbers and jump targets in
  decimal, one space after a comma (`LDI R0, 13`, `JNZ 4`). A
  word the assembler would not write, one with bits set that its
  instruction ignores, is shown as its instruction with the raw word in
  a comment, `SHL R1 ; 0x6517`, and a reserved word as `NOP` with the
  raw word. Disassembled text assembles to a program that behaves the
  same.
- **The program editor** shows an instruction set choice for a ROM:
  "Reference CPU 1 and 2", "Reference CPU 3" (ADR 0045 item 5) or
  "[Reference CPU 4](reference-cpu-4.md)" (ADR 0049 item 7). Assemble,
  the listing and the check that the words match the source use the
  ROM's choice.

Example: sum the eight bytes at RAM 0 to 7 through a pointer, show the
sum and stop.

```
        LDI R0, 0       ; the sum
        LDI R1, 0       ; the pointer
loop:   LDR R2, [R1]
        ADD R0, R2
        ADI R1, 1
        CPI R1, 8       ; Z once the pointer reaches 8
        JNZ loop
        OUT R0          ; the sum, modulo 256
        HLT
```

Example: show the key held on the digits and on `OUT`, for ever,
through two registers that hold the devices' addresses. The CPU's own
sheet runs this program, so it can be watched and timed while it runs
(ADR 0045 item 6).

```
        LDI R1, 0xFF    ; KEY's address
        LDI R2, 0xFC    ; HEX's address
loop:   LDR R0, [R1]    ; the key held
        STR R0, [R2]    ; on the digits
        OUT R0
        JMP loop
```

## Multiply

The target of ADR 0045, shipped in the `multiply` example: two bytes multiplied by shifts and adds, the product
modulo 256 written to `HEX` and `OUT`, then a halt. Each round looks at
the multiplier's low bit, adds the multiplicand to the product if it is
1, then doubles the multiplicand and halves the multiplier. All four
registers are used and the loop touches no RAM.

| Register | Holds |
|----------|-------|
| `R0` | the multiplicand, shifted left each round |
| `R1` | the multiplier, shifted right each round; its low bit goes to `C` |
| `R2` | the product |
| `R3` | the rounds left, 8 down to 0 |

```
        LDI R0, 13      ; multiplicand
        LDI R1, 11      ; multiplier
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

- It is 13 words: `0x100D 0x140B 0x1800 0x1C08 0x6408 0xB407 0x6801
  0x6007 0x8C01 0xB204 0x38FC 0xE800 0xF000`.
- With 13 and 11 it halts with 143 (`0x8F`) on `HEX` and `OUT`. It runs
  50 instructions, 100 cycles: four `LDI`s, eight rounds of five
  instructions, one `ADD` for each of the three 1 bits of 11, then
  `ST`, `OUT` and `HLT`.
- The factors are the first two `LDI`s. Change them and Assemble again;
  a product over 255 shows its low byte.
