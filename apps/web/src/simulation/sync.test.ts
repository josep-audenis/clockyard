// sync.ts imports the browser client (Worker), which the mock replaces at run time but tsc still reads.
/// <reference lib="dom" />
import { expect, test, vi } from "vitest";
import type { Command, Result } from "./protocol";

// The worker stands in as a callback: the test plays its replies.
const worker = vi.hoisted(() => ({ reply: (() => {}) as (result: Result) => void, sent: [] as Command[] }));
vi.mock("./client", () => ({
  startSimulation: (onResult: (result: Result) => void) => {
    worker.reply = onResult;
    return { send: (command: Command) => worker.sent.push(command), dispose: () => {} };
  },
}));

const { awaitingInputs, connectEngine, useSim, watchMemory } = await import("./sync");
const { useEditor } = await import("../editor/store");

test("a load the engine fails on answers that load: the error shows, nothing stays loaded or pending", () => {
  const stop = connectEngine();
  expect(worker.sent.map((c) => c.type)).toEqual(["load"]);
  expect(useSim.getState().stale).toBe(true);
  worker.reply({ type: "error", message: "bad description", load: true });
  expect(useSim.getState()).toMatchObject({ status: "error", error: "bad description", loaded: null, nets: null, runtime: [], stale: false });
  // An error from another command leaves the result alone.
  worker.reply({ type: "error", message: "switch value" });
  expect(useSim.getState()).toMatchObject({ error: "switch value", stale: false });
  stop();
});
test("assembler requests resolve from the replies carrying their request numbers, in any order (ADR 0019)", async () => {
  const { assemble, disassemble } = await import("./sync");
  const stop = connectEngine();
  worker.sent.length = 0;
  const words = assemble("LDI 5", undefined, 256);
  const lines = disassemble([0x1005]);
  const [first, second] = worker.sent as { request: number }[];
  // Answered out of order: each promise still gets its own reply.
  worker.reply({ type: "disassembled", request: second?.request ?? -1, lines: ["LDI 5"] });
  worker.reply({ type: "assembled", request: first?.request ?? -1, words: [0x1005], errors: [], second: 0 });
  await expect(words).resolves.toEqual({ type: "assembled", request: first?.request, words: [0x1005], errors: [], second: 0 });
  await expect(lines).resolves.toEqual(["LDI 5"]);
  stop();
});

test("an assembler request never waits forever: no engine, a failed request, or the engine stopping", async () => {
  const { assemble, disassemble } = await import("./sync");
  // Before the engine starts: answered at once, as an error with no line.
  await expect(assemble("NOP", undefined, 256)).resolves.toEqual({ words: [], errors: [{ line: 0, message: "Could not assemble: the engine is not running." }], second: 0 });
  const stop = connectEngine();
  worker.sent.length = 0;
  const failed = disassemble([1]);
  const { request } = worker.sent[0] as { request: number };
  worker.reply({ type: "error", message: "boom", request });
  await expect(failed).resolves.toBeNull();
  // A failed request is that request's business: the simulation's status is untouched.
  expect(useSim.getState().error).not.toBe("boom");
  const pending = assemble("NOP", undefined, 256);
  stop();
  await expect(pending).resolves.toMatchObject({ words: [], errors: [{ line: 0 }] });
});

test("a table is checked in the worker, and one that cannot be is an error, never a good table (ADR 0053)", async () => {
  const { checkTable } = await import("./sync");
  const table = { text: "NOP = 0", width: 8 };
  await expect(checkTable(table)).resolves.toEqual({ errors: [], failed: "Could not check the table: the engine is not running." });
  const stop = connectEngine();
  worker.sent.length = 0;
  const errors = checkTable(table);
  const [sent] = worker.sent as { request: number }[];
  expect(sent).toMatchObject({ type: "checkTable", table });
  worker.reply({ type: "tableChecked", request: sent?.request ?? -1, errors: [{ line: 1, message: "NOP has 1 bit, not 8" }] });
  await expect(errors).resolves.toEqual({ errors: [{ line: 1, message: "NOP has 1 bit, not 8" }] });
  // A worker that never starts answers what was asked, and what is asked later, with the reason.
  const waiting = checkTable(table);
  worker.reply({ type: "error", message: "worker failed to start", dead: true });
  const failed = { errors: [], failed: "Could not check the table: worker failed to start." };
  await expect(waiting).resolves.toEqual(failed);
  await expect(checkTable(table)).resolves.toEqual(failed);
  stop();
});

