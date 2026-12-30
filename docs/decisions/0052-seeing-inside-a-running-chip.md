# 0052. Seeing inside a running chip

- Status: Accepted
- Date: 2026-12-30
- Depends on: ADR 0051 (the Phase 10 plan, increment 1); ADRs 0012,
  0016, 0017, 0021, 0026, 0033, 0035, 0038, 0040, 0044, 0048

## Context

ADR 0051 asks for a chip that can be opened while the circuit around it
runs, at any depth, without a reload. It leaves to this ADR whether the
view can be edited, whether inputs inside a chip can be used, what a pin
shows, how paths are shown, and what speed the view must hold.

What exists:

- **The engine runs one flat circuit.** A part or wire inside an instance
  has a path for an ID: wire `w3` of `alu`, inside `cpu`, is
  `cpu/alu/w3`.
- **These already take or give full paths:**
  - `wireNets` and `wireWidths`, for every wire;
  - `portNets`, for every primitive;
  - `readMemory`, `watch` and `setInputs`.
- **These do not:**
  - `portNets` lists an instance's output pins only on the sheet being
    simulated. A register inside a CPU chip has none.
  - The pins of a definition are junctions once it is flattened, so they
    have no ports.
  - `netDrivers`, `busDrivers`, diagnostics and a held settle's next parts
    are cut to the first part of the path (`top` and `lift` in
    `elaborate.rs`).
- **The editor has one sheet.** The store's `circuit` is at once what is
  simulated, drawn, edited and saved with its definition. *Edit
  component* swaps it for the definition's and counts an open, so the
  engine starts again at tick 0 (ADR 0033).
- **IDs repeat between sheets.** An ID is unique on its sheet only. The
  generated files name their wires `w0`, `w1` and so on in every
  definition. On challenge 10's bench, the main sheet and the CPU's share
  the parts `clk`, `out`, `fetch` and `halt`, and 57 wire IDs. An action
  given an ID from the sheet drawn could therefore reach another part on
  the sheet simulated.
- **A button inside a chip cannot be pressed** from the circuit that uses
  it (ADR 0038, item 1). Nothing in the editor could reach it.

Measured for this ADR, on the load reply's JSON: naming every driver by
its full path, and adding ports for nested instances and for pins, makes
the reply larger by 15 to 21%.

| Circuit | Reply now | Added |
|---|---:|---:|
| Challenge 10's solution | 38 kB | 8 kB |
| `cpu4` bench | 84 kB | 17 kB |
| `cpu-1k` | 173 kB | 34 kB |
| `cpu-10k` | 1,569 kB | 297 kB |
| `adder-10k` | 2,358 kB | 349 kB |

Copying the reply's tables with a chip's prefix cut off takes about 70 ms
on `cpu-10k`. Looking up single paths needs no copy.

## Decision

1. **A live view is a path, kept beside the sheet.** The store gains
   `inside`: the instance IDs from the simulated sheet down to the chip
   shown, empty when none is open. `circuit` goes on being the sheet that
   is simulated, edited and saved.
   - What is drawn, inspected and read out is the *shown* sheet: the
     definition that the path leads to, or `circuit` when it is empty.
   - Opening and closing a view sends no load, because nothing the engine
     is sent has changed. Time, registers, RAM, a run under way, a held
     settle and the waveforms all go on.
   - It is view state, like the selection: not saved, not in undo
     history, and gone when another sheet or document opens.
   - It starts from whatever sheet is simulated, so a chip can also be
     looked into from a definition's own sheet.

2. **The engine reports full paths, and the editor cuts them.**
   - `sim-core` gives `netDrivers`, `busDrivers`, runtime diagnostics,
     load warnings and a held settle's parts by full path.
   - `portNets` lists every instance's output pins at every depth, and
     each pin inside an instance: `out` for an input pin and `in` for an
     output pin, as on the definition's own sheet. A pin that no wire
     reaches is left out, as now.
   - Errors that refuse a load stay cut to the simulated sheet. With no
     circuit loaded there is nothing to look into.
   - One function in the editor turns a path into what the shown sheet
     calls it: the part itself, the chip on this sheet that holds it, or
     nothing if it is elsewhere. On the simulated sheet it gives exactly
     what the engine reports today. It handles names only, never values.
   - A cut list drops its repeats and keeps the order it has today: held
     parts and bus drivers are sorted after the cut, and a diagnostic's
     IDs stay in the order first seen. Sorting before the cut would
     differ, since `cpu-2/a` sorts before `cpu/a`, but `cpu` before
     `cpu-2`.
   - A diagnostic's message names parts too, by full path already. In a
     view the editor cuts those names the same way; on the simulated
     sheet they read as now.
   - The editor looks a part up by its path when it needs it, rather than
     copying the tables on opening.
   - The rule is written in `docs/simulation-model.md` first.

