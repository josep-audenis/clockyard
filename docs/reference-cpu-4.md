# Reference CPU 4: specification

Status: **the assembler is built, the circuit is not** (ADR 0049,
accepted). The assembler (`crates/asm`, `cpu4`), the program editor's
instruction set choice and a model in the native tests
(`crates/sim-core/tests/cpu4.rs`) are written from this page. The circuit
will be held to the model. Change this page first to change the
instruction set.

Reference CPU 4 is [Reference CPU 3](reference-cpu-3.md) made 16 bits
wide. It has the same four registers, instruction fields and timing. This
page gives its machine, memory and instructions in full, and says what it
keeps from that page.

## What it keeps

From Reference CPU 3, with every rule that page gives or points to:

- **The program:** a ROM of 256 words of 16 bits, addressed by an 8-bit
  `PC`. Harvard: programs and data have separate memories.
- **The timing:** two clock cycles an instruction, fetch then execute,
  the halted state, and the instruction step. After reset and `2k`
  cycles, exactly `k` instructions have executed (fewer if one was
  `HLT`).
- **The status outputs,** Fetch and Halted.
- **The return stack:** a 4-bit `SP`, sixteen entries of 8 bits, since
  they hold `PC` values, and `CALL n` and `RET`. `SP` wraps and nothing
  checks it. The registers and flags pass through both.
- **The flags' rules:** which instructions set `Z` and `C`. The widths are
  restated below.

## Machine

| Register | Bits | Holds |
|----------|------|-------|
| `R0`, `R1`, `R2`, `R3` | 16 each | General registers |
| `OUT` | 16 | The value last shown by `OUT` |
| `Z`, `C` | 1 each | The flags |
| `PC` | 8 | The address of the next instruction to fetch |
| `IR` | 16 | The instruction being executed |
| `SP` | 4 | The next free stack entry |
| `SPTR` | 8 | The screen pointer |
| `HEX` | 16 | The value on the four hex digits |
| `T`, `H` | 1 each | The phase (fetch or execute), and halted |

`R0` to `R3` are all alike: none reads as 0 or has a use of its own.

- **Reset:** every register in the table, every RAM word, every stack
  entry and every screen byte are 0. That includes `Z`, though every
  register is 0: no instruction has set it, so a `JNZ` that comes first is
  taken. The ROM keeps its program.

## Data memory

An address is 16 bits and names one **word** of 16 bits, not a byte. There
are no byte loads and no alignment rules.

| Addresses | What is there |
|-----------|---------------|
| `0x0000`–`0x00EF` | RAM, reached by every load and store |
| `0x00F0`–`0x00FF` | the devices |
| `0x0100`–`0xFFFF` | RAM, reached only through a register (`LDR`, `STR`) |

- **`LD` and `ST`** hold an 8-bit address, so they reach `0x0000` to
  `0x00FF`: the first RAM and every device. `LDR` and `STR` reach every
  address.
- **Start tables at `0x0100`.** A table that runs from the first RAM past
  `0x00EF` meets the devices.
- **Only a high byte of 0 reaches a device.** `0x01FC` is RAM, and a load
  or store there does not touch `HEX`.
- **At a device's address** a store never writes the RAM, and a load never
  reads it.

| Address | Name | A load reads | A store does |
|---------|------|--------------|--------------|
| `0x00FF` | `KEY` | the code of the key held, 0 if none | nothing |
| `0x00FE` | `SPTR` | the screen pointer | `SPTR ←` the low byte of `r` |
| `0x00FD` | `SDATA` | `SCREEN[SPTR]` | `SCREEN[SPTR] ←` the low byte of `r` |
| `0x00FC` | `HEX` | all 16 bits of `HEX` | `HEX ← r` |
| `0x00F0`–`0x00FB` | – | 0 | nothing |

- `KEY`, `SPTR` and `SDATA` are 8 bits wide. They read with a high byte of
  0, and a store drops the high byte of `r` without saying so.
- `HEX` shows four hex digits, the highest on the left.
- The keyboard and the 256-byte screen are the
  [reference CPU](reference-cpu.md)'s, and work as its I/O section says.

## Instruction word