test("watched memories are read once a frame however many states arrive, a newly watched one at once; equal words keep their array (ADR 0021)", () => {
  vi.useFakeTimers();
  const stop = connectEngine();
  worker.reply({ type: "loaded", portNets: {}, wireNets: {} } as unknown as Result);
  const reads = () => worker.sent.filter((c) => c.type === "readMemory");
  worker.sent.length = 0;
  watchMemory(new Map([["s", 128]]));
  vi.advanceTimersByTime(20);
  expect(reads()).toEqual([{ type: "readMemory", component: "s", start: 0, count: 128 }]);
  worker.sent.length = 0;
  watchMemory(new Map([["s", 128]])); // the same screens: nothing new to read
  const state = { type: "state", nets: new Uint32Array(1), diagnostics: [], time: 1, running: true } as unknown as Result;
  for (let i = 0; i < 3; i++) worker.reply(state);
  vi.advanceTimersByTime(0);
  expect(reads()).toEqual([]);
  vi.advanceTimersByTime(20);
  expect(reads()).toHaveLength(1);
  worker.reply({ type: "memory", component: "s", start: 0, words: new Uint32Array([1, 2]), unknown: new Uint32Array() });
  const first = useSim.getState().memory.s;
  worker.reply({ type: "memory", component: "s", start: 0, words: new Uint32Array([1, 2]), unknown: new Uint32Array() });
  expect(useSim.getState().memory.s).toBe(first);
  worker.reply({ type: "memory", component: "s", start: 0, words: new Uint32Array([1, 3]), unknown: new Uint32Array() });
  expect([...(useSim.getState().memory.s ?? [])]).toEqual([1, 3]);
  // Unknown bits arrive beside the words, and change apart from them (ADR 0035).
  const words = useSim.getState().memory.s;
  worker.reply({ type: "memory", component: "s", start: 0, words: new Uint32Array([1, 3]), unknown: new Uint32Array([0, 1]) });
  expect(useSim.getState().memory.s).toBe(words);
  expect([...(useSim.getState().memoryUnknown.s ?? [])]).toEqual([0, 1]);
  // Equal unknown bits keep their array too, so a screen is not drawn again.
  const hidden = useSim.getState().memoryUnknown.s;
  worker.reply({ type: "memory", component: "s", start: 0, words: new Uint32Array([1, 3]), unknown: new Uint32Array([0, 1]) });
  expect(useSim.getState().memoryUnknown.s).toBe(hidden);
  // Words from another address arrive with it, in one update, even when they are equal (ADR 0049).
  const seen: unknown[] = [];
  const unsubscribe = useSim.subscribe((now) => seen.push([now.memoryStart.s, ...(now.memory.s ?? []), ...(now.memoryUnknown.s ?? [])]));
  worker.reply({ type: "memory", component: "s", start: 512, words: new Uint32Array([1, 3]), unknown: new Uint32Array([0, 1]) });
  worker.reply({ type: "memory", component: "s", start: 0, words: new Uint32Array([7, 8]), unknown: new Uint32Array() });
  unsubscribe();
  expect(seen).toEqual([[512, 1, 3, 0, 1], [0, 7, 8]]);
  // A state's unknown bits are kept beside its nets.
  worker.reply({ type: "state", nets: new Uint32Array([0, 1]), unknown: new Uint32Array([0, 1]), diagnostics: [], time: 1, running: true });
  vi.advanceTimersByTime(0);
  expect([...useSim.getState().unknown]).toEqual([0, 1]);
  stop();
  vi.useRealTimers();
});

