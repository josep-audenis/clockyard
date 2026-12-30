# 0048. Stepping one delta

- Status: Accepted; a held delta's parts are given by full path, and outlined
  in a chip's live view (ADR 0052)
- Date: 2026-12-15
- Depends on: ADR 0047 item 2.1 (Phase 9, increment 1); ADRs 0017, 0026,
  0033, 0035, 0038, 0044; brief §5.4; `docs/simulation-model.md`
  (Combinational evaluation, Execution controls, Waveforms)

## Context

A settle runs deltas until no net changes (`settle_nets` in
`crates/sim-core/src/sim.rs`). Each delta evaluates the dirty primitives
against one snapshot and applies their writes after. The editor only ever
sees the end: a switch change, a tick and a reset each settle to the end
before the worker sends a frame.

So nothing between the cause and the settled result can be seen:

- a control line that glitches for a delta;
- a bus that floats, or has two drivers, for a delta while its enables
  change (ADR 0035), which ADR 0044 rightly does not report;
- the order in which a clock edge reaches each register of a CPU, and the
  delta in which each one samples.

The brief lists "single simulation event step" among the execution
controls (§5.4). Phases 6 to 8 left it out until a need showed. ADR 0047
puts it first in Phase 9, before Reference CPU 4, whose control logic it
should help debug.

What the engine has that matters here:

- `delta(dirty, changed, marking)` is one round. A settle is that round in
  a loop, bounded by `limit = primitives + 64`.
- A settle takes a snapshot of the nets first, when the circuit has state.
  A flip-flop's edge is read against it. It also decides once whether the
  circuit is "murky", that is, whether it needs the four-state path.
- At the limit the settle marks the loop's changing bits `X` and clears
  what turned out known. Those rounds are the engine's way to end; they are
  not the circuit's behaviour.
- After the deltas, a settle records the watched nets (ADR 0026) and looks
  for bus conflicts (ADR 0044).
- A load and a reset first evaluate loop-free logic in topological order
  and then settle. That pre-pass is an optimisation with identical results.

## Decision

1. **The rule goes into `docs/simulation-model.md` first,** in a new
   subsection of Execution controls, "Stepping one delta". It replaces the
   line "Stepping a single delta is planned". It says what items 2 to 5
   say.

2. **A held settle.**
   - While delta stepping is on, an input change (a switch, a push button,
     a key) and a tick start a settle but run none of its deltas. The
     settle is then *held*: its dirty primitives are known, and nothing
     has been evaluated yet.
   - **One delta step** runs exactly one round of that settle, as the
     settle would have run it. The delta in which a flip-flop or RAM sees
     its clock rise is the delta in which it samples, as now.
   - When a round leaves nothing dirty, the settle ends as a whole settle
     ends: it records the watched nets, looks for bus conflicts and
     reports. Nothing is held any more.
   - With nothing held, one delta step starts the next tick (the clock to
     its next level) and holds it. A circuit without a clock has no next
     tick, so the step does nothing and the status says so.
   - **Every other command finishes a held settle first,** by running its
     remaining deltas at once, and then does what it does:
     - Step finishes the held settle and stops there. The next Step steps
       as before.
     - Run, and Run until, finish it and turn delta stepping off.
     - An edit finishes it and then reloads keeping state (ADR 0033).
     - Turning delta stepping off finishes it.
     - Reset drops it, since a reset settles from all-zero nets anyway.
     - Opening a file, example, project or link is a plain load, which
       drops it.
   - A load's and a reset's settle are never held, nor is the topological
     pre-pass stepped. They start from zero, and their deltas are the
     engine's start-up, not something the user changed.

3. **What the sheet shows while a settle is held.**
   - Every net shows its value after the last delta run: the canvas, the
     readout, the inspector, memories and the screen. A register that has
     sampled shows its new value; one that has not, its old one.
   - The parts the next delta will evaluate are marked on the canvas. A
     part inside a component instance is marked as the instance (ADR
     0016), as the engine names it everywhere.
   - The status bar says the circuit is settling, which delta comes next,
     and how many parts it will evaluate. While settled it says so, as
     now.
   - A bus conflict is not reported while held. It is looked for when the
     settle ends, as ADR 0044 decides, so a bus that clashes for one delta
     is seen on the canvas and in the readout (`X`) but not reported.
   - **Waveforms** record nothing until the settle ends, then record as a
     whole settle would. They keep one value per tick (ADR 0026); deltas
     are never recorded.

