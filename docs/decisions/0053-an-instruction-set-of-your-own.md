# 0053. An instruction set of your own

- Status: Proposed
- Date: 2026-12-31
- Depends on: ADR 0051 (the Phase 10 plan, increment 2); ADRs 0012,
  0018, 0019, 0024, 0027, 0029, 0036, 0045, 0049, 0052

## Context

ADR 0051 asks for an instruction set the user describes as a table, held
in the project file, with which the program editor assembles and lists
programs. It leaves to this ADR how the table is written and edited, how
it is identified, what changing or deleting it does, which operands
exist, and which ROM widths and program lengths it serves.

What exists:

- **`crates/asm` has two languages.** Reference CPUs 1 and 2 share one,
  with at most one operand. Reference CPUs 3 and 4 share another, with
  operands separated by commas: a register, a register in brackets, or a
  number or label. All share the first pass, which finds labels and
  comments, and the code that reads a number. Every one makes 16-bit
  words, at most 256 of them, with numbers from 0 to 255.
- **That first pass is slow on one shape of text.** Each label on a line
  makes it look through the rest of the line again. A line of 65,536
  characters of `a:a:a:…` takes 0.5 s, natively, in the worker that also
  runs the circuit.
- **A ROM's `isa`** is absent, `"cpu3"` or `"cpu4"`. It is the editor's
  alone and never reaches the engine. Changing it changes no word
  (ADR 0045).
- **The program editor shows only for a ROM 16 bits wide.** A ROM may be 1
  to 32 bits wide with 1 to 16 address bits. Most ROMs in the shipped
  circuits are other widths and hold no program: control tables, decoders
  and digit patterns.
- **Component definitions are the model for something shared by a
  document** (ADRs 0012, 0027). They have an ID and a name, their changes
  are not undo steps, one in use cannot be deleted, and one added from
  another file is reused when it is the same and numbered when it is not.

**Tried before writing this.** A throwaway program read tables in the form
of item 1 and compared them with the built-in assemblers on all 65,536
words.

| Set, as a table | Instructions | Listed the same | An instruction in neither | Others |
|---|---:|---:|---:|---:|
| Reference CPU 1 | 13 | 53,248 | 5,632 | 6,656 |
| Reference CPU 2 | 24 | 59,904 | 5,632 | 0 |
| Reference CPU 3 | 28 | 60,928 | 4,608 | 0 |
| Reference CPU 4 | 29 | 57,344 | 8,192 | 0 |

The text of every word listed assembled, in the built-in assembler, to the
word the table gives. "Others" are the words only Reference CPU 2 has an
instruction for: the built-in lists them, and a table of the first
thirteen does not. So the operands of item 2 are enough for all four sets.

## Decision

1. **A table is text, one instruction a line:** what the programmer
   writes, `=`, and the word it makes, bit by bit, highest first.

   ```
   ; an 8-bit machine
   NOP       = 0000 ----
   LDI n     = 0001 nnnn
   ADD Ra    = 0010 aa--
   LDR Ra, [Rb] = 0011 aabb
   JMP n     = 01nn nnnn
   ```

   - `0` and `1` are fixed bits: they tell the instruction from others.
   - A lowercase letter, `a` to `z`, is a bit of the operand with that
     letter. Any letter will do: `LDI k = 0001 kkkk` is the same line. An
     operand's bits run from its highest to its lowest, and need not stand
     together.
   - `-` is a bit the CPU ignores. The assembler writes 0, and any value
     there is still the same instruction.
   - Spaces between bits are for reading. `;` starts a comment.
   - A mnemonic is a letter, then letters, digits or `_`, at most 16
     characters. Case does not matter, and each is used once in a table.
   - The language is specified in a new page, `docs/instruction-sets.md`,
     before it is written (ADR 0020, item 3). The page holds the first
     reference CPU's set as a table. A user can start from it.

