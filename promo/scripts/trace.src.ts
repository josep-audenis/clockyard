// Plays Catch on Clockyard's own engine and writes down what happened: every number the film shows comes from here.
// Bundled by trace.mjs (the app's modules import each other without extensions). Usage: pnpm trace
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Engine, assemble, disassemble, initSync } from "../../apps/web/src/generated/sim-wasm/sim_wasm.js";
import { BEATS, HITS, cycleAt } from "../src/timeline";
import { project, type Circuit, type Definition } from "../../apps/web/src/editor/document";

const root = process.argv[2]!;
initSync({ module: readFileSync(`${root}/apps/web/src/generated/sim-wasm/sim_wasm_bg.wasm`) });
const file = JSON.parse(readFileSync(`${root}/examples/catch.clockyard.json`, "utf8")) as { circuit: Circuit; definitions: Definition[] };

const engine = new Engine();
const load = (e: Engine, circuit: Circuit, definitions: Definition[]) => {
  const loaded = JSON.parse(e.load(JSON.stringify(project(circuit, definitions)), false));
  assert.deepEqual(loaded.diagnostics.filter((d: { severity: string }) => d.severity === "error"), []);
  // A chip's inputs have no net of their own in the reply: they carry what the wire into them carries.
  for (const w of circuit.wires) {
    for (const end of [w.from, w.to]) if ("port" in end) (loaded.portNets[end.component] ??= {})[end.port] ??= loaded.wireNets[w.id];
  }
  return loaded as { wireNets: Record<string, number>; portNets: Record<string, Record<string, number>>; wireWidths: Record<string, number> };
};
const cpu = load(engine, file.circuit, file.definitions);
const port = (part: string, name: string) => engine.nets()[cpu.portNets[part]![name]!]!;
const ram = (n: number) => engine.memory("ram", 0, 256)![n]!;
/** The screen's 256 bytes: row * 8 + lane. */
const lanes = () => {
  const words = engine.memory("screen", 0, 256)!;
  const lane = (row: number) => [...Array(8).keys()].find((l) => words[row * 8 + l]) ?? -1;
  let row = 0;
  while (row < 31 && lane(row) < 0) row++;
  return { block: row < 31 ? lane(row) : -1, row: row < 31 ? row : 31, paddle: [...Array(8).keys()].find((l) => words[248 + l] === 0xff) ?? -1 };
};

const CATCHES = 9;
/** Segments a (bit 0) to g (bit 6) of each decimal digit. */
const DIGITS = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
type Step = { cycle: number; block: number; row: number; paddle: number; score: number; key: number };
const steps: Step[] = [];
const catches: { cycle: number; score: number; lane: number }[] = [];
let key = 0;
const keys: { cycle: number; key: number }[] = [];
let score = 0;
let cycle = 0;
/** The nets of the whole sheet around the first point: the execute cycle of `ADI 1`, then the write to HEX. */
const moments: Record<string, { cycle: number; nets: number[]; screen: number[] }> = {};
const snap = (name: string) => (moments[name] = { cycle, nets: [...engine.nets()], screen: [...engine.memory("screen", 0, 256)!] });
snap("reset");

while (!moments[`score${CATCHES}`] && cycle < 400_000) {
  engine.step_cycle();
  cycle++;
  const pc = port("rom", "addr");
  // Score is RAM[4]; `ADI 1` at 0x4A is the addition that makes the first point.
  if (score === 0 && !moments.add && pc >= 0x4a && pc <= 0x4b && port("alu", "sum") === 1 && port("alu", "b") === 1 && port("alu", "a") === 0) snap("add");
  const now = ram(4);
  if (now !== score) {
    score = now;
    catches.push({ cycle, score, lane: lanes().paddle });
  }
  // HEX shows a new score a few cycles after RAM holds it: the whole CPU as it is then.
  if (score > 0 && !moments[`score${score}`] && port("hexlow", "seg") === DIGITS[score]) snap(`score${score}`);
  const at = lanes();
  const prev = steps.at(-1);
  if (!prev || prev.block !== at.block || prev.row !== at.row || prev.paddle !== at.paddle || prev.score !== score || prev.key !== key) {
    // Between erasing and drawing, a thing is off the screen for a few cycles: not a step of the game.
    if (at.block >= 0 && at.paddle >= 0) steps.push({ cycle, ...at, score, key });
  }
  // The player waits, then holds the arrow that leads to the block, just in time: the paddle moves a lane a step.
  if (at.block >= 0 && at.paddle >= 0) {
    const lanesAway = Math.abs(at.block - at.paddle);
    const late = 30 - at.row <= lanesAway + 2;
    const want = lanesAway === 0 || !late ? 0 : at.block < at.paddle ? 0x82 : 0x83;
    if (want !== key) {
      engine.set_input("key", (key = want));
      keys.push({ cycle, key });
    }
  }
}
assert.equal(score, CATCHES);
assert.ok(moments.add && moments.score1, "the first point was not seen in the ALU and on HEX");

