# An instruction set of your own

A table that tells the program editor how to write and list programs for a
CPU you designed (ADR 0053). The assembler is `crates/asm`, `table`.

**The table only turns text into words and back.** What a word does is
decided by your circuit. If the two disagree, the program still assembles,
and the CPU does something else.

## The table

One instruction a line: what you write in a program, `=`, and the word it
makes, bit by bit, highest first.

```
; an 8-bit machine
NOP          = 0000 ----
LDI n        = 0001 nnnn
ADD Ra       = 0010 aa--
LDR Ra, [Rb] = 0011 aabb
JMP n        = 01nn nnnn
```

- **`0` and `1`** are fixed bits. They tell the instruction from the others.
- **A lowercase letter,** `a` to `z`, is a bit of the operand with that
  letter. An operand's bits run from its highest to its lowest, and need not
  stand together: with `BR n = 1n00 nnnn`, `BR 0b10011` is `1100 0011`.
- **`-`** is a bit the CPU ignores. The assembler writes 0. A word with a 1
  there is still the same instruction.
- **Spaces** between bits are for reading. `;` starts a comment that runs to
  the end of the line. Empty lines are skipped.
- **A mnemonic** is a letter, then letters, digits or `_`, at most 16
  characters. Case does not matter. Each is used once.
- **The width** is chosen beside the table: 1 to 32 bits, the same for every
  instruction. The set serves ROMs of that width.

### Operands

They follow the mnemonic, separated by commas. There are four:

| In the table | In a program | Value |
|---|---|---|
| `n` | `12`, `0x0C`, `0b1100`, `loop` | a number, or a label's address |
| `[n]` | `[12]`, `[loop]` | the same, in brackets |
| `Ra` | `R2` | a register's number |
| `[Ra]` | `[R2]` | the same, in brackets |

`n` and `a` stand for any lowercase letter. The `R` is a capital. A field of
*k* bits takes 0 to 2ᵏ − 1: three bits after an `R` are `R0` to `R7`.

### What is refused

Each error gives its line, and a line gives the first that applies:

1. no `=`, or a mnemonic that is missing, badly formed or already used;
2. a word with another character, or of the wrong number of bits;
3. an operand that is none of the four, a letter two operands use, an
   operand with no bit in the word, or a bit with no operand;
4. **a word that is also another instruction's.** Two instructions share
   words unless some bit is `0` in one and `1` in the other. The later line
   is refused. The error names the first earlier line it meets and gives a
   word that would be both. Lines already refused are not compared;
5. a 257th instruction. Lines already refused are not counted, and nothing
   after it is read.

A table with no instruction, one longer than 16,384 characters (as
JavaScript counts them), and a width outside 1 to 32 are refused as a whole.

At most 100 errors are listed, then how many more there are. The same holds
for the errors of a program written with a table.

## Programs

The language is [Reference CPU 3's](reference-cpu-3.md#assembly-language),
with these differences:

- **Registers.** In a table with a register operand, `R` or `r` followed by
  digits is a register, never a label, whether or not the CPU has it: `R9`
  where only `R0` to `R3` fit is out of range. `R02` is refused. In a table
  without registers, `R2` is an ordinary label.
- **Ranges** follow the field. A number, an address or a register that does
  not fit is an error that gives the range.
- **Length.** A program has at most as many instructions as the ROM has
  addresses. A label after the last instruction of a full ROM cannot be used.
- **Errors in an instruction** are checked in the same order: the number of
  operands, each operand's text, each operand's kind, each value.
- **Listing.** A word that is no instruction is listed as its number in a
  comment, `; 0xE1`. A word with ignored bits set has its number after the
  instruction, `NOP ; 0x05`. Every instruction listed assembles back to
  itself, with the ignored bits 0.

## What a table cannot say

- An instruction of more than one word. A ROM can be 32 bits wide, so an
  instruction and its operand fit in one.
- One mnemonic with several forms, such as `ADD Ra, Rb` and `ADD Ra, n`. Give
  them two names, as the reference CPUs do with `ADD` and `ADI`.
- Registers with names, such as `A` or `SP`. Put the name in the mnemonic, as
  `LDA` does.
- Negative numbers, and addresses relative to the instruction.
- Constant data between instructions.
- Advice of its own in errors.

## The first reference CPU as a table

The thirteen instructions of [the reference CPU](reference-cpu.md), 16 bits
wide. Copy it to start a set for a CPU made from that one.

```
; Reference CPU: bits 11-8 are ignored
NOP   = 0000 ---- ---- ----
LDI n = 0001 ---- nnnn nnnn
LDA n = 0010 ---- nnnn nnnn
STA n = 0011 ---- nnnn nnnn
ADD n = 0100 ---- nnnn nnnn
SUB n = 0101 ---- nnnn nnnn
ADI n = 0110 ---- nnnn nnnn
SBI n = 0111 ---- nnnn nnnn
JMP n = 1000 ---- nnnn nnnn
JZ n  = 1001 ---- nnnn nnnn
JC n  = 1010 ---- nnnn nnnn
OUT   = 1011 ---- ---- ----
HLT   = 1100 ---- ---- ----
```

The editor's own set for this CPU also has Reference CPU 2's instructions, so
it lists words of opcodes `0xD` and `0xF` that this table does not.