4. **The delta limit still holds.** A held settle counts its rounds. The
   step that reaches the limit runs the marking and clearing rounds at
   once, as a whole settle does, and reports the loop as unstable with the
   same message and parts. The marking rounds are never stepped one at a
   time.

5. **A settle run one delta at a time ends exactly where a whole settle
   does:** the same nets, unknown bits, flip-flop and memory state,
   watched records and report. A settle is deterministic and its rounds do
   not depend on who calls them, so this holds by construction. A property
   test holds it anyway.

6. **The engine.**
   - `Simulator` gains a held settle: its dirty list, its round count and
     the snapshot taken when it started. It also gains:
     - a way to start an input change or a tick without settling;
     - a one-delta step that returns whether the settle ended, the next
       delta's number, the parts it will evaluate (top-level IDs, each
       once) and, once ended, the settle's report;
     - a way to finish a held settle.
   - Every existing public operation finishes a held settle before it
     acts. So `tick`, `set_input`, `step_cycle`, `load_keeping`, `watch`
     and the rest keep their meaning, and none of their callers changes.
   - **A normal settle does not change.** `settle_nets` keeps its loop. The
     held settle reuses `delta` and adds no work to a settle that is not
     held. The `chain`, `fanout`, `adder`, `counters`, `bus` and `cpu`
     benchmarks in `docs/performance.md` are measured before and after the engine step,
     and the after numbers are written there.
   - The names are the engine step's to choose.

7. **The editor.**
   - A toggle, **Deltas**, sits with Step in the toolbar's run controls,
     pressed while delta stepping is on (`aria-pressed`). While it is on, a
     second button, **Next delta**, runs one delta step. Neither is labelled
     "Step", so neither is taken for it.
   - A key runs Next delta while delta stepping is on. The editor step
     picks one that no shortcut uses, and the shortcuts dialog lists it.
   - On a narrow window they fold with the other run controls, wherever
     those go then (ADR 0032, amended).
   - The worker sends a frame after each delta step, with the held
     settle's delta number and the parts it marks.

8. **Tests and target.**
   - **Native:**
     - The property test: random circuits, loops and tri-state buses
       included, each given random input changes and ticks. Every one is
       settled whole on one simulator, and one delta at a time on another.
       After each settle the two agree on nets, unknown bits, state,
       records and report. It includes circuits that reach the limit.
     - A chain of *n* NOT gates: after a switch change, delta *k* changes
       gate *k*'s output, and the settle ends after delta *n*.
     - Each command that finishes a held settle leaves the state a whole
       settle would have left.
   - **Web:** the worker's protocol, and the status text.
   - **Playwright, the target:**
     - On a switch driving a chain of NOT gates, with Deltas on, each Next
       delta moves the change one gate along and marks the next gate. The
       status says the circuit is settling, and Step finishes the settle.
     - On two tri-state buffers on one bus whose enables come from one
       select, one of them through a NOT, as ADR 0044's Playwright test
       builds them: with Deltas on, changing the select shows the bus at
       `Z` or `X` for a delta before it settles, and no conflict is
       reported. ADR 0047's target names the *Shared bus* example, but its
       two enables are separate switches, so a change there never makes
       the bus float for only a delta.