3. **The view is for looking.** Parts and wires can be selected and
   inspected, but nothing in it can be placed, moved, wired, deleted or
   set.
   - **IDs in the view belong to the shown sheet.** Changing `inside`
     clears the selection in the same update, so a selection never
     outlives its sheet. Whatever else the editor keeps by ID holds full
     paths: input values, watched wires, memories read, and the canvas's
     hovered wire, focused keyboard and pressed button. On the simulated
     sheet a full path is the ID itself, so nothing changes there.
   - **The store decides, not only the controls.** Each action is one of:
     - *refused* while a view is open: every action that changes a
       circuit, Undo, Redo, copy, cut, paste, arming a part, *Make
       component*, and toggling a switch, which in a chip is a pin;
     - *working on the shown sheet:* select, select all, watch, and the
       values of push buttons and keyboards;
     - *unaffected:* the project's name and notes, renaming a definition,
       and adding definitions from a file. The last one reloads with the
       state kept (ADR 0033), and the view stays open. Deleting a
       definition in use is refused already.
   - The parts panel and the inspector's fields say why in one line:
     "You are looking inside a running chip. Edit component to change
     it."
   - *Edit component* is offered in the view. It works as it does now: it
     opens the definition alone, from tick 0. Its hint says that the run
     starts again.

4. **Opening and leaving.**
   - An instance's inspector gains *Look inside*, before *Edit
     component*. A double-click on a chip does the same. While the circuit
     has errors nothing is loaded, so it is unavailable and says so. If a
     reload fails while a view is open, the view closes.
   - The breadcrumb lists every level, such as "Main circuit › CPU ›
     Register 8 PC", each one a button back to that level. A level is
     named as the readout names the instance (ADR 0033), so two registers
     read as two.
   - The breadcrumb says "Live" in the view, and "On its own" on a
     definition's own sheet, so the two are told apart by words.
   - Opening a view fits it to the canvas. Going back restores the view
     each level had. *Edit component* keeps its present behaviour.
   - Opening and leaving move keyboard focus and are announced, as
     opening a sheet is.

5. **What parts show in the view.**
   - **A pin** shows its net's value, as a switch or LED does. A click on
     an input pin does nothing, and its inspector says the value comes
     from the sheet around the chip.
   - **An unconnected input pin** reads 0, as its readers do. A pin with no
     wire on either side reads "not connected", since "unknown" already
     means that the engine has not reported.
   - **Push buttons and keyboards work.** They are parts, not pins. The
     editor sends their value under their path. The worker's list of
     buttons, for its report of a short press (ADR 0038), includes those
     inside chips. This amends ADR 0038: a button inside a chip can be
     held in its live view.
   - **Changing the view lets go of them.** Leaving a sheet does so by
     starting the engine again; a view has no such restart. So before
     `inside` changes, the editor ends any gesture on the canvas and sends
     0 for whatever is held in the view, under its path.
   - **Memories and screens** are read by their path. A ROM's program
     shows the line at its address now, as on the main sheet. In
     challenges 11, 16, 18 and 20 the user's program sits in a chip,
     so this is the first time it can be followed there.
   - **Waveforms:** a wire in the view can be watched. A trace keeps its
     wire's path, is named with the chips it is in before its own name,
     and stays when the view changes. A net driven from outside the chip is
     named by the input pin it enters through. The limit of 16 covers all
     of them.
   - **Delta stepping:** the outline marks the next delta's parts on the
     shown sheet, or the chip that holds them. When none is on it, the
     status bar says the next delta is outside this chip.
   - **Problems** in a chip mark the part itself in its view, and the
     chip on the sheets above, as now. The problems dialog lists every
     problem of the circuit in any view, and names those elsewhere by
     their full path.
   - **Run until** goes on offering the simulated sheet's LEDs only.

6. **Speed.** Runs before and after, or with and without a view, are
   taken in turn on one quiet machine, and their medians compared, since
   single runs differ by 10 to 20% (`docs/performance.md`).
   - **The engine:** ticks per second of `cpu-1k` and `cpu-10k`, native,
     five runs each. Nothing in a tick changes, so the medians must lie
     within each other's range.
   - **Opening a file:** `cpu-10k`, whose reply grows the most of the CPU
     sheets, nine opens each. The median takes at most 10% longer.
   - **A view open:** the fixture of item 7 with a program that never
     halts, at the 10,000 setting, five runs each. With the CPU open, the
     median keeps at least 95% of the cycles it has on the main sheet.
   - The results are written in `docs/performance.md`.