2. **Four operands exist:**

   | In the table | In a program | Value |
   |---|---|---|
   | `n` | `12`, `0x0C`, `0b1100`, `loop` | a number, or a label's address |
   | `[n]` | `[12]`, `[loop]` | the same, in brackets |
   | `Ra` | `R2` | a register's number |
   | `[Ra]` | `[R2]` | the same, in brackets |

   - `n` and `a` stand for any letter. The `R` is a capital in the table.
     In a program `R2` and `r2` are the same register. `R02` is
     refused.
   - A field of *k* bits takes 0 to 2ᵏ − 1. A number, an address or a
     register that does not fit is an error that gives the range. That
     holds for a 32-bit field too, so numbers are read in more than 32
     bits: `99999999999` is an error and never `0xFFFFFFFF`.
   - The rest of the language is Reference CPU 3's: operands separated by
     commas, labels, comments, numbers. In a table with a register, `R`
     and digits is a register and cannot be a label. In one without, it can.

3. **What a table cannot express,** written in its page:
   - an instruction of more than one word. A ROM can be 32 bits wide, so an
     instruction and its operand fit in one;
   - one mnemonic with several forms, such as `ADD Ra, Rb` and `ADD Ra, n`.
     They take two names, as `ADD` and `ADI` do in the reference CPUs;
   - registers with names, such as `A` or `SP`. The instruction's name says
     it, as `LDA` does;
   - negative numbers, and addresses relative to the instruction;
   - constant data between instructions;
   - advice in errors, such as Reference CPU 4's on `LDH`.

4. **A table is refused with the reasons, each with its line.** A line
   gives the first that applies, as a program's does:
   - a line with no `=`, a bad mnemonic, or a mnemonic already used;
   - a word that is not exactly the set's width, or holds another
     character;
   - an operand that is none of the four, a letter used by two operands,
     and a letter on one side of the `=` only;
   - **two instructions that share a word.** They do unless some bit is `0`
     in one and `1` in the other. The later line is refused, and names the
     first earlier one it meets. A line already refused is not compared;
   - no instruction at all, or more than 256.

   A table is at most 16,384 characters, counted as JavaScript counts them
   (UTF-16 units) in Rust and on import alike, so that what *Save* accepts
   opens again. At most 100 errors are listed, for a table or for a program
   in one, then how many more there are.

5. **The width is part of the set,** from 1 to 32 bits, and a ROM uses sets
   of its own width. So the program editor serves every ROM width, and that
   item leaves the roadmap's out-of-scope list.
   - A program may fill the ROM. The assembler is given the ROM's size, and
     a longer program, or a label past the end, is an error. The limit on
     the source stays 65,536 characters, which hold at most 32,768
     instructions.
   - The listing still shows the first 256 words, and marks the current
     address only there.
   - The built-in sets keep their limit of 256 words, and are offered to
     16-bit ROMs only.

6. **In the file,** format version 16 adds a list beside `definitions`:

   ```json
   "instructionSets": [{ "id": "…", "name": "Tiny", "width": 8, "text": "NOP = 0000 ----\n…" }]
   ```

   - A ROM names one as `"isa": "set:<id>"`. No built-in name holds a
     colon, so a new built-in can never take a set's place.
   - The name follows a component's rules, and need not be unique. A file
     has at most 32 sets, and the editor refuses to make a 33rd.
   - Import refuses a missing or repeated ID, a set whose width is not a
     whole number from 1 to 32, a text too long, more than 32 sets, and a
     ROM that names a set the file does not have.
   - A ROM of another width than its set is accepted: the editor can get
     there (item 10), and such a project must open again.
   - **Import does not read the table itself.** Only `crates/asm` does,
     in the worker. A file with a faulty table opens, as one with a faulty
     program does. The program editor then shows the table's errors, and
     neither assembles nor lists with it.
   - A document without sets has no such field. A link carries it, as it
     carries the rest.

7. **A set travels with the components that use it.** *Add components* and
   the library bring the sets named by ROMs in the components copied, and
   no others.
   - As for a component (ADR 0027), a set already here under the same ID,
     or under one numbered from it, with the same width and text, is
     reused. Any other gets an ID of its own, a numbered name if its name
     is taken, and the ROMs copied are pointed at it. Two different sets
     with one name are never confused.
   - Sets are placed before components are compared, so adding a component
     twice still adds nothing.
   - If the sets would pass 32, nothing is added, and the reason is shown.