9. **Order of work.** Each step is one pull request:
   1. The rule in `docs/simulation-model.md`. No code.
   2. The engine: the held settle, its operations, the native tests, and
      the benchmarks before and after.
   3. `sim-wasm` and the worker: the commands and the frame, and their
      tests.
   4. The editor: the toggle, Next delta, its key, the status, the marks
      on the canvas; the Playwright target; the about page and the
      roadmap. This closes the increment.

   *As built (step 1):* the rule is `docs/simulation-model.md`'s
   "Stepping one delta", under Execution controls. Against the items
   above:
   - **Numbering (item 8 corrected):** a switch and a clock are
     primitives, so delta 1 evaluates them. On a chain of *n* NOT gates,
     gate *k* changes in delta *k* + 1, and the settle ends after delta
     *n* + 1.
   - **What holds (item 2 narrowed):** an input change, and the tick a
     delta step starts. Step's ticks run whole when nothing is held, and
     so does the switch restore the editor sends after every load.
   - **Step (item 6 corrected):** with a settle held, Step maps to
     finishing it, not to `step_cycle`, which would finish and then tick.
   - **Reports:** whoever finishes a held settle passes its report on
     first. Run does not tick if it ended `unstable`. The worker finishes
     explicitly before each command, so `watch`'s and `load_keeping`'s
     callers need no new return value. `load_keeping` reads `previous`
     by shared reference and cannot finish it itself.
   - **An input change while held** finishes the held settle and holds
     its own. It never joins the held one, whose snapshot predates it.
   - **The four-state path** is decided as in a whole settle: checked at
     the start, and switched on by a delta that makes a bit unknown.
   - **A bus** among the next delta's parts is named by all its buffers.
   - **No clock:** a step with nothing held changes nothing, time
     included, unlike a tick.
   - **Unaffected:** a challenge's check, since it runs on its own
     simulator.

   Waveforms gain one line saying a held settle records once, when it
   ends. Test obligations gain the property test on both paths, the
   chain, the names, the records, the table and the input change while
   held.

   *As built (step 2):*
   - **`Simulator`** gains `hold_inputs`, `step_delta`, `finish` and
     `held`, which returns a `Holding`: the next delta's number and its
     parts. `settle_nets` is split into its start (`start_settle`), its
     run of deltas (`run_deltas`) and the limit's tail (`give_up`). A
     held settle calls the same three and the same end (`settled`), so
     nothing in a delta knows whether it is held.
   - **The guards:** `set_input(s)`, `tick`, `tick_until`, `step_cycle`,
     `watch` and `watch_wires` finish a held settle first and put its
     report before their own (`watch` returns none). `reset` drops it.
     `load_keeping` cannot finish `previous`, which it only reads, so it
     asserts in debug builds that none is held. The worker finishes
     first (step 3).
   - **Run after an unstable finish:** the engine's `tick` still ticks
     after a held settle that ends `unstable`, as `tick` does after a
     whole settle that did. Not ticking is Run's rule, so the worker
     calls `finish` itself and checks the report (step 3). The property
     test found this. Refusing in `tick` would have left a different
     state than the same commands run whole.
   - **Tests:**
     - A unit test in `sim.rs` runs random circuits on the two-state and
       four-state paths. It holds and steps each command part way or to
       the end, then finishes it with a tick, a `step_cycle`, a reset, a
       `tick_until` or `finish`. It compares reports, state and records
       with the same commands run whole. A reset drops a held settle's
       report, as the rule says.
     - The random circuits have no tri-state buffers, so
       `tests/delta.rs` adds a bus with one select, one enable through a
       NOT. Selecting one way clashes for a delta, the other way floats,
       neither is reported, and the bus is named by its buffers.
       `tests/delta.rs` also covers the chain's numbering, records while
       held, an input change while held (after a delta, and before any),
       a refused value, a held tick, a held settle reaching the limit on
       exactly its last step, and a step with no clock.
   - **An input change while held** checks its values, then finishes
     the held settle, then sets the switches. The first version set
     them before finishing, so a held settle with its switch still dirty
     ended on the new value: raised, held and lowered before any delta, a
     switch clocking a flip-flop lost its edge. The review found it. The
     property test now also holds a change with no delta run and follows
     it with `set_inputs` or `hold_inputs`, and fails on the first
     version. A refused value finishes nothing and changes nothing.
   - **Step:** the engine's `step_cycle` finishes a held settle and then
     ticks. The rule's Step stops after finishing, so the worker calls
     `finish` for Step, as for Run (step 3).
   - **`hold_inputs` with no values** holds a settle with nothing dirty,
     which the next step ends at once, as a whole settle of nothing
     would. The worker never sends one.
   - **Performance:** no change measurable. Fifteen interleaved pairs
     are in `docs/performance.md`, and their medians and pair counts
     disagree in direction.

   *As built (step 3):*
   - **`sim-wasm`:** `Engine` gains `hold_inputs`, `step_delta`,
     `finish` and `held` (JSON `{ delta, parts }`, or nothing). Its
     `load` finishes a held settle before an edit carries state and drops
     it on an open. The finished report is not returned, because the
     load's own settle replaces it.
   - **Protocol:** two commands, `deltas` (on or off) and `delta`. A
     `state` carries `deltas` while delta stepping is on, and `held` while
     a settle is held. The worker owns the toggle's state, because Run
     turns it off.
   - **The switch restore after a load** is marked `restore` by
     `simulation/sync.ts` and settles whole. The worker cannot tell it
     from a change by order alone: a circuit with no switches sends none.
   - **Turning delta stepping on pauses a run.** The rule does not say.
     A run's ticks are whole settles, so a change held while one runs
     would be finished by the next slice before anyone saw a delta.
   - **The worker finishes first** for Step (finish and stop, no
     `step_cycle`), Run (no run if the finish ended `unstable`, which sets
     `stopped`), `watch` and turning delta stepping off. Each sends the
     finished report. A delta step clears `stopped`, as Step does.
   - **Tests:** `workers/sim.worker.test.ts` runs the worker module on
     the real engine, with its wasm initialised synchronously and
     `postMessage` collected. It is the first test of the worker itself.
     `sim-wasm`'s Rust tests cover an edit finishing a held tick and an
     open dropping it. `sync.test.ts` covers the `restore` mark.
   - **No-clock status:** a delta step with nothing held and no clock
     answers with a state like the one before. The editor step shows why
     (step 4).

   *As built (step 4):*
   - **Toolbar:** Deltas sits after Reset, with `aria-pressed` and the
     running clock's accent while on. Next delta shows only while
     delta stepping is on. On a narrow window both fold to icons with
     Step and Reset.
   - **Key:** `.`, while delta stepping is on and the canvas has the
     keyboard. Keys a keyboard part or a bound push button holds never
     reach it. The shortcuts dialog lists it.
   - **Status:** while held, "Settling" and "Delta *n* is next, on *k*
     parts. Next delta runs it; Step finishes the settle." While delta
     stepping is on and nothing is held, the status says what to do
     next. With no clock, it says Next delta has no tick to start.
   - **Canvas:** each part the next delta evaluates gets a dashed outline
     in the accent colour. Dashed, so it is told from a selection by more
     than colour. The canvas host lists them in `data-next` for the
     browser tests.
   - **Run after an unstable finish** shows "Stopped" with the loop's
     report, as a run that stopped itself on one does. No new handling
     was needed.
   - **Tests:** the two Playwright targets in `e2e/editor.e2e.ts`.

