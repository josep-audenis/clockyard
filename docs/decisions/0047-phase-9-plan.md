# 0047. Phase 9: a 16-bit computer, and stepping one delta

- Status: Accepted
- Date: 2026-12-15
- Depends on: ADR 0043 (the Phase 8 plan, now built); ADRs 0014, 0018,
  0019, 0026, 0035, 0039, 0045, 0046; brief §2.3, §5.4, §16

## Context

Phase 8 is built: bus conflicts named (ADR 0044), Reference CPU 3 with
four registers on two tri-state buses (ADR 0045), and challenges 17 and
18 (ADR 0046). Nothing is planned after it.

What is still open, from the brief and from the roadmap:

- **The brief's Computer Lab (§2.3) lists three computers.** Two kinds
  now exist. One is the accumulator machine, as Reference CPU and
  Reference CPU 2. The other is the 8-bit machine with several
  registers, Reference CPU 3. "A simple 16-bit processor" does not
  exist.
  - ADR 0043 put it after the register file, so that a wider machine
    could reuse Reference CPU 3's layout. That layout now exists: a
    register file on two read buses, regions with titles, and a jump to
    each region at 100%.
  - The engine already allows what a 16-bit machine needs. Nets are up
    to 32 bits wide (ADR 0014), and memories take addresses up to 16
    bits (ADR 0018, `MAX_ADDRESS`). The program editor assembles 16-bit
    ROM words (ADR 0019), which is a 16-bit machine's natural word.
- **The brief's execution controls (§5.4) list "single simulation event
  step".** It is not built. A step today is one tick, half a clock
  period, settled to the end (ADR 0017). Phases 6, 7 and 8 left stepping one delta out "until a
  need shows" (ADRs 0028, 0037, 0043). Building Reference CPU 3 showed
  the need:
  - A control line that glitches for a delta, or a bus that floats for
    one while its enables change (ADR 0035), cannot be seen. Only the
    settled result shows.
  - Order bugs in a datapath are found by reading the generator, not by
    watching the sheet. A 16-bit machine has more control lines and
    wider buses, so the gap grows.
- **The program editor knows two instruction sets** (ADR 0045): the
  first two CPUs' set and Reference CPU 3's. A ROM says which one it
  holds through `isa`, and the file reader accepts only `"cpu3"` or no
  value. A third set changes the file format.
- **Challenges stop at 18.** None asks for anything wider than 8 bits
  beyond a 16-bit instruction word.

## Decision

1. **Phase 9 is a project phase,** run as Phases 5 to 8 were (ADRs 0020,
   0028, 0037 and 0043). It has increments, and each has its own ADR,
   its own target that works in the browser and in tests, and steps of
   one pull request each.

2. **The order:**
   1. **Stepping one delta.**
      - The rule is written in `docs/simulation-model.md` before any
        code. It covers:
        - what one delta step does from a settled state, after an input
          changes or a clock edge;
        - what the sheet shows while a settle is unfinished, and how
          that is marked;
        - how a delta step meets Run, Step, Reset and an edit;
        - what waveforms record, since they record a settled value per
          tick (ADR 0026);
        - what happens at the delta limit, which still applies.
      - The engine gains the operation; `sim-core` owns it, and the
        worker only passes it on. Settling one delta at a time ends in
        exactly the state a whole settle reaches. A property test holds
        the two to each other on random circuits, loops and tri-state
        buses included.
      - A normal settle does not get slower. The benchmarks in
        `docs/performance.md` are measured before and after.
      - The increment's ADR chooses the control: a button beside Step,
        a key, or both, and how it is labelled so it is not taken for
        Step.
      - Target: on a switch driving a chain of NOT gates, each delta step
        moves the change one gate along, the status says the circuit is
        settling, and Step finishes the settle. On the *Shared bus*
        example, switching enables shows the bus floating for a delta
        before it settles.
   2. **Reference CPU 4: a 16-bit CPU.**
      - Its instruction set is specified first, in
        `docs/reference-cpu-4.md`. It has an assembler in `crates/asm`,
        a generator in `scripts/` and a model in the native tests, as the
        first three have.
      - Its data path, registers and buses are 16 bits wide. Its
        instructions stay 16-bit words, the width the program editor
        assembles (ADR 0019).
      - The increment's ADR chooses:
        - how a 16-bit constant or address reaches a register: a second
          word, or two 8-bit loads;
        - the number of registers;
        - how big RAM is. A 16-bit address allows 65,536 words, and the
          readout and the program editor list every word, so the ADR
          measures what the editor can show before it fixes a size;
        - where the devices sit and how the 8-bit screen, key and `HEX`
          meet a 16-bit bus.
      - The registers share buses through tri-state buffers, as
        Reference CPU 3's do. Its layout reuses Reference CPU 3's
        regions where it can.
      - The sheet is generated and laid out in regions (ADR 0039).
        Everything stays on the main sheet, so it all runs live. It
        holds the 10,000 setting in the browser as the first three do,
        or the ADR records what it holds and why.
      - A ROM's `isa` gains a third value. The file format gets a new
        version. A program written for one machine is never silently
        assembled for another.
      - An example: a program that needs 16 bits, such as a product
        that does not fit in a byte, shown on four `HEX` digits. Its
        notes say what to watch.
      - The about page and the README name the fourth computer.
      - Target: the example runs in the browser and halts with the right
        result. Each region fits the canvas at 100% when jumped to. The
        model and the circuit agree on every instruction of generated
        test programs, after every cycle.
   3. **Challenges 19 and 20,** on what Reference CPU 4 adds: a
      component of its 16-bit data path, and a program for Reference CPU
      4 checked on a bench built around it, as challenges 16 and 18 are.
      Each is checked by behavioural tests, as ADRs 0025 and 0034 do. The
      increment's ADR chooses them.
      - The about page's list of challenges grows with them.
      - Target: each starter fails and each solution passes in the
        browser.

