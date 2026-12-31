import init, { assemble, assemble_with, check, check_table, disassemble, disassemble_with, Engine } from "../generated/sim-wasm/sim_wasm.js";
import type { Command, Diagnostic, Held, Result, Stopped } from "../simulation/protocol";
import { mergeChunks } from "../simulation/conflicts";
import { isButton, notePresses } from "../simulation/presses";

const reply = (result: Result, transfer: Transferable[] = []) => postMessage(result, { transfer });

// Every command awaits the same promise, so commands still run in arrival order.
let engine: Engine | null = null;
let hasCircuit = false;
const ready = init().then(
  () => {
    engine = new Engine();
    reply({ type: "ready" });
  },
  (error: unknown) => reply({ type: "error", message: `failed to load engine: ${String(error)}` }),
);

/** Wall time between slices of a run, and the share of it spent ticking (ADR 0017). */
const SLICE_MS = 16;
const BUDGET_MS = 8;
/** Ticks per engine call inside a slice, so the budget is checked often without a call per tick. */
// shortcut: the budget is checked between chunks, so a chunk on a large circuit can overrun it; grow the chunk adaptively when circuits get that big.
const CHUNK = 64;

/** While running: the speed, the LED it runs until (if any), when the last slice ran, and the part of a tick owed since. */
let run: {
  cyclesPerSecond: number;
  until: string | null;
  last: number;
  owed: number;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

/** Port nets of the circuit loaded now (empty when it failed validation): whether a run's LED exists. */
let ports: Record<string, unknown> = {};

/** The wires to record (ADR 0026), and the loaded circuit's nets of them, each once, as the engine records them. */
let watching: string[] = [];
let watchedNets: number[] = [];

/** Records the watched wires' nets, as they are in the circuit loaded now; a net still watched keeps its record. */
const watch = () => {
  if (engine && hasCircuit) engine.watch(watching);
  watchedNets = hasCircuit && engine ? Array.from(engine.recorded_nets()) : [];
};

/**
 * ADR 0038: the push buttons of the circuit loaded now, in chips too, by path, and the tick each one held went to 1. A release at that same
 * tick while a run is going is reported: no tick, so no clock edge, fell while it was held.
 */
let buttons: { has(path: string): boolean } = new Set<string>();
const pressedAt = new Map<string, number>();

/** The last settle's runtime diagnostics, sent again by run and pause so they do not clear an unstable report. */
let last: Diagnostic[] = [];

/** Why the last run ended by itself (ADR 0021), sent with every state until a load or a run command clears it. */
let stopped: Stopped | null = null;

/** Whether delta stepping is on (ADR 0048): input changes hold their settle, and `delta` steps it. */
let deltas = false;

/** The held settle's next delta, if one is held. */
const held = (): Held | undefined => {
  const next = hasCircuit ? engine?.held() : undefined;
  return next ? (JSON.parse(next) as Held) : undefined;
};

/** Runs the rest of a held settle; its report, or null when none was held (ADR 0048: whoever finishes one reports it). */
const finish = (): Diagnostic[] | null => (engine && held() ? (JSON.parse(engine.finish()) as Diagnostic[]) : null);

const state = (diagnostics: Diagnostic[]) => {
  last = diagnostics;
  const next = held();
  reply({
    type: "state",
    nets: engine?.nets() ?? new Uint32Array(),
    unknown: engine?.unknown() ?? new Uint32Array(),
    diagnostics,
    time: engine?.time() ?? 0,
    running: run !== null,
    ...(stopped && { stopped }),
    ...(deltas && { deltas: true as const }),
    ...(next && { held: next }),
  });
};

const pause = () => {
  if (run) clearTimeout(run.timer);
  run = null;
};

/**
 * One slice of a run: as many ticks as the speed calls for since the last slice, within the budget.
 * Wall time only decides how many ticks run, never what a tick does, so the state after n ticks is
 * the same at any speed or frame rate. Ticks the budget cannot fit are dropped, not caught up later.
 */
function slice() {
  if (!run || !engine) return;
  const now = performance.now();
  run.owed += ((now - run.last) / 1000) * run.cyclesPerSecond * 2;
  run.last = now;
  let ticks = Math.floor(run.owed);
  run.owed -= ticks;
  // Each chunk's report, merged before it is sent, so a bus in conflict in any chunk of the frame is named (ADR 0044).
  const chunks: { diagnostics: Diagnostic[]; time: number }[] = [];
  const ran = ticks > 0 && hasCircuit;
  try {
    while (hasCircuit && ticks > 0 && performance.now() - now < BUDGET_MS) {
      const count = Math.min(ticks, CHUNK);
      ticks -= count;
      // While the loaded circuit lacks the LED (an edit removed it, or the circuit has errors for now), the run goes on
      // plainly; it waits for the LED again as soon as a load has it, so the choice is never lost.
      const until = run.until && ports[run.until] ? run.until : null;
      let diagnostics: Diagnostic[];
      if (until) {
        // Stops at the exact tick the LED lights, wherever the chunks fall (ADR 0019).
        const result = JSON.parse(engine.tick_until(count, until)) as { rose: boolean; diagnostics: Diagnostic[] };
        diagnostics = result.diagnostics;
        if (result.rose) {
          pause();
          stopped = { reason: "lit", led: until };
        }
      } else {
        diagnostics = JSON.parse(engine.tick(count)) as Diagnostic[];
      }
      chunks.push({ diagnostics, time: engine.time() });
      // A loop that does not settle pauses the run (ADR 0017). The warning that its X remains does not (ADR 0035).
      if (diagnostics.some((d) => d.severity === "error")) {
        pause();
        stopped = { reason: "unstable" };
      }
      if (!run) break;
    }
  } catch (error) {
    pause();
    reply({ type: "error", message: String(error), running: false });
    return;
  }
  if (ran) state(mergeChunks(chunks));
  if (run) run.timer = setTimeout(slice, SLICE_MS);
}

onmessage = async (event: MessageEvent<Command>) => {
  await ready;
  const command = event.data;
  // Load failure was already reported; calling into the uninitialised module would replace that message. A
  // request (assembler or check) still gets its answer, so nothing waits for it forever.
  if (!engine) {
    if ("request" in command) reply({ type: "error", message: "the engine failed to load", request: command.request });
    return;
  }
  // Set once a load has been answered, so a later failure is not taken for the load's.
  let answered = false;
  // A new run, a pause, a step, a reset or a new circuit (time back to 0) ends what the reason described.
  if (command.type === "load" || command.type === "run" || command.type === "pause" || command.type === "step" || command.type === "reset") stopped = null;
  try {
    switch (command.type) {
      case "load": {
        // The initial settle's result goes with the state, so the next settle (e.g. restored switch positions) replaces it.
        // A run keeps running: from time 0 after an open, from the kept time after an edit (ADRs 0017, 0033).
        hasCircuit = false;
        watchedNets = [];
        const { circuit } = command;
        buttons = { has: (path) => isButton(circuit, path) };
        // An edit's load keeps the press ticks of buttons still there, so a reload that sends a held 1 again starts nothing.
        for (const id of pressedAt.keys()) if (!command.keep || !buttons.has(id)) pressedAt.delete(id);
        const { runtime, ...loaded } = JSON.parse(engine.load(JSON.stringify(command.circuit), command.keep ?? false));
        hasCircuit = loaded.netCount > 0;
        reply({ type: "loaded", ...loaded });
        answered = true;
        ports = loaded.portNets;
        // Recorded from the load's own time, before any slice can tick.
        watch();
        state(runtime);
        // The editor sends the switch values next: no slice may tick between the two (ADR 0017 item 4).
        if (run) {
          clearTimeout(run.timer);
          run.last = performance.now();
          run.timer = setTimeout(slice, SLICE_MS);
        }
        break;
      }
      case "setInputs": {
        for (const id of notePresses(pressedAt, buttons, command.values, engine.time(), run !== null)) reply({ type: "short", component: id });
        // After validation errors there is nothing to set; the client re-sends inputs with the next load. While delta
        // stepping is on, a change holds its settle; the values restored after a load never do (ADR 0048).
        const values = JSON.stringify(command.values);
        if (hasCircuit) state(JSON.parse(deltas && !command.restore ? engine.hold_inputs(values) : engine.set_inputs(values)));
        break;
      }
      case "run": {
        pause();
        // A held settle is finished and delta stepping turned off; a settle that ended unstable starts no run (ADR 0048).
        const finished = finish();
        deltas = false;
        if (finished?.some((d) => d.severity === "error")) {
          stopped = { reason: "unstable" };
          state(finished);
          break;
        }
        run = {
          cyclesPerSecond: command.cyclesPerSecond,
          until: command.until ?? null,
          last: performance.now(),
          owed: 0,
          timer: setTimeout(slice, SLICE_MS),
        };
        state(finished ?? last);
        break;
      }
      case "pause":
        pause();
        state(last);
        break;
      case "step": {
        pause();
        // With a settle held, Step finishes it and stops there (ADR 0048).
        const finished = finish();
        state(finished ?? (hasCircuit ? JSON.parse(engine.step_cycle()) : []));
        break;
      }
      case "deltas": {
        // Ticks of a run are whole settles, so turning delta stepping on pauses it.
        if (command.on) pause();
        const finished = command.on ? null : finish();
        deltas = command.on;
        state(finished ?? last);
        break;
      }
      case "delta": {
        if (!deltas || !hasCircuit) break;
        stopped = null;
        const before = held();
        const time = engine.time();
        const report = JSON.parse(engine.step_delta()) as Diagnostic[];
        // No clock and nothing held: nothing changed, so the last report stands.
        state(!before && !held() && engine.time() === time ? last : report);
        break;
      }
      case "reset":
        pause();
        // With no circuit (an edit's errors), the engine drops the one it kept, so the fix starts clean (ADR 0033).
        state(JSON.parse(engine.reset()));
        // Time is back to 0, and a button still held was held from there.
        for (const id of pressedAt.keys()) pressedAt.set(id, 0);
        break;
      case "watch": {
        // The engine would finish a held settle by itself, and lose its report.
        const finished = finish();
        watching = command.wires;
        watch();
        if (finished) state(finished);
        break;
      }
      case "readWaves": {
        const loaded = engine;
        const traces = watchedNets.map((_, i) => loaded.wave(i) ?? new Float64Array());
        reply({ type: "waves", time: engine.time(), nets: watchedNets, traces }, traces.map((t) => t.buffer));
        break;
      }
      case "readMemory": {
        const { component, start, count } = command;
        reply({ type: "memory", component, start, words: engine.memory(component, start, count) ?? new Uint32Array(), unknown: engine.memory_unknown(component, start, count) ?? new Uint32Array() });
        break;
      }
      // The assembler lives in the same module (crates/asm through sim-wasm, ADR 0019); it simulates nothing.
      case "assemble": {
        const { request, source, isa, room } = command;
        const answer = typeof isa === "object" ? assemble_with(source, isa.text, isa.width, room) : assemble(source, isa ?? "");
        reply({ type: "assembled", request, ...JSON.parse(answer) });
        break;
      }
      case "disassemble": {
        const { request, words, isa } = command;
        const lines = typeof isa === "object" ? disassemble_with(Uint32Array.from(words), isa.text, isa.width) : words.map((w) => disassemble(w, isa ?? ""));
        reply({ type: "disassembled", request, lines });
        break;
      }
      case "checkTable":
        reply({ type: "tableChecked", request: command.request, errors: JSON.parse(check_table(command.table.text, command.table.width)) });
        break;
      // A bench of its own (ADR 0025): the loaded circuit and any run are untouched.
      case "check":
        reply({ type: "checked", request: command.request, report: JSON.parse(check(JSON.stringify(command.circuit), JSON.stringify(command.challenge), command.bench && JSON.stringify(command.bench))) });
        break;
    }
  } catch (error) {
    // `running`: a step or reset that failed has already paused the run.
    reply({
      type: "error",
      message: String(error),
      running: run !== null,
      ...(command.type === "load" && !answered && { load: true as const }),
      ...("request" in command && { request: command.request }),
    });
  }
};