test("why a run stopped is the worker's latest word on it, and a pause gives none (ADR 0021)", () => {
  vi.useFakeTimers();
  const stop = connectEngine();
  // Each state is applied once the messages already waiting are handled (ADR 0030).
  const state = (running: boolean, stopped?: Extract<Result, { type: "state" }>["stopped"]) => {
    worker.reply({ type: "state", nets: new Uint32Array(), unknown: new Uint32Array(), diagnostics: [], time: 0, running, ...(stopped && { stopped }) });
    vi.runAllTimers();
  };
  state(true);
  state(false, { reason: "lit", led: "l" });
  expect(useSim.getState()).toMatchObject({ running: false, stopped: { reason: "lit", led: "l" } });
  // The worker repeats it with later states (a switch flipped) and drops it after a command or a load.
  state(false, { reason: "lit", led: "l" });
  expect(useSim.getState().stopped).toEqual({ reason: "lit", led: "l" });
  state(false);
  expect(useSim.getState().stopped).toBeNull();
  // Paused by the user: the worker says nothing, so neither does the status bar.
  state(true);
  state(false);
  expect(useSim.getState().stopped).toBeNull();
  stop();
  vi.useRealTimers();
});

test("states that arrive faster than the page shows them are applied once, as the latest; one from before a load is not (ADR 0030)", () => {
  vi.useFakeTimers();
  const editor = useEditor.getState();
  const stop = connectEngine();
  worker.reply({ type: "loaded", portNets: {}, wireNets: {} } as unknown as Result);
  const state = (time: number) => ({ type: "state", nets: new Uint32Array([time]), diagnostics: [], time, running: true }) as unknown as Result;
  worker.reply(state(10));
  vi.runAllTimers();
  const epoch = useSim.getState().epoch;
  const applied: number[] = [];
  const unsubscribe = useSim.subscribe((s, before) => {
    if (s.time !== before.time) applied.push(s.time);
  });
  // The first state of a burst is shown at once; the rest of the burst only as its latest. A reset inside the held ones
  // (time back to 0) still counts a new epoch, though the run is past the shown time again by the latest.
  worker.reply(state(12));
  expect(applied).toEqual([12]);
  for (const time of [0, 20]) worker.reply(state(time));
  vi.runAllTimers();
  expect(applied).toEqual([12, 20]);
  expect(useSim.getState()).toMatchObject({ time: 20, epoch: epoch + 1, running: true });
  // A state waiting when a load is sent describes the circuit before it: its nets are not shown.
  worker.reply(state(21));
  worker.reply(state(22));
  useEditor.setState({ circuit: { components: [], junctions: [], wires: [{ id: "x", from: { junction: "a" }, to: { junction: "b" } }], notes: [] } });
  vi.runAllTimers();
  expect(useSim.getState().time).toBe(21);
  unsubscribe();

  // The load answered, then its states: a new circuit is a new epoch, even when its time is not below the last shown.
  worker.reply({ type: "loaded", portNets: {}, wireNets: {} } as unknown as Result);
  const before = useSim.getState().epoch;
  worker.reply(state(7));
  vi.runAllTimers();
  expect(useSim.getState()).toMatchObject({ time: 7, epoch: before + 1 });

  // Any other message applies a waiting state first: an error after a state stays the latest word.
  worker.reply(state(8));
  worker.reply(state(9));
  worker.reply({ type: "error", message: "boom", running: false });
  vi.runAllTimers();
  expect(useSim.getState()).toMatchObject({ time: 9, running: false, status: "error", error: "boom" });

  // A failure while one state is shown does not hold the next ones for good.
  const failing = useSim.subscribe((s) => {
    if (s.time === 30) throw new Error("subscriber");
  });
  expect(() => worker.reply(state(30))).toThrow("subscriber");
  failing();
  worker.reply(state(31));
  vi.runAllTimers();
  worker.reply(state(32));
  expect(useSim.getState().time).toBe(32);
  vi.runAllTimers();

  // A state still waiting when the engine stops is not shown.
  worker.reply(state(10));
  worker.reply(state(11));
  stop();
  vi.runAllTimers();
  expect(useSim.getState().time).toBe(10);
  useEditor.setState(editor, true);
  vi.useRealTimers();
});