3. **Rules from ADRs 0020, 0028, 0037 and 0043 still hold for every
   increment:**
   - behaviour stays in `sim-core`;
   - nothing leaves the browser;
   - an instruction set changes in its specification first;
   - each increment updates the roadmap and closes with a Playwright
     test of its target.

4. **ADR 0009 stands,** and deploying the app or publishing a package
   stays the owner's decision. Nothing in Phase 9 does either.

5. **Not planned in Phase 9,** and kept in the roadmap's "out of scope
   (for now)":
   - several clocks;
   - project previews;
   - Markdown in notes;
   - global labels across sheets;
   - installing the app for offline use (PWA);
   - a guided tutorial for the first visit;
   - a character display (ADR 0021: a pixel screen can draw characters
     from a ROM the user writes);
   - the roadmap's other out-of-scope items from ADRs 0014, 0015 and
     0040.

   Stepping one delta leaves that list.

## Alternatives considered

- **The 16-bit CPU first, without delta stepping.** It is the bigger
  gap in the brief. But stepping one delta is general: it helps any
  circuit, not only Reference CPU 4. Built first, it can be tested on a
  chain of gates. Then it helps while the wider CPU's control is built,
  as the bus diagnostic helped Reference CPU 3 in Phase 8.
- **Delta stepping inside the CPU's increment.** It would then be
  designed around one circuit. Its rule belongs in the simulation model,
  and its property test against a whole settle is independent of any
  CPU.
- **Instructions wider than 16 bits.** A 32-bit instruction word would
  hold a 16-bit constant in one word. But the program editor assembles
  16-bit ROM words (ADR 0019), and every listing, ROM inspector and
  bench assumes them. A second word for a constant keeps all of that.
- **A character display.** The brief lists it. ADR 0021 chose a pixel
  screen that can draw characters from a ROM, and nothing has shown that
  choice falling short. A 16-bit CPU could draw text from a font ROM as
  an example without a new part.
- **A guided tutorial, or deploying the app.** As ADR 0043 said: a
  tutorial is better asked for once people use the app, and no one
  outside the project uses it because it is not deployed. Deploying is
  the owner's call. If the owner decides to deploy, a phase on first use
  can come before this one, and this ADR's order changes by amendment.
- **One ADR for all of Phase 9.** As before, that would fix designs
  before the work that informs them. This ADR fixes only the order and
  the targets.

## Consequences

- The next increment is stepping one delta, with its own ADR.
- The order can change between increments by amending item 2, as ADRs
  0020, 0028, 0037 and 0043 allowed.
- The engine gains a way to stop inside a settle. Every operation that
  assumes a settled circuit (a check, an edit, a waveform sample) must
  say what it does when the circuit is not settled.
- A fourth instruction set means a new `isa` value and a new file format
  version.
- Reference CPU 4's sheet is the largest yet, so its increment measures
  it against the 10,000 setting before it ships.
- Once this ADR is accepted, the roadmap's out-of-scope list drops
  stepping one delta.
- Each target is concrete enough to check, so "done" stays checkable.