```
 15     12 11  10 9    8 7               0
+---------+-------+------+-----------------+
| opcode  |   r   |  s   |        n        |
+---------+-------+------+-----------------+
```

- **`r`** names the register an instruction writes, stores or shows.
- **`s`** names the second register it reads.
- **`n`** is an 8-bit value, data address or ROM address. As a value or a
  data address it is extended to 16 bits with a high byte of 0.
- A **jump** uses bits 11–8 as one 4-bit field, `cond`.
- **Opcodes `0x0` and `0x6`** use bits 3–0 as `op`.

Bits an instruction does not use are ignored by the CPU, and the
assembler writes 0 there. The table below says which each one uses.

## Instructions

`MEM[x]` is the word at data address `x`, RAM or device, as Data memory
says. Additions and subtractions are modulo 65,536.

| Opcode | Uses | Mnemonic | Effect | Z | C |
|--------|------|----------|--------|---|---|
| `0x0` | op 0 | `NOP` | nothing | – | – |
| `0x0` | op 1 | `RET` | `SP ← SP − 1`, `PC ← STACK[SP]` | – | – |
| `0x0` | op 2–15 | (reserved) | nothing, as `NOP` | – | – |
| `0x1` | `r`, `n` | `LDI r, n` | `r ← n`; the high byte becomes 0 | set | – |
| `0x2` | `r`, `n` | `LD r, n` | `r ← MEM[n]` | set | – |
| `0x3` | `r`, `n` | `ST r, n` | `MEM[n] ← r` | – | – |
| `0x4` | `r`, `s` | `LDR r, [s]` | `r ← MEM[s]` | set | – |
| `0x5` | `r`, `s` | `STR r, [s]` | `MEM[s] ← r` | – | – |
| `0x6` | `r`, `s`, op 0 | `MOV r, s` | `r ← s` | set | – |
| `0x6` | `r`, `s`, op 1 | `ADD r, s` | `r ← r + s` | set | carry |
| `0x6` | `r`, `s`, op 2 | `SUB r, s` | `r ← r − s` | set | no borrow |
| `0x6` | `r`, `s`, op 3 | `AND r, s` | `r ← r and s` | set | – |
| `0x6` | `r`, `s`, op 4 | `OR r, s` | `r ← r or s` | set | – |
| `0x6` | `r`, `s`, op 5 | `XOR r, s` | `r ← r xor s` | set | – |
| `0x6` | `r`, `s`, op 6 | `CMP r, s` | the flags of `r − s`; `r` kept | set | no borrow |
| `0x6` | `r`, op 7 | `SHL r` | `r` shifted left one bit; bit 0 becomes 0 | set | the old bit 15 |
| `0x6` | `r`, op 8 | `SHR r` | `r` shifted right one bit; bit 15 becomes 0 | set | the old bit 0 |
| `0x6` | op 9–15 | (reserved) | nothing, as `NOP` | – | – |
| `0x7` | `r`, `n` | `ADI r, n` | `r ← r + n` | set | carry |
| `0x8` | `r`, `n` | `SBI r, n` | `r ← r − n` | set | no borrow |
| `0x9` | `r`, `n` | `CPI r, n` | the flags of `r − n`; `r` kept | set | no borrow |
| `0xA` | `r`, `n` | `ANI r, n` | `r ← r and n`; the high byte becomes 0 | set | – |
| `0xB` | cond 0, `n` | `JMP n` | `PC ← n` | – | – |
| `0xB` | cond 1, `n` | `JZ n` | if `Z`: `PC ← n` | – | – |
| `0xB` | cond 2, `n` | `JNZ n` | if not `Z`: `PC ← n` | – | – |
| `0xB` | cond 3, `n` | `JC n` | if `C`: `PC ← n` | – | – |
| `0xB` | cond 4, `n` | `JNC n` | if not `C`: `PC ← n` | – | – |
| `0xB` | cond 5–15 | (reserved) | nothing, as `NOP`: never taken | – | – |
| `0xC` | `n` | `CALL n` | `STACK[SP] ← PC`, `SP ← SP + 1`, `PC ← n` | – | – |
| `0xD` | `r`, `n` | `LDH r, n` | the high byte of `r` ← `n`; the low byte is kept | set | – |
| `0xE` | `r` | `OUT r` | `OUT ← r` | – | – |
| `0xF` | – | `HLT` | `H ← 1` | – | – |

