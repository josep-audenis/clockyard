// The worker's delta-stepping commands (ADR 0048), run on the real engine: the module is loaded with its wasm
// initialised synchronously, `postMessage` collected, and commands given to its `onmessage`.
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { CircuitDescription, Command, Result } from "../simulation/protocol";

vi.mock("../generated/sim-wasm/sim_wasm.js", async (actual) => {
  const module = await actual<typeof import("../generated/sim-wasm/sim_wasm.js")>();
  module.initSync({ module: readFileSync(new URL("../generated/sim-wasm/sim_wasm_bg.wasm", import.meta.url)) });
  return { ...module, default: () => Promise.resolve() };
});

type State = Extract<Result, { type: "state" }>;
const replies: Result[] = [];
let handle: (event: { data: Command }) => Promise<void>;

beforeAll(async () => {
  const scope = globalThis as unknown as { postMessage: (r: Result) => void; onmessage: typeof handle | null };
  scope.postMessage = (result) => replies.push(result);
  scope.onmessage = null;
  await import("./sim.worker");
  if (!scope.onmessage) throw new Error("the worker set no handler");
  handle = scope.onmessage;
});

// Each test starts with no run and delta stepping off, whatever the last one left.
afterEach(async () => {
  await handle({ data: { type: "pause" } });
  await handle({ data: { type: "deltas", on: false } });
});

/** Sends a command; the state replies it caused. */
const send = async (command: Command): Promise<State[]> => {
  const from = replies.length;
  await handle({ data: command });
  return replies.slice(from).filter((r): r is State => r.type === "state");
};

/** The one state a command answered with. */
const one = async (command: Command): Promise<State> => {
  const states = await send(command);
  expect(states).toHaveLength(1);
  const [state] = states;
  if (!state) throw new Error("no state");
  return state;
};

const wire = (id: string, from: string, to: string) => {
  const ref = (spec: string) => {
    const [component = "", port = ""] = spec.split(".");
    return { component, port };
  };
  return { id, from: ref(from), to: ref(to) };
};

const circuit = (components: CircuitDescription["components"], connections: CircuitDescription["connections"]): CircuitDescription => ({
  components,
  connections,
  junctions: [],
  definitions: [],
});

/** A switch, two NOT gates in a line, an LED: no clock. */
const chain = circuit(
  [
    { id: "s", kind: "switch" },
    { id: "n1", kind: "not" },
    { id: "n2", kind: "not" },
    { id: "l", kind: "led" },
  ],
  [wire("w1", "s.out", "n1.in"), wire("w2", "n1.out", "n2.in"), wire("w3", "n2.out", "l.in")],
);

/** A switch enabling a NOT fed back through an AND: a loop that oscillates once enabled; and a clock. */
const ring = circuit(
  [
    { id: "e", kind: "switch" },
    { id: "a", kind: "and" },
    { id: "n", kind: "not" },
    { id: "k", kind: "clock" },
  ],
  [wire("w1", "e.out", "a.a"), wire("w2", "n.out", "a.b"), wire("w3", "a.out", "n.in")],
);

test("with delta stepping on, a change is held and stepped, and Step finishes it and stops", async () => {
  await send({ type: "load", circuit: chain });
  // Restored values settle whole even while delta stepping is on.
  expect((await one({ type: "deltas", on: true })).deltas).toBe(true);
  expect((await one({ type: "setInputs", values: { s: 1 }, restore: true })).held).toBeUndefined();
  let state = await one({ type: "setInputs", values: { s: 0 } });
  expect(state.held).toEqual({ delta: 1, parts: ["s"] });
  state = await one({ type: "delta" });
  expect(state.held).toEqual({ delta: 2, parts: ["n1"] });
  // Step finishes the settle and ticks nothing.
  state = await one({ type: "step" });
  expect(state).toMatchObject({ time: 0, deltas: true, diagnostics: [] });
  expect(state.held).toBeUndefined();
  // No clock: a delta step with nothing held changes nothing.
  state = await one({ type: "delta" });
  expect(state.held).toBeUndefined();
  expect(state.time).toBe(0);
  // Turning delta stepping off finishes a held settle; then `delta` does nothing.
  await send({ type: "setInputs", values: { s: 1 } });
  state = await one({ type: "deltas", on: false });
  expect(state.held).toBeUndefined();
  expect(state.deltas).toBeUndefined();
  expect(await send({ type: "delta" })).toEqual([]);
  expect((await one({ type: "setInputs", values: { s: 0 } })).held).toBeUndefined();
});