8. **Changing a set changes no word.** A program is assembled only when the
   user presses *Assemble* (ADR 0045).
   - Every ROM that uses the set keeps its words and source. The listing,
     the errors, the last result and the comparison below depend on the
     set's text and width, not only on which set is named. So all of them
     follow a change at once, also just after *Assemble*.
   - The program editor already compares the words with what the source
     assembles to. Its note now also says that the instruction set may have
     changed.
   - Saving a set tells the user which ROMs use it, by sheet, so that they
     can be assembled again.
   - When a program does not assemble, or its words do not match, the
     editor tries the other sets to say which one it is in (ADR 0045). It
     goes on trying the built-in ones only, and only for a 16-bit ROM. A
     program in another of the project's sets gives its errors and no such
     hint. Trying 32 sets from someone else's file would cost too much, and
     their names need not differ.
   - A set reaches nothing in the engine, so saving one does not reload the
     circuit.

9. **Sets are outside the undo history,** as definitions are (ADR 0012).
   - Undo on a ROM brings back its words, its source and which set it
     names, never an older table. The note in item 8 then says if they do
     not match.
   - A set that a ROM uses, on any sheet, cannot be deleted. The refusal
     names the sheets.
   - Deleting one asks first and says it cannot be undone. It drops the
     undo and redo steps in which a ROM names it, and empties the clipboard
     if a ROM there does. So no step can bring back a ROM whose set is gone.

10. **In the editor:**
    - **The *Instruction set* choice** shows for every ROM. It lists the
      project's sets of the ROM's width. A 16-bit ROM has the three
      built-in ones first. Another width has *None* first, and with it the
      rest of the program editor stays hidden.
    - **The choice always includes the ROM's current set,** with its width
      if that is not the ROM's. This happens when a ROM's or a set's width
      is changed, or the change undone. The ROM keeps its set, built-in or
      not. While the widths differ, the program editor says so, and neither
      assembles nor lists.
    - An absent `isa` is *None* on such a ROM, and Reference CPU 1 and 2's
      set on a 16-bit one, as every 16-bit ROM is today. So a ROM with
      *None* that is made 16 bits wide shows that set.
    - **A button below it, *Instruction sets…*,** opens a dialog with the
      project's sets: new, edit and delete. A new one takes the ROM's
      width, is chosen for that ROM, and starts with a comment that shows
      the form. Sets with the same name are numbered in the choice and in
      the dialog.
    - Editing has a name, a width and the text. *Save* checks the table
      and, if it is refused, lists the errors and changes nothing. Closing
      with unsaved changes asks first. If the engine is not running, *Save*
      says so and keeps the draft.
    - The dialog says: "This table only turns text into words and back.
      What a word does is decided by your circuit."
    - A word in no instruction is listed as its number in a comment, with
      no mnemonic: only the circuit says what it does. A word with ignored
      bits set shows its number after the instruction, as now. The text for
      an empty ROM, "runs as NOP", is kept for the built-in sets only.
    - In the view of a running chip (ADR 0052) the choice is shown and
      cannot be changed, and the button is absent. The store refuses the
      new actions there too, as it does the others.

11. **The parts of the code:**
    - `crates/asm` gains one module that reads a table, assembles and lists
      with it. The first pass is shared, with its limit and its test for a
      register's name passed in, and no longer rereads a line for each
      label. Values are read by the new module, since the built-in ones stop
      at 255. The built-in sets, their messages and their tests do not
      change.
    - `sim-wasm` passes the text and width through, for `assemble`,
      `disassemble` and a check of the table alone. `disassemble` with a
      table takes all the words at once, so the table is read once.
    - TypeScript holds, copies and shows the text. It never reads a table.
    - Opening a document replaces the sets, with none if it has none. Sets
      count as work that could be lost when a project is replaced.
    - `sim-core` does not change.

## Tests