/** A component's own sheet with its input pins set, as the editor opens it: what each wire carries. */
const inside = (id: string, inputs: Record<string, number>) => {
  const e = new Engine();
  const { circuit } = file.definitions.find((d) => d.id === id)!;
  const loaded = load(e, circuit, file.definitions);
  e.set_inputs(JSON.stringify(inputs));
  const nets = e.nets();
  return {
    wires: Object.fromEntries(Object.entries(loaded.wireNets).map(([w, n]) => [w, nets[n]!])),
    ports: Object.fromEntries(Object.entries(loaded.portNets).map(([c, ps]) => [c, Object.fromEntries(Object.entries(ps).map(([p, n]) => [p, nets[n]!]))])),
    widths: loaded.wireWidths,
  };
};
const at = (name: string) => {
  const { nets, cycle, screen } = moments[name]!;
  return {
    cycle,
    screen,
    wires: Object.fromEntries(Object.entries(cpu.wireNets).map(([w, n]) => [w, nets[n]!])),
    ports: Object.fromEntries(Object.entries(cpu.portNets).map(([c, ps]) => [c, Object.fromEntries(Object.entries(ps).map(([p, n]) => [p, nets[n]!]))])),
    widths: cpu.wireWidths,
  };
};
/** When HEX shows each score: what the film calls the hit. */
const shown = HITS.map(({ score }) => moments[`score${score}`]!.cycle);
// The same game again, with the same keys at the same cycles, stopping where the film looks at the CPU.
const again = (cycles: number[]) => {
  const e = new Engine();
  load(e, file.circuit, file.definitions);
  const out: { cycle: number; nets: number[]; screen: number[] }[] = [];
  const presses = [...keys];
  let c = 0;
  for (const until of cycles) {
    for (; c < until; ) {
      e.step_cycle();
      c++;
      while (presses[0]?.cycle === c) e.set_input("key", presses.shift()!.key);
    }
    out.push({ cycle: c, nets: [...e.nets()], screen: [...e.memory("screen", 0, 256)!] });
  }
  return out;
};
const half = (from: number, to: number) => Array.from({ length: (to - from) * 2 }, (_, i) => from + i / 2);
/** One state every half beat: single clock cycles while the box is open and on the end card, real speed in the drop. */
const open = again(half(12, 18).map((_, i) => shown[0]! + i));
const play = again(half(55, 72).map((b) => cycleAt(b, shown)));
const end = again(half(72, BEATS).map((_, i) => play.at(-1)!.cycle + 1 + i));
for (const { at: b, score: n } of HITS) {
  const { nets } = play[(b - 55) * 2]!;
  assert.equal(nets[cpu.portNets.hexlow!.seg!], DIGITS[n], `HEX at beat ${b}`);
}
const program = file.circuit.components.find((c) => c.id === "rom")!.props;
const assembled = JSON.parse(assemble(program.source!, "")) as { words: number[] };
const add = at("add").ports.alu!;
const adder = inside("adder8", { a: add.a!, b: add.b!, cin: add.cin! });
const fa0 = adder.ports.fa0!;
const full = inside("full-adder", { a: fa0.a!, b: fa0.b!, cin: fa0.cin! });
const out = {
  cpu: Object.fromEntries(Object.keys(moments).map((name) => [name, at(name)])),
  adder,
  full,
  fullOff: inside("full-adder", { a: 0, b: 0, cin: 0 }),
  steps,
  shown,
  nets: { wires: cpu.wireNets, ports: cpu.portNets, widths: cpu.wireWidths },
  run: { open, play, end },
  listing: assembled.words.map((w) => disassemble(w, "")),
  words: assembled.words.length,
  parts: { onSheet: file.circuit.components.length, wires: file.circuit.wires.length },
};
writeFileSync(`${root}/promo/data/catch.json`, JSON.stringify(out));
console.log("ALU at the first point", add, "full adder 0", fa0, "x1", full.ports.x1, "x2", full.ports.x2);
console.log("words", out.words, "parts", out.parts, "cycles add/shown", out.cpu.add!.cycle, out.cpu.score1!.cycle);
console.log("catches", catches.map((c, i) => `${c.score}@${c.cycle} lane ${c.lane} +${((c.cycle - (catches[i - 1]?.cycle ?? 0)) / 10000).toFixed(2)}s`).join("\n"));
console.log("steps", steps.length, "shown", shown, "listing", out.listing.slice(72, 78));