test("a delta step that changes nothing keeps the last report, and one with a clock holds the tick", async () => {
  const clockless = { ...ring, components: ring.components.filter((c) => c.id !== "k") };
  await send({ type: "load", circuit: clockless });
  expect((await one({ type: "setInputs", values: { e: 1 } })).diagnostics.map((d) => d.code)).toContain("unstable");
  await send({ type: "deltas", on: true });
  expect((await one({ type: "delta" })).diagnostics.map((d) => d.code)).toContain("unstable");
  // A clock on a flip-flop: the tick is held after delta 1, with the flip-flop next.
  const flop = circuit(
    [
      { id: "k", kind: "clock" },
      { id: "d", kind: "switch" },
      { id: "f", kind: "dff" },
    ],
    [wire("w1", "k.out", "f.clk"), wire("w2", "d.out", "f.d")],
  );
  await send({ type: "load", circuit: flop });
  const state = await one({ type: "delta" });
  expect(state).toMatchObject({ time: 1, held: { delta: 2, parts: ["f"] } });
});

test("watching wires finishes a held settle and passes its report on", async () => {
  await send({ type: "load", circuit: ring });
  await send({ type: "deltas", on: true });
  await send({ type: "setInputs", values: { e: 1 } });
  const state = await one({ type: "watch", wires: ["w3"] });
  expect(state.held).toBeUndefined();
  expect(state.diagnostics.map((d) => d.code)).toContain("unstable");
  await send({ type: "watch", wires: [] });
  await send({ type: "deltas", on: false });
});

test("Run finishes a held settle and turns delta stepping off, and does not start if it ended unstable", async () => {
  await send({ type: "load", circuit: ring });
  await send({ type: "deltas", on: true });
  await send({ type: "setInputs", values: { e: 0 } });
  // A held settle that ends unstable: no run.
  await send({ type: "setInputs", values: { e: 1 } });
  let state = await one({ type: "run", cyclesPerSecond: 1 });
  expect(state).toMatchObject({ running: false, stopped: { reason: "unstable" } });
  expect(state.deltas).toBeUndefined();
  expect(state.diagnostics.map((d) => d.code)).toContain("unstable");
  // One that settles: the run starts. A delta step with nothing held holds the next tick.
  await send({ type: "setInputs", values: { e: 0 } });
  await send({ type: "deltas", on: true });
  state = await one({ type: "delta" });
  expect(state.time).toBe(1);
  expect(state.held).toBeUndefined();
  await send({ type: "setInputs", values: { e: 1 } });
  state = await one({ type: "run", cyclesPerSecond: 1 });
  expect(state).toMatchObject({ running: false, stopped: { reason: "unstable" } });
  await send({ type: "deltas", on: true });
  await send({ type: "setInputs", values: { e: 0 } });
  state = await one({ type: "run", cyclesPerSecond: 1 });
  expect(state.running).toBe(true);
  expect(state.deltas).toBeUndefined();
  // Turning delta stepping on pauses the run.
  expect((await one({ type: "deltas", on: true })).running).toBe(false);
  await send({ type: "deltas", on: false });
});

test("a push button in a chip is set by its path, and a press let go within a tick of a run is reported by it (ADR 0052)", async () => {
  const pad = {
    id: "pad",
    components: [{ id: "b", kind: "button" as const }, { id: "o", kind: "led" as const }],
    connections: [wire("w", "b.out", "o.in")],
    junctions: [],
    inputs: [],
    outputs: [{ name: "o", component: "o" }],
  };
  const sheet = circuit([{ id: "c", kind: "clock" }, { id: "u", kind: "custom", definition: "pad" }, { id: "l", kind: "led" }], [wire("x", "u.o", "l.in")]);
  await send({ type: "load", circuit: { ...sheet, definitions: [pad] } });
  await send({ type: "run", cyclesPerSecond: 1 });
  const from = replies.length;
  // The clock is low and nothing else is on: the one net at 1 is the button's.
  expect([...(await one({ type: "setInputs", values: { "u/b": 1 } })).nets].filter((v) => v === 1)).toHaveLength(1);
  await send({ type: "setInputs", values: { "u/b": 0 } });
  expect(replies.slice(from).filter((r) => r.type === "short")).toEqual([{ type: "short", component: "u/b" }]);
});
