# 0051. Phase 10: see inside a running chip, and program a CPU of your own

- Status: Proposed
- Date: 2026-12-30
- Depends on: ADR 0047 (the Phase 9 plan, now built); ADRs 0012, 0017,
  0019, 0026, 0033, 0034, 0037, 0039, 0045, 0048, 0049; brief §2.3, §16

## Context

Phase 9 is built: stepping one delta (ADR 0048), Reference CPU 4, a
16-bit computer (ADR 0049), and challenges 19 and 20 (ADR 0050). The
three kinds of computer the brief's Computer Lab (§2.3) names now exist.
Nothing is planned after it.

The brief calls its long-term success "constructing a functioning
programmable CPU, writing a program for it, and observing execution
within the user's actual circuit" (§16). That works for the CPUs that
ship with Clockyard. For a CPU the user designs, two parts of it are
missing:

- **A chip is a black box while it runs.** Opening a component shows its
  own sheet simulated alone, from tick 0, with its pins as switches
  (ADRs 0012, 0017). What it holds inside the running computer cannot be
  seen, and coming back starts the main circuit again (ADR 0033).
  - Challenge 10 asks for a CPU as one component. The user can run it on
    the bench, but cannot watch its registers, control lines or buses
    there. Challenges 11, 12, 16, 18 and 20 run a CPU that is a chip,
    with the same limit.
  - The reference CPUs avoid this by keeping their datapath and control
    on one sheet (ADR 0039). ADR 0037 rejected a block diagram because "a
    block opened as its sheet is simulated alone", and called showing an
    instance's insides live "a large change of its own".
  - Part of that change is already there. Elaboration names every part
    and wire inside an instance by its path (`cpu/alu/w3`), and a load
    already sends the browser the net of every wire. On the `cpu4` bench
    that is 1,485 of the 1,561 wires it reports. The editor draws only
    the other 76.
  - The rest is not. The engine lists output pins for instances on the
    main sheet only, so a register inside a CPU chip has no entry. It
    also cuts diagnostics, a net's drivers and the parts of the next
    delta down to the instance on the main sheet.
- **Only the CPUs that ship have an assembler.** The program editor
  assembles three instruction sets, each written in `crates/asm`, and a
  ROM's `isa` accepts only those (ADRs 0019, 0045, 0049). A user who
  designs their own opcodes writes their programs as numbers. The brief
  lists "custom instruction sets" (§2.3). The roadmap leaves the program
  editor for other ROM widths out of scope because "each machine needs
  its own assembler".

A third gap is in the examples. They go from an 8-bit counter, six parts
on its sheet, to the reference CPU, which has 81. *Shared bus* and
*Devices* are between them in the list, but nothing there fetches and
executes.

## Options

| | Option | For | Against |
|---|---|---|---|
| A | **See inside a running chip, and an instruction set of your own** | Closes the two gaps in the brief's own definition of success. The view also helps in every challenge with a CPU in it. | The view inside a chip touches much of the editor (drawing, inspectors, the readout, waveforms) and what the engine reports. |
| B | **First use:** deploy the app, then a guided start and offline use (PWA) | Nobody outside the project uses Clockyard yet. Real users would show what to build next. | Deploying is the owner's decision (brief §13, ADR 0043). Without it, a tutorial is designed for no one. |
| C | **Several clocks** | The last large gap in the engine's model. | No circuit here has needed one in five phases. It changes ticks, Step, waveforms, speed and every bench. |
| D | **Editor comfort:** project previews, Markdown in notes, a search in the parts panel, global labels | Small pieces, each cheap. | None opens anything new to build, and nothing has shown which one matters. |
| E | **More of the same:** a fifth CPU, challenges 21 and 22 | Follows a path that works. | The brief's list of computers is done. Another machine repeats it, with the user's own still a black box. |