Beside Reference CPU 3's table, `LDH` is new, and `RET` has moved from
`0xD` to share `0x0` with `NOP`. Every other word means the same
instruction on both.

- **`Z`, "set":** `Z ← 1` if all 16 bits of the value written to `r` are
  0, else `Z ← 0`. For `CMP` and `CPI`, which write nothing, the value is
  the difference. For `LDH` it is the whole register, not the byte
  loaded: `LDH r, 0` clears `Z` when the low byte is not 0. Every
  instruction that writes a register sets `Z`; the others keep it.
- **`C`, "carry":** `C ← 1` if the 17-bit sum is 65,536 or more, else
  `C ← 0`.
- **`C`, "no borrow":** `C ← 1` if `r ≥` the second operand (`s` or `n`),
  unsigned, before the subtraction; else `C ← 0`. After `CPI r, n`, `JNC`
  jumps exactly when `r < n`.
- **A constant over 255 takes two instructions,** `LDI` then `LDH`. In
  that order: `LDI` clears the high byte.

  ```
          LDI R0, 0xC8    ; R0 = 0x00C8
          LDH R0, 0x01    ; R0 = 0x01C8, 456
  ```

- **`CPI` compares the whole register** with a value up to 255. To compare
  with more, load the value into a register and use `CMP`.
- **Several steps in a row** happen in that order: `CALL` writes
  `STACK` at the old `SP`, `RET` reads it at the new one.
- **`and`, `or`, `xor`** work on each of the sixteen bits.
- **Two operands from one register:** with `r = s` both read the same
  value, as it was before the instruction. `LDR R1, [R1]` loads the word
  `R1` pointed at into `R1`, and `STR R1, [R1]` stores `R1` at the address
  it holds.
- **Shifts** move one bit; to shift further, shift again.
- **What each instruction ignores:**
  - Opcode `0x0`, `RET` and the reserved ops included, ignores bits 11–4.
  - `LDI`, `LDH`, `LD`, `ST`, `ADI`, `SBI`, `CPI` and `ANI` ignore `s`.
  - `LDR`, `STR` and every register operation ignore bits 7–4; `LDR` and
    `STR` ignore bits 3–0 too.
  - `SHL` and `SHR` also ignore `s`.
  - A reserved register operation (op 9–15) ignores `r` and `s`.
  - A jump uses every bit. With a reserved `cond`, `n` has no effect.
  - `CALL` ignores bits 11–8.
  - `OUT` ignores `s` and `n`.
  - `HLT` ignores every bit but the opcode.

  A word that differs from what the assembler writes only in bits its
  instruction ignores does what the assembler's word does.

### Examples of words

| Instruction | Word | |
|-------------|------|---|
| `NOP` | `0x0000` | |
| `RET` | `0x0001` | op 1 of opcode `0x0` |
| `LDI R0, 0xC8` | `0x10C8` | |
| `LDH R0, 0x01` | `0xD001` | |
| `LDH R3, 0xFF` | `0xDCFF` | `r` = 3 is `0b11` in bits 11–10 |
| `ST R2, 0xFC` | `0x38FC` | |
| `LDR R1, [R2]` | `0x4600` | `r` = 1, `s` = 2: bits 11–8 are `0b0110` |
| `ADD R2, R0` | `0x6801` | |
| `SHR R1` | `0x6408` | |
| `JNC 8` | `0xB408` | |
| `CALL 32` | `0xC020` | |
| `OUT R2` | `0xE800` | |
| `HLT` | `0xF000` | |

## Timing

As Reference CPU 3's: every instruction takes two clock cycles, and does
all of its work on the execute cycle's rising edge. A load or store
through `[s]` reads `s` as it was before that edge. Once halted, the
registers, the memories and the devices' registers keep what they hold.

## Assembly language