- **Native, `crates/asm`:**
  - The tables of all four reference CPUs' sets, compared with the
    built-in ones on all 65,536 words, as in Context. The first is read
    from the page.
  - The thirteen instructions, and the programs of `reference-cpu` and
    `catch`, give the built-in assembler's words.
  - Every word listed as an instruction assembles back to that instruction:
    to the same word, with the ignored bits 0. This covers every word for
    tables of 1 to 16 bits. For wider ones, 32 included, it covers each
    instruction's lowest and highest word and a sample from a fixed seed.
  - Each refusal in item 4, with its message and line. Each operand at its
    lowest and highest value, and one past it, in a 32-bit field as well.
  - Generated tables and programs, from a fixed seed, never panic: some
    random text, some well-formed lines with small damage. A set number of
    them must be accepted. In those of 8 bits or fewer, the test
    writes out every word of each instruction, with every value of its
    letters and its ignored bits. No word comes up in two.
  - The line of 32,768 labels is read in a time that grows with its length.
- **Unit, `apps/web`:** format 16 there and back, older files, and each
  refusal; the limits on text and sets, and a ROM of another width than its
  set, saved by the store and opened again; a project with sets replaced by
  one without; adding a component with its set when the set is new, the same,
  different under one ID, or one too many; the library; deletion, its
  refusal, the undo steps and the clipboard; autosave after a change to a
  set alone.
- **Browser:** the target below, by keyboard; a refused table; a set
  changed just after *Assemble* with the ROM still selected, with the words
  kept, the listing changed and the note shown; two files with different sets of one name.

**Target:** the user describes an 8-bit set of a few instructions,
assembles a program with a label into an 8-bit ROM, and sees the words on
its output. The project, exported and imported, has the set, the program
and the words, and assembles again to the same words.

## Order of work

Each step is one pull request.

1. `docs/instruction-sets.md`, the module in `crates/asm`, and `sim-wasm`.
2. Format 16, the store, *Add components*, the library and deletion.
3. The dialog and the program editor for every width, the browser tests,
   and the roadmap and architecture pages.

## Alternatives considered

- **A grid of fields and buttons.** It cannot be malformed as easily. But
  a set of thirty instructions is slow to enter, hard to compare and
  cannot be pasted, and the bits still have to be typed. The editor
  already takes text for programs and ROM words.
- **Opcode and field positions as numbers** (`LDI, 0x1000, n: 7-0`).
  Shorter to read by machine. The bit pattern shows the word as the page of
  every reference CPU draws it, and an overlap can be seen in it.
- **Hold the table in the file as parsed data.** Import could check it
  without the assembler. Then TypeScript would need the same rules as
  Rust, and the user's comments and layout would be lost.
- **Refuse a file whose table is faulty.** Import would have to wait for
  the worker, and a project would not open because of one line that stops
  nothing from running.
- **Keep the set in each ROM.** Nothing to identify or delete. But two ROMs
  of one machine would drift apart, and a change would be made twice.
- **Assemble every ROM again when its set changes.** Convenient, but words
  edited by hand would be lost, and one program that no longer assembles
  would leave the machine half changed.
- **Make set changes undoable.** Each sheet has its own history, and they
  would disagree about which table exists: the reason ADR 0012 gave for
  definitions.
- **Several forms for one mnemonic, and multi-word instructions.** Many
  real machines have them. The first makes errors vague ("no form of ADD
  takes this"). The second makes the listing depend on where it starts.
  No machine here needs either, and the table's form leaves room for both.
- **Offer the built-in sets as tables to copy.** Useful for changing a
  reference CPU. The page covers the first one by copy and paste. A button
  can come once someone needs it.

## Consequences

- A user can write programs for a CPU of their own design, up to 32 bits
  wide, and pass both on in one file. Increment 3 can hold its set in its
  example.
- A table is accepted or refused by its form only. One that does not match
  the circuit gives words that do something else, and only running them
  shows it.
- Builds before format 16 refuse new files, as with every version.
- The document has a second kind of shared thing besides definitions.
  Everything that copies, compares, saves or deletes components must
  carry it.
- Every ROM's inspector gains one field, also for ROMs that hold no
  program.
- Ambiguity is refused early, so a machine whose opcodes overlap on
  purpose, with one winning, must write the patterns apart.
