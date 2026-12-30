import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { project } from "../editor/document";
import { Engine, initSync } from "../generated/sim-wasm/sim_wasm.js";
import { cut, cutDiagnostics, cutSorted } from "../simulation/paths";
import type { CircuitDescription, Diagnostic, Held, Result } from "../simulation/protocol";
import { parseDocument } from "../storage/file";

/**
 * On the simulated sheet, the engine's full paths cut by the editor are what the engine reported when it cut them itself
 * (ADR 0052). `reports.record.json` was taken from that engine: the small circuits in full, the files as digests. A file
 * changed on purpose needs its digest again: `vitest run reports -u`, after a look at which lines changed.
 */

beforeAll(() => {
  initSync({ module: readFileSync(new URL("../generated/sim-wasm/sim_wasm_bg.wasm", import.meta.url)) });
});

const wire = (id: string, from: string, to: string) => {
  const end = (at: string) => {
    const [component = "", port = ""] = at.split(".");
    return { component, port };
  };
  return { id, from: end(from), to: end(to) };
};
const pin = (name: string) => ({ name, component: name });

/** A buffer, one level down and two, and a gate and a label left loose inside. */
const source = {
  id: "src",
  components: [{ id: "a", kind: "switch" }, { id: "e", kind: "switch" }, { id: "t", kind: "tri" }, { id: "y", kind: "led" }],
  junctions: [{ id: "lone", name: "x" }],
  connections: [wire("1", "a.out", "t.in"), wire("2", "e.out", "t.en"), wire("3", "t.out", "y.in")],
  inputs: [pin("a"), pin("e")],
  outputs: [pin("y")],
};
const wrap = {
  id: "wrap",
  components: [{ id: "a", kind: "switch" }, { id: "e", kind: "switch" }, { id: "u", kind: "custom", definition: "src" }, { id: "y", kind: "led" }, { id: "un", kind: "not" }],
  connections: [wire("1", "a.out", "u.a"), wire("2", "e.out", "u.e"), wire("3", "u.y", "y.in")],
  inputs: source.inputs,
  outputs: source.outputs,
};
/** Two of them on one bus, in conflict. "cpu-2" sorts after "cpu" but "cpu-2/…" before "cpu/…". */
const conflict = {
  components: [{ id: "s", kind: "switch" }, { id: "n", kind: "not" }, { id: "on", kind: "switch" }, { id: "cpu-2", kind: "custom", definition: "wrap" }, { id: "cpu", kind: "custom", definition: "wrap" }, { id: "l", kind: "led" }],
  connections: [
    wire("1", "s.out", "n.in"),
    wire("2", "s.out", "cpu-2.a"),
    wire("3", "n.out", "cpu.a"),
    wire("4", "on.out", "cpu-2.e"),
    wire("5", "on.out", "cpu.e"),
    wire("6", "cpu-2.y", "l.in"),
    wire("7", "cpu.y", "l.in"),
  ],
  definitions: [source, wrap],
};
/** Two loops that do not settle, each inside an instance. */
const loop = {
  components: [{ id: "s", kind: "switch" }, { id: "o-2", kind: "custom", definition: "osc" }, { id: "o", kind: "custom", definition: "osc" }, { id: "l", kind: "led" }],
  connections: [wire("1", "s.out", "o-2.en"), wire("2", "s.out", "o.en"), wire("3", "o.y", "l.in")],
  definitions: [
    {
      id: "osc",
      components: [{ id: "en", kind: "switch" }, { id: "g", kind: "nand" }, { id: "h", kind: "and" }, { id: "y", kind: "led" }],
      connections: [wire("1", "en.out", "g.a"), wire("2", "g.out", "h.a"), wire("3", "g.out", "h.b"), wire("4", "h.out", "g.b"), wire("5", "h.out", "y.in")],
      inputs: [pin("en")],
      outputs: [pin("y")],
    },
  ],
};

type Loaded = Extract<Result, { type: "loaded" }> & { runtime: Diagnostic[] };

/** Everything the engine reports by name, cut: the load, each delta of the first switches' settles, and 20 cycles. */
function record(circuit: CircuitDescription) {
  const engine = new Engine();
  const loaded = JSON.parse(engine.load(JSON.stringify(circuit), false)) as Loaded;
  const reported = (text: string) => cutDiagnostics("", JSON.parse(text) as Diagnostic[]);
  const held = () => {
    const text = engine.held();
    if (!text) return null;
    const next = JSON.parse(text) as Held;
    return { ...next, parts: cutSorted("", next.parts) };
  };
  const log: unknown[] = [];
  if (loaded.netCount > 0) {
    const inputs = circuit.components.filter((c) => c.kind === "switch" || c.kind === "keyboard");
    for (const { id } of inputs.slice(0, 6)) {
      log.push(reported(engine.hold_inputs(JSON.stringify({ [id]: 1 }))), held());
      for (let i = 0; i < 4; i++) log.push(reported(engine.step_delta()), held());
      log.push(reported(engine.finish()), held());
    }
    for (let i = 0; i < 40; i++) log.push(reported(engine.step_delta()), held());
    log.push(reported(engine.finish()));
    for (let i = 0; i < 20; i++) log.push(reported(engine.step_cycle()));
    log.push(reported(engine.tick(50)), reported(engine.reset()), Array.from(engine.nets()));
  }
  return {
    netCount: loaded.netCount,
    wireNets: loaded.wireNets,
    wireWidths: loaded.wireWidths,
    drivers: loaded.netDrivers.map((path) => path && cut("", path)),
    buses: Object.fromEntries(Object.entries(loaded.busDrivers).map(([net, paths]) => [net, cutSorted("", paths)])),
    ports: Object.fromEntries(circuit.components.map((c) => [c.id, loaded.portNets[c.id] ?? null])),
    diagnostics: cutDiagnostics("", loaded.diagnostics),
    runtime: cutDiagnostics("", loaded.runtime),
    log,
  };
}

const ROOT = new URL("../../../../", import.meta.url);

test("cut to the simulated sheet, the reports are what the engine gave when it cut them itself", async () => {
  const files: Record<string, string> = {};
  for (const dir of ["examples", "challenges/benches", "challenges/solutions"]) {
    for (const file of readdirSync(new URL(dir, ROOT)).filter((f) => f.endsWith(".json"))) {
      const parsed = parseDocument(readFileSync(new URL(`${dir}/${file}`, ROOT), "utf8"));
      if (!parsed.ok) throw new Error(`${file}: ${parsed.error}`);
      // A challenge with no bench leaves its main sheet empty: nothing to report.
      if (parsed.document.circuit.components.length === 0) continue;
      const text = JSON.stringify(record(project(parsed.document.circuit, parsed.document.definitions)));
      files[`${dir}/${file}`] = createHash("sha256").update(text).digest("hex");
    }
  }
  const text = JSON.stringify({ conflict: record(conflict as CircuitDescription), loop: record(loop as CircuitDescription), files }, null, 1);
  await expect(`${text}\n`).toMatchFileSnapshot("./reports.record.json");
}, 60_000);