**Recommended: A.** B is the strongest alternative, and the only one that
depends on a decision rather than on work. If the owner decides to
deploy, B can come first, and A follows it unchanged.

## Decision

1. **Phase 10 is a project phase,** run as Phases 5 to 9 were (ADRs 0020,
   0028, 0037, 0043 and 0047). It has increments, and each has its own
   ADR, its own target that works in the browser and in tests, and steps
   of one pull request each.

2. **The order:**
   1. **See inside a running chip.**
      - From an instance on the sheet, the user opens that instance as it
        is running: its sheet, drawn with the nets it has in the circuit
        around it. Run, Step, Deltas and Reset go on acting on the whole
        circuit. Opening and closing it does not reload the engine, so
        time, registers and RAM are kept.
      - It works at any depth, and the breadcrumb names the instance and
        not only its definition, since two instances of one definition
        hold different values.
      - *Edit component* stays, and keeps simulating the definition alone.
        The two must not be mistaken for each other.
      - The engine stays the only source of values. `sim-core` reports by
        full path what it now reports only for the main sheet: instances'
        output pins, diagnostics, net drivers, bus drivers and the parts
        of the next delta. The editor puts a part's path before its ID and
        looks the answer up; it derives nothing.
      - The increment's ADR chooses:
        - whether the live view can be edited. The engine could keep the
          state, since it matches by path (ADR 0033). But an edit there
          changes every instance of the definition, and Undo and the
          definition's own sheet must follow. The simplest answer is a
          view to look at only;
        - whether a push button, keyboard or other input inside the chip
          can be used there;
        - what a pin shows, since a pin inside an instance is a junction
          and not a part with ports;
        - how inspectors, memories, waveforms and problems show a path.
      - The cost of drawing and reading is measured before and after
        (`docs/performance.md`). The 10,000 setting does not get slower on
        the main sheet, and the ADR sets what it must hold with a CPU chip
        open.
      - Target: the solution of challenge 10 runs a program on its bench,
        with the CPU opened live.
        - After every Step, the program counter and accumulator shown are
          the values the program's steps give, over a run in which both
          change.
        - These are two instances of one definition. Each, opened in turn
          inside the CPU, shows its own value.
        - Closed again, the cycle count has not gone back.
   2. **An instruction set of your own.**
      - The user describes an instruction set as a table: each mnemonic,
        its bits and its operands. The program editor then assembles and
        lists programs with it, for a ROM of theirs.
      - The table is part of the project file, so it goes with an export
        and a link. The file format gets a new version. A ROM's `isa`
        names the table, and a program is never silently assembled for
        another one (ADR 0045).
      - `crates/asm` does the work, in Rust, as for the three sets it has.
        It turns text into words and back; it simulates nothing. The
        circuit alone decides what a word does, so the table cannot make
        a CPU work, and the editor says so.
      - A table can come from someone else's file. Its size is limited,
        and one that is ambiguous or malformed is refused with the reason.
      - The three built-in sets keep their own assemblers and their exact
        messages.
      - The increment's ADR chooses:
        - how the table is written and edited;
        - how a table is identified. A component added from another file
          (ADR 0027) may hold a ROM that names a table, so the table must
          come with it, and must not be confused with a different one of
          the same name;
        - what happens to the ROMs that use a table when it is changed or
          deleted, and when that is undone;
        - which operand kinds exist, tested by describing the reference
          CPUs' sets with them. What a table cannot express is written
          down, not worked around;
        - which ROM widths it serves, and how long a program may be. The
          assembler makes 16-bit words and at most 256 of them today.
      - Target: in the browser, the user describes a small set, assembles
        a program with it into a ROM, and exports and reopens the project
        with both intact. Natively:
        - the first reference CPU's thirteen instructions, described as a
          table, give the words the built-in assembler makes, for each of
          the thirteen and for the programs of `reference-cpu` and
          `catch`;
        - every word listed as an instruction assembles back to that
          instruction;
        - a set of ambiguous and malformed tables is refused, each with
          its reason, and no generated table makes `crates/asm` panic.
   3. **A first computer.** An example that uses both.
      - It is the smallest machine that fetches, executes and jumps, drawn
        as a block diagram: a few chips on the main sheet, each opened
        live to see inside. It has an instruction set of its own, held in
        the file as a table.
      - Its specification comes first, in `docs/`, and it has a model in
        the native tests, as the other CPUs have.
      - It comes just before the reference CPU in the Examples list.
        Its notes say what to open and what to change, such as adding an
        instruction to the table and to the control ROM.
      - The increment's ADR chooses its width, its registers and its
        program, and sets a limit on its parts.
      - The about page names it, and shows a chip opened while it runs.
      - Target: it runs to its halt in the browser with the right output,
        and every chip on its main sheet opens live. The model and the
        circuit agree after every cycle. Following the notes adds an
        instruction that works.