test("waveforms: watch follows the load it belongs to, an open's load or an edit's answer drops the record, and so does the last unwatch (ADR 0026)", () => {
  vi.useFakeTimers();
  const before = useEditor.getState();
  const stop = connectEngine();
  worker.reply({ type: "loaded", portNets: {}, wireNets: {} } as unknown as Result);
  worker.sent.length = 0;
  const waves = (time: number) => ({ type: "waves", time, nets: [1], traces: [new Float64Array([0, 1, 0])] }) as Result;
  const circuit = {
    components: [
      { id: "s", kind: "switch" as const, position: { x: 0, y: 0 }, rotation: 0 as const, props: {} },
      { id: "l", kind: "led" as const, position: { x: 4, y: 0 }, rotation: 0 as const, props: {} },
    ],
    junctions: [],
    wires: [{ id: "w", from: { component: "s", port: "out" }, to: { component: "l", port: "in" } }],
    notes: [],
  };

  // A new circuit and a watch in one change: the load goes first, so the worker resolves the wire in it.
  useEditor.setState({ circuit, watches: ["w", "gone"] });
  expect(worker.sent.map((c) => c.type)).toEqual(["load", "watch"]);
  expect(worker.sent[1]).toEqual({ type: "watch", wires: ["w"] });
  // Read once a frame; a reply while the load is unanswered describes the circuit before it.
  vi.advanceTimersByTime(20);
  expect(worker.sent.at(-1)).toEqual({ type: "readWaves" });
  worker.reply(waves(3));
  expect(useSim.getState().waves).toBeNull();
  worker.reply({ type: "loaded", portNets: {}, wireNets: { w: 1 } } as unknown as Result);
  worker.reply(waves(4));
  expect(useSim.getState().waves?.time).toBe(4);

  // An edit that removes the watched wire: nothing is watched any more, so the record goes at once.
  useEditor.setState({ circuit: { ...circuit, components: circuit.components.slice(0, 1), wires: [], notes: [] } });
  expect(useSim.getState().waves).toBeNull();
  expect(worker.sent.at(-1)).toEqual({ type: "watch", wires: [] });
  worker.reply({ type: "loaded", portNets: {}, wireNets: {} } as unknown as Result);
  worker.reply(waves(5));
  expect(useSim.getState().waves).toBeNull();

  // Time going back (a load or a reset) counts a new epoch.
  const state = (time: number) => ({ type: "state", nets: new Uint32Array(1), diagnostics: [], time, running: false }) as unknown as Result;
  worker.reply(state(6));
  vi.runAllTimers();
  const epoch = useSim.getState().epoch;
  worker.reply(state(8));
  vi.runAllTimers();
  expect(useSim.getState().epoch).toBe(epoch);
  worker.reply(state(0));
  vi.runAllTimers();
  expect(useSim.getState().epoch).toBe(epoch + 1);

  stop();
  useEditor.setState(before, true);
  vi.useRealTimers();
});