7. **Tests.**
   - **A fixture that runs.** Challenge 10's solution has a switch for a
     clock and an empty program, so Step moves nothing there. The tests
     make their file from it: the switch `clk` becomes a clock, and the
     Program ROM gets `LDI 3`, `ADI 4`, `OUT`, `HLT`. It halts after 8
     cycles with 7 on its output, so a dead circuit fails. For the speed
     runs the program is `loop: ADI 1`, `OUT`, `JMP loop`.
   - **The reports, against today's.** Before the engine changes, its
     cut reports are recorded for the examples, the benches and a few
     small nested circuits: one with a bus conflict, one with a loop that
     does not settle, and one with a held settle. After it, the editor's
     cut of the real engine's full reports must equal the record
     (`sim-wasm.test.ts`). The big files are recorded as a digest.
   - **Native:** the same small circuits report the full paths written in
     the test, and a nested register's pin has the net of its wire. The
     test in `custom.rs` that says a nested instance has no entry is
     changed, since that is the point.
   - **Vitest, the store:** with a view open and an ID that also exists on
     the simulated sheet, each refused action leaves the circuits, input
     values, watches, clipboard and selection as they were. The others
     store the full path. An action in neither list fails the test, so a
     new one has to be placed. The cut is tested at three levels.
   - **Playwright, the increment's target** (ADR 0051), on the fixture:
     - The CPU is opened with *Look inside*. After every Step, the program
       counter and accumulator read what the program's steps give, until
       it halts with 7.
     - Both are one definition. Each is opened in turn and shows its own
       value.
     - Back on the main circuit, the cycle count is still 8.
   - **Playwright, the rest:** a run goes on through opening and leaving;
     a click on the CPU's `clk` pin changes nothing; nothing can be
     dragged or deleted; a selection made in the view is gone after it. A
     button held in a chip is read by the circuit, and reads 0 after the
     view is left. A trace from a chip stays after leaving.

8. **Order of work.** Each step is one pull request:
   1. The rule in `docs/simulation-model.md`, the engine's reports by full
      path, and the editor's cutting. Nothing looks different yet.
   2. The view: `inside`, drawing, breadcrumb, readout and the store's
      rules. Every inspector, memory, screen and program that reads by ID
      reads by path from this step on, so nothing shows the value of a
      part on another sheet. Watching, buttons and keyboards are off in
      the view until the next step. It carries the target's Playwright
      test.
   3. Buttons and keyboards, waveforms, the delta outline and problems in
      the view.
   4. The measurements, the challenge texts and example notes that say to
      open a component to see it work, and the roadmap. It closes
      increment 1.

## Alternatives considered

- **Editing in the live view.** The engine could keep the state, since it
  matches parts by path (ADR 0033). But one drag would change every
  instance, among them ones not on screen. Undo would have to cross
  sheets, whose histories are separate (ADR 0012). It can be added later
  on top of this view. Starting with it would hold the view back.
- **Make `circuit` the shown sheet,** as *Edit component* does. Drawing
  and inspecting would work unchanged. But saving, sharing, checking and
  simulating all take `circuit` for the document, and each would need to
  know when it is not. A mistake there loses work. A mistake with `inside`
  draws the wrong thing.
- **Tell the engine which chip is shown,** and have it report for that
  sheet. The editor would then cut nothing. But opening a chip would need
  an answer from the worker before it could be drawn, and a state already
  on its way would describe the sheet before.
- **Send the added names only when a chip is opened.** It would save 15 to
  21% of the load reply. It would also add a message, a wait and a second
  way to be out of date, for a cost that does not show at the sizes people
  build.
- **Pins that can be toggled in the view.** Something outside already
  drives them. Forcing a net is a different tool, with its own rules for
  two drivers.
- **Let *Edit component* alone open chips, with a switch between live and
  alone.** It has fewer buttons. But the one that restarts the run would
  then be a click away from the one that does not.

## Consequences

- A CPU built as a chip can be followed while it runs, in the user's own
  circuit and on every bench.
- The editor has two notions of a sheet, the simulated and the shown.
  Code that reads `circuit` must be checked once for which it means.
- `sim-core`'s reports change for any caller. The checks of challenges
  read `portNets` by names on their benches, which stay.
- The load reply grows by about a fifth for circuits made of chips.
- A definition is still edited alone. A change to it is seen live only
  after going back, and going back starts the run again, as now.
- Amended when this is built: ADR 0012 (signals inside an instance are
  not shown), ADR 0026 (nor watched), ADR 0038 (buttons in a component),
  and the ADRs that name parts inside an instance by the instance in the
  engine's reports (0016, 0033, 0040, 0044 and 0048).
- ADR 0051's target for this increment is met on the fixture of item 7,
  not on challenge 10's solution as it is.
- Increment 3's block-diagram computer can rely on this view.