3. **Rules from ADRs 0020, 0028, 0037, 0043 and 0047 still hold for every
   increment:**
   - behaviour stays in `sim-core`;
   - nothing leaves the browser;
   - an instruction set changes in its specification first;
   - each increment updates the roadmap and closes with a Playwright
     test of its target.

4. **ADR 0009 stands,** and deploying the app or publishing a package
   stays the owner's decision. Nothing in Phase 10 does either.

5. **Not planned in Phase 10,** and kept in, or added to, the roadmap's
   "out of scope (for now)":
   - several clocks;
   - project previews;
   - Markdown in notes;
   - a search in the parts panel;
   - global labels across sheets;
   - installing the app for offline use (PWA);
   - a guided tutorial for the first visit;
   - a character display;
   - macros, expressions or several files in the assembler;
   - new challenges;
   - the roadmap's other out-of-scope items from ADRs 0014, 0015 and
     0040. The program editor for other ROM widths leaves that list only
     if increment 2's ADR takes it up.

## Alternatives considered

Options B to E are in the table above. Within option A:

- **The instruction set first.** It is the smaller change and stands
  alone. But a program that fails on a CPU of one's own is debugged by
  looking inside the CPU, so the live view is worth having first.
- **Make *Edit component* live instead of adding a view.** There would be
  one way to open a chip and not two. But a definition with no instance
  has nothing to be live in, one with several has no single answer, and
  toggling a chip's pins alone is how a component is tried out.
- **Bring a chip's signals out as probes on the main sheet.** It needs no
  new view, but the user must know beforehand what to look at. It also
  shows values without the circuit that makes them.
- **Assembler definitions as a program or a plug-in.** It could express
  anything. It would also run code from someone else's file, and a table
  can be checked, limited and shown.
- **Replace the built-in assemblers with tables.** There would be one
  mechanism. But their error messages are written for their machines
  (ADRs 0045, 0049), and a table would have to grow to carry them.
- **Challenges on the new features in this phase.** An instruction added
  to a given CPU would make a good one. It is better chosen once a first
  computer exists to build it on.
- **One ADR for all of Phase 10.** As before, that would fix designs
  before the work that informs them. This ADR fixes only the order and
  the targets.

## Consequences

- The next increment is seeing inside a running chip, with its own ADR.
- The order can change between increments by amending item 2, as ADRs
  0020, 0028, 0037, 0043 and 0047 allowed.
- The editor gains a second way to show a sheet. Whatever takes "the open
  sheet" to be what the engine simulates must be found and told apart.
- The engine's reports grow by the parts inside chips. The main sheet
  still names the chip on it, as now.
- A CPU drawn as chips can then be read while it runs. That it could not
  was the reason ADR 0037 gave against block diagrams. The reference CPUs keep
  their layout.
- The file format gets a new version for the table.
- `crates/asm` takes a table as input as well as its built-in ones, so it
  must handle any table without failing.
- Each target is concrete enough to check, so "done" stays checkable.