[Reference CPU 3's](reference-cpu-3.md#assembly-language), with `LDH`
added. Registers, operands, labels, comments, the errors and their order
are that page's. What differs:

- **`LDH`** takes a register and a number or label, as `LDI` does.
- **Numbers are still 0 to 255,** since `n` is 8 bits. One line makes one
  word: nothing expands to two.
- **A number out of range** is reported as there, "456 is out of range:
  operands are 0 to 255". The number is quoted as it is written, `0x1C8`
  included. If its value is 65,535 or less, so it would fit a register,
  the message goes on to say what to do instead:

  | Instruction | The message goes on |
  |-------------|---------------------|
  | `LDI` | ". Load the low byte with LDI, then the high byte with LDH" |
  | `LD` | ". Put the address in a register and use LDR" |
  | `ST` | ". Put the address in a register and use STR" |
  | `ADI`, `SBI`, `CPI`, `ANI` | ". Put the value in a register and use ADD", or `SUB`, `CMP`, `AND` |
  | `LDH`, the jumps, `CALL` | nothing more |

  This is for numbers only. A label past the end of a full ROM is an error
  as there, "label end is past the end of the program ROM", with nothing
  added.

- **Disassembly** is as there: a word with bits set that its instruction
  ignores is followed by the raw word in a comment, and a reserved word is
  `NOP` with the raw word. The raw word is `0x` and four upper-case hex
  digits. So `0x0011` is `RET ; 0x0011`, `0x0002` is `NOP ; 0x0002` and
  `0xD50A` is `LDH R1, 10 ; 0xD50A`.
- **The program editor** lists this set as "Reference CPU 4", and a ROM in
  it has `isa: "cpu4"` (ADR 0049 item 7).

**Moving a program from Reference CPU 3.** Its source assembles here
unchanged. Only `RET` gets another word, and `RET`'s old word, `0xD000`,
is `LDH R0, 0` here, so assemble again rather than copy words. It may
behave differently where it relied on 8 bits: values that wrapped at 256,
`C` out of bit 7, or a pointer that wrapped from `0xFF` to 0.

Example: sum the eight words at `0x0100` to `0x0107` through a pointer,
show the sum and stop. The rounds are counted in a register, since `CPI`
cannot compare the pointer with `0x0108`.

```
        LDI R0, 0       ; the sum
        LDI R1, 0       ; the pointer: low byte
        LDH R1, 1       ;   high byte, so 0x0100
        LDI R3, 8       ; words left
loop:   LDR R2, [R1]
        ADD R0, R2
        ADI R1, 1
        SBI R3, 1       ; Z once none are left
        JNZ loop
        OUT R0          ; the sum, modulo 65,536
        HLT
```

Example: show the key held on the digits and on `OUT`, for ever. It is
Reference CPU 3's program, and the CPU's own sheet will run it, so that
the two can be compared and timed (ADR 0049 item 8).

```
        LDI R1, 0xFF    ; KEY's address
        LDI R2, 0xFC    ; HEX's address
loop:   LDR R0, [R1]    ; the key held
        STR R0, [R2]    ; on the digits
        OUT R0
        JMP loop
```

## Multiply

The target of ADR 0049, to be shipped as the `multiply-16` example: 456
by 123, a product that does not fit in a byte, written to `HEX` and `OUT`,
then a halt. The loop is Reference CPU 3's, unchanged. Each round looks at
the multiplier's low bit, adds the multiplicand to the product if it is 1,
then doubles the multiplicand and halves the multiplier.

| Register | Holds |
|----------|-------|
| `R0` | the multiplicand, shifted left each round |
| `R1` | the multiplier, shifted right each round; its low bit goes to `C` |
| `R2` | the product |
| `R3` | the rounds left, 8 down to 0 |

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

- It is 14 words: `0x10C8 0xD001 0x147B 0x1800 0x1C08 0x6408 0xB408
  0x6801 0x6007 0x8C01 0xB205 0x38FC 0xE800 0xF000`.
- It halts with 56,088 (`0xDB18`) on `HEX` and `OUT`. `R2` goes 456, 1368,
  5016, 12312, 26904, 56088.
- It runs 54 instructions, 108 cycles: five to load the registers, eight
  rounds of five, one `ADD` for each of the six 1 bits of 123, then `ST`,
  `OUT` and `HLT`.
- Eight rounds take a multiplier up to 255. A product over 65,535 shows
  its low 16 bits.