test("inputs sent are awaited until a state of the current circuit, and only when the engine will answer them (ADR 0030)", () => {
  const loaded = (netCount: number) => worker.reply({ type: "loaded", netCount, portNets: {}, wireNets: {} } as unknown as Result);
  const state = { type: "state", nets: new Uint32Array(2), diagnostics: [], time: 1, running: false } as unknown as Result;
  const awaited = () => awaitingInputs(60_000);
  const toggle = (value: number) => useEditor.getState().setInput("awaited", value);
  // Validation errors: no nets, and the worker answers no inputs.
  let stop = connectEngine();
  loaded(0);
  toggle(1);
  expect(worker.sent.at(-1)).toEqual({ type: "setInputs", values: { awaited: 1 } });
  expect(awaited()).toBe(false);
  stop();
  // Inputs sent with a load pending (here, restored after it) are the load's to answer.
  stop = connectEngine();
  expect(worker.sent.slice(-2).map((c) => c.type)).toEqual(["load", "setInputs"]);
  // Restored after a load: they settle whole even while delta stepping is on (ADR 0048); a toggle (above) does not say so.
  expect(worker.sent.at(-1)).toMatchObject({ type: "setInputs", restore: true });
  expect(awaited()).toBe(false);
  loaded(2);
  toggle(0);
  expect(awaited()).toBe(true);
  worker.reply(state);
  expect(awaited()).toBe(false);
  // A stopped engine owes nothing.
  toggle(1);
  expect(awaited()).toBe(true);
  stop();
  expect(awaited()).toBe(false);
});

test("an edit's load keeps state, an open's starts again even when nothing changed, and only an open starts an epoch (ADR 0033)", () => {
  vi.useFakeTimers();
  const before = useEditor.getState();
  const stop = connectEngine();
  const loads = () => worker.sent.filter((c) => c.type === "load").map((c) => (c as { keep: boolean }).keep);
  expect(loads().at(-1)).toBe(false);
  worker.reply({ type: "loaded", portNets: {}, wireNets: { w: 1 } } as unknown as Result);
  const state = (time: number) => ({ type: "state", nets: new Uint32Array(2), diagnostics: [], time, running: false }) as unknown as Result;
  worker.reply(state(10));
  vi.runAllTimers();
  const epoch = useSim.getState().epoch;
  const waves = { type: "waves", time: 10, nets: [1], traces: [new Float64Array([0, 1, 0])] } as Result;
  useEditor.setState({ watches: ["w"], circuit: { ...before.circuit, wires: [{ id: "w", from: { junction: "a" }, to: { junction: "b" } }] } });
  worker.reply({ type: "loaded", portNets: {}, wireNets: { w: 1 } } as unknown as Result);
  worker.reply(state(10));
  vi.runAllTimers();
  worker.reply(waves);
  expect(useSim.getState().waves).not.toBeNull();

  // An edit: kept, and the record stays shown until the load is answered, then is read again.
  const count = worker.sent.length;
  const circuit = useEditor.getState().circuit;
  const extra = { id: "x", kind: "switch" as const, position: { x: 0, y: 0 }, rotation: 0 as const, props: {} };
  useEditor.setState({ circuit: { ...circuit, components: [...circuit.components, extra] } });
  expect(loads().at(-1)).toBe(true);
  expect(useSim.getState().waves).not.toBeNull();
  worker.reply({ type: "loaded", portNets: {}, wireNets: { w: 1 } } as unknown as Result);
  expect(useSim.getState().waves).toBeNull();
  worker.reply(state(12));
  vi.runAllTimers();
  expect(worker.sent.slice(count).some((c) => c.type === "readWaves")).toBe(true);
  // Time went on, so the waveform panel keeps its cursor.
  expect(useSim.getState().epoch).toBe(epoch);

  // An open with the same circuit still loads, without keep, drops the record at once, and starts a new epoch whatever
  // the time.
  worker.reply(waves);
  expect(useSim.getState().waves).not.toBeNull();
  const sent = loads().length;
  useEditor.setState({ opens: useEditor.getState().opens + 1 });
  expect(loads().length).toBe(sent + 1);
  expect(loads().at(-1)).toBe(false);
  expect(useSim.getState().waves).toBeNull();
  worker.reply({ type: "loaded", portNets: {}, wireNets: {} } as unknown as Result);
  worker.reply(state(14));
  vi.runAllTimers();
  expect(useSim.getState().epoch).toBe(epoch + 1);

  stop();
  useEditor.setState(before, true);
  vi.useRealTimers();
});