## Alternatives considered

- **Next delta always available, with no toggle.** It would have to start
  a held settle from a settled circuit, so only the next tick could be
  stepped. A switch change settles at once and could not be watched. The
  toggle says when input changes are held, and it costs one button.
- **Step held, Delta replacing Step while the toggle is on.** Step's
  meaning, a clock cycle, would then depend on a mode. Two buttons with
  their own names keep each one meaning one thing.
- **Recording deltas in waveforms.** Waveforms keep one value per tick,
  and their time axis is ticks (ADR 0026). Deltas inside a tick would need
  a second axis and a record far larger than now. The canvas and the
  readout already show each delta while it is held.
- **Stepping the marking rounds at the limit.** They are how the engine
  ends a loop that does not settle (ADR 0035), not what the circuit does.
  Stepping them would show bits turning `X` in an order that means
  nothing.
- **Reporting a bus conflict that lasts one delta.** ADR 0044 decided that
  a conflict counts once settled, because every bus clashes or floats
  briefly while its enables change. The canvas shows the `X` while held;
  a report would be noise.
- **Holding a load's and a reset's settle too.** Their deltas start from
  all-zero nets and include the topological pre-pass. They show the
  engine starting up, not a change the user made.
- **A separate, slower engine path for delta stepping.** Two paths could
  disagree. Reusing `delta` makes the held settle the same rounds as a
  whole one, and the property test only has to confirm it.

## Consequences

- The engine holds state between calls that it never held before: an
  unfinished settle. Every public operation must finish it first, and the
  native tests check each one.
- A frame can now show a circuit that is not settled. The status bar and
  the marks say so, so it is not mistaken for a settled one.
- The worker's protocol gains commands and a frame field, so its tests
  change with it.
- The toolbar gains a toggle and a button, and the shortcuts dialog a key.
- `docs/simulation-model.md` loses "Stepping a single delta is planned".
  The roadmap's "Not yet" lists from Phase 3 stay as the history they are.
- Reference CPU 4 (ADR 0047 item 2.2) is built with this available.
