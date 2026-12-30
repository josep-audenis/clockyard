// Writes the challenges of ADR 0025 into challenges/: for each, the challenge
// (NN-name.json), a reference solution (solutions/NN-name.clockyard.json) and
// the starter the editor opens (starters/NN-name.clockyard.json). And the benches
// of ADR 0034 (benches/), with the reference parts on them, from scripts/computer.mjs.
//
//   node scripts/challenges.mjs           writes the files
//   node scripts/challenges.mjs --check   fails if a file is not what it would write
//
// Steps are written out as data. crates/sim-core/tests/challenges.rs holds them
// against the solutions, run in the engine, and checks every starter fails.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computers, program } from "./computer.mjs";
import { mux8, register as pieceRegister } from "./cpu-pieces.mjs";
import { COLLATZ, COLLATZ_CYCLES, COLLATZ_WORDS, collatz, collatzRuns, cpuRuns, DIAGONAL, displayRuns, DRAW_CYCLES, drawRuns, FIBONACCI, FIBONACCI_WORDS, programRuns, SUM, TABLE_CYCLES, tableRuns } from "./cpu-runs.mjs";
import { assemble as assemble2 } from "./reference-cpu-2.mjs";

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

const part = (id, kind, x, y, props = {}, extra = {}) => ({ id, kind, ...extra, position: { x, y }, rotation: 0, props });
const chip = (id, definition, x, y) => part(id, "custom", x, y, {}, { definition });

/** Wires from "part.port" to "part.port"; ids w0, w1, … per circuit. */
function wires(pairs) {
  const end = (spec) => {
    const [component, port] = spec.split(".");
    return { component, port };
  };
  return pairs.map(([from, to], i) => ({ id: `w${i}`, from: end(from), to: end(to) }));
}

const GATES = ["not", "and", "nand", "or", "nor", "xor", "xnor"];
const ones = (n) => Array(n).fill(1);

/** Pin parts, labelled with their IDs: inputs down the left, outputs down the right. */
function pins(inputs, outputs, right) {
  const pin = (kind, x) => ([name, width], i) => part(name, kind, x, i * 4, { label: name, ...(width > 1 ? { width } : {}) });
  return [...inputs.map(pin("switch", 0)), ...outputs.map(pin("led", right))];
}

/** Every combination of 1-bit inputs, first input most significant. */
function table(names, outputs) {
  return Array.from({ length: 2 ** names.length }, (_, row) => {
    const set = Object.fromEntries(names.map((n, i) => [n, (row >> (names.length - 1 - i)) & 1]));
    return { set, expect: outputs(set) };
  });
}

/** A fixed pseudo-random sequence (an LCG), so the steps never change between runs. */
function* random(seed) {
  let x = seed;
  for (;;) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    yield x >>> 16;
  }
}

const fullAdder = {
  id: "full-adder",
  name: "Full adder",
  circuit: {
    components: [
      ...pins([["A", 1], ["B", 1], ["Cin", 1]], [["S", 1], ["Cout", 1]], 30),
      part("x1", "xor", 8, 0),
      part("x2", "xor", 18, 0),
      part("n1", "and", 8, 8),
      part("n2", "and", 18, 6),
      part("o", "or", 24, 8),
    ],
    junctions: [],
    wires: wires([
      ["A.out", "x1.a"],
      ["B.out", "x1.b"],
      ["x1.out", "x2.a"],
      ["Cin.out", "x2.b"],
      ["x2.out", "S.in"],
      ["A.out", "n1.a"],
      ["B.out", "n1.b"],
      ["x1.out", "n2.a"],
      ["Cin.out", "n2.b"],
      ["n1.out", "o.a"],
      ["n2.out", "o.b"],
      ["o.out", "Cout.in"],
    ]),
  },
};

function adder8() {
  const fa = Array.from({ length: 8 }, (_, i) => chip(`fa${i}`, "full-adder", 20, i * 8));
  const bits = Array.from({ length: 8 }, (_, i) => [
    [`sa.f${i}`, `fa${i}.A`],
    [`sb.f${i}`, `fa${i}.B`],
    [`fa${i}.S`, `ms.f${i}`],
    [i === 0 ? "Cin.out" : `fa${i - 1}.Cout`, `fa${i}.Cin`],
  ]).flat();
  return {
    id: "adder8",
    name: "8-bit adder",
    circuit: {
      components: [
        ...pins([["A", 8], ["B", 8], ["Cin", 1]], [["S", 8], ["Cout", 1]], 44),
        part("sa", "split", 8, 0, { fields: ones(8) }),
        part("sb", "split", 8, 8, { fields: ones(8) }),
        ...fa,
        part("ms", "merge", 32, 0, { fields: ones(8) }),
      ],
      junctions: [],
      wires: wires([["A.out", "sa.in"], ["B.out", "sb.in"], ...bits, ["ms.out", "S.in"], ["fa7.Cout", "Cout.in"]]),
    },
  };
}

function adderSteps() {
  const edges = [
    [0, 0, 0],
    [1, 1, 0],
    [255, 1, 0],
    [255, 0, 1],
    [255, 255, 1],
    [128, 128, 0],
    [0x55, 0xaa, 0],
    [0x55, 0xaa, 1],
    [0x0f, 0x01, 0],
    [0x7f, 0x01, 0],
  ];
  const r = random(25);
  const more = Array.from({ length: 22 }, () => [r.next().value & 255, r.next().value & 255, r.next().value & 1]);
  return [...edges, ...more].map(([A, B, Cin]) => {
    const total = A + B + Cin;
    return { set: { A, B, Cin }, expect: { S: total & 255, Cout: total >> 8 } };
  });
}

/**
 * Steps for a clocked circuit, from a model of it. An object sets inputs with clk low; "pulse" raises clk, then
 * lowers it; `{ high }` is a pulse that also sets inputs while clk is high. Nothing changes in the step that raises
 * clk, so each edge samples inputs that have settled, and an input changed while clk is high must change nothing:
 * a clock gated by such an input fails. `next` gives the state after a rising edge; the output is expected to show
 * the state after every step. Every input starts at 0.
 */
function clocked(output, next, inputs, ops) {
  let state = 0;
  const expect = () => {
    if (!Number.isInteger(state)) throw new Error(`the model's state is ${state}`);
    return { [output]: state };
  };
  return ops.flatMap((op) => {
    if (op !== P && !op.high) {
      Object.assign(inputs, op);
      return [{ set: op, expect: expect() }];
    }
    state = next(inputs, state);
    const rise = { set: { clk: 1 }, expect: expect() };
    if (op.high) Object.assign(inputs, op.high);
    return [rise, ...(op.high ? [{ set: op.high, expect: expect() }] : []), { set: { clk: 0 }, expect: expect() }];
  });
}
const P = "pulse";
const pulses = (n) => Array(n).fill(P);
const holds = (i, q) => (i.load ? i.D : q);

/** A register's parts: d = load ? D : q from gates `width` bits wide, into a flip-flop; `load` names a signal that wide. */
function register(width, load) {
  const w = width > 1 ? { width } : {};
  return {
    parts: [part("nl", "not", 8, 10, w), part("a1", "and", 14, 0, w), part("a2", "and", 14, 8, w), part("o", "or", 20, 4, w), part("ff", "dff", 26, 4, w)],
    wires: [
      ["D.out", "a1.a"],
      [load, "a1.b"],
      [load, "nl.in"],
      ["ff.q", "a2.a"],
      ["nl.out", "a2.b"],
      ["a1.out", "o.a"],
      ["a2.out", "o.b"],
      ["o.out", "ff.d"],
      ["clk.out", "ff.clk"],
      ["ff.q", "Q.in"],
    ],
  };
}

/** A 1-bit signal fanned out to 8 bits through a merge `id`, fed by `from`. */
const widen = (id, from, x, y) => ({
  part: part(id, "merge", x, y, { fields: ones(8) }),
  wires: Array.from({ length: 8 }, (_, i) => [from, `${id}.f${i}`]),
});

function register1() {
  const { parts, wires: inside } = register(1, "load.out");
  return {
    id: "register",
    name: "One-bit register",
    circuit: { components: [...pins([["D", 1], ["load", 1], ["clk", 1]], [["Q", 1]], 34), ...parts], junctions: [], wires: wires(inside) },
  };
}

function register8() {
  const { parts, wires: inside } = register(8, "lw.out");
  const load = widen("lw", "load.out", 4, 10);
  return {
    id: "register8",
    name: "8-bit register",
    circuit: {
      components: [...pins([["D", 8], ["load", 1], ["clk", 1]], [["Q", 8]], 34), load.part, ...parts],
      junctions: [],
      wires: wires([...load.wires, ...inside]),
    },
  };
}

function counter8() {
  const bits = Array.from({ length: 8 }, (_, i) => i);
  return {
    id: "counter8",
    name: "8-bit counter",
    circuit: {
      components: [
        ...pins([["en", 1], ["clr", 1], ["clk", 1]], [["Q", 8]], 52),
        part("ff", "dff", 44, 0, { width: 8 }),
        part("sq", "split", 8, 0, { fields: ones(8) }),
        part("nc", "not", 8, 40),
        ...bits.map((i) => part(`x${i}`, "xor", 20, i * 5)),
        ...bits.slice(0, 7).map((i) => part(`h${i}`, "and", 26, i * 5 + 2)),
        ...bits.map((i) => part(`k${i}`, "and", 32, i * 5)),
        part("m", "merge", 38, 0, { fields: ones(8) }),
      ],
      junctions: [],
      // q + en, a half adder per bit with en as the first carry; then each bit cleared while clr is 1.
      wires: wires([
        ["ff.q", "sq.in"],
        ["clr.out", "nc.in"],
        ...bits.flatMap((i) => {
          const carry = i === 0 ? "en.out" : `h${i - 1}.out`;
          return [
            [`sq.f${i}`, `x${i}.a`],
            [carry, `x${i}.b`],
            ...(i < 7 ? [[`sq.f${i}`, `h${i}.a`], [carry, `h${i}.b`]] : []),
            [`x${i}.out`, `k${i}.a`],
            ["nc.out", `k${i}.b`],
            [`k${i}.out`, `m.f${i}`],
          ];
        }),
        ["m.out", "ff.d"],
        ["clk.out", "ff.clk"],
        ["ff.q", "Q.in"],
      ]),
    },
  };
}

function alu() {
  const s = widen("sw", "sub.out", 8, 12);
  return {
    id: "alu",
    name: "ALU",
    circuit: {
      components: [
        ...pins([["A", 8], ["B", 8], ["sub", 1]], [["Y", 8], ["C", 1], ["Z", 1]], 50),
        s.part,
        part("bx", "xor", 14, 4, { width: 8 }),
        chip("ad", "adder8", 22, 0),
        part("sy", "split", 30, 10, { fields: ones(8) }),
        ...[0, 1, 2, 3, 4, 5].map((i) => part(`o${i}`, "or", 36 + (i >> 2) * 6, (i % 4) * 4 + 8)),
        part("z", "nor", 46, 12),
      ],
      junctions: [],
      // B, inverted when subtracting, plus sub as the carry in: A - B is A + ~B + 1.
      wires: wires([
        ...s.wires,
        ["B.out", "bx.a"],
        ["sw.out", "bx.b"],
        ["A.out", "ad.A"],
        ["bx.out", "ad.B"],
        ["sub.out", "ad.Cin"],
        ["ad.S", "Y.in"],
        ["ad.Cout", "C.in"],
        ["ad.S", "sy.in"],
        ...[0, 1, 2, 3].flatMap((i) => [
          [`sy.f${2 * i}`, `o${i}.a`],
          [`sy.f${2 * i + 1}`, `o${i}.b`],
        ]),
        ["o0.out", "o4.a"],
        ["o1.out", "o4.b"],
        ["o2.out", "o5.a"],
        ["o3.out", "o5.b"],
        ["o4.out", "z.a"],
        ["o5.out", "z.b"],
        ["z.out", "Z.in"],
      ]),
    },
  };
}

/**
 * Challenge 19 (ADR 0050): challenge 9's ALU on 16 bits, from two 8-bit adders, the low one's carry feeding the high
 * one. With high 1, Y is A with B's low byte as its high byte, as Reference CPU 4's LDH makes it.
 */
function alu16() {
  const s = widen("sw", "sub.out", 8, 14);
  return {
    id: "alu16",
    name: "16-bit ALU",
    circuit: {
      components: [
        ...pins([["A", 16], ["B", 16], ["sub", 1], ["high", 1]], [["Y", 16], ["C", 1], ["Z", 1]], 84),
        part("sa", "split", 8, 0, { fields: [8, 8] }),
        part("sb", "split", 8, 6, { fields: [8, 8] }),
        s.part,
        part("xl", "xor", 18, 8, { width: 8 }),
        part("xh", "xor", 18, 16, { width: 8 }),
        chip("lo", "adder8", 26, 0),
        chip("hi", "adder8", 36, 12),
        chip("ml", "mux8", 46, 0),
        chip("mh", "mux8", 46, 12),
        part("y", "merge", 56, 6, { fields: [8, 8] }),
        part("zo", "or", 56, 14, { width: 8 }),
        part("zs", "split", 64, 14, { fields: ones(8) }),
        part("z", "nor", 74, 14, { inputCount: 8 }),
      ],
      junctions: [],
      wires: wires([
        ...s.wires,
        ["A.out", "sa.in"],
        ["B.out", "sb.in"],
        // Each byte of B, inverted when subtracting: A - B is A + ~B + 1.
        ["sb.f0", "xl.a"],
        ["sw.out", "xl.b"],
        ["sb.f1", "xh.a"],
        ["sw.out", "xh.b"],
        ["sa.f0", "lo.A"],
        ["xl.out", "lo.B"],
        ["sub.out", "lo.Cin"],
        ["sa.f1", "hi.A"],
        ["xh.out", "hi.B"],
        ["lo.Cout", "hi.Cin"],
        ["hi.Cout", "C.in"],
        // The sum, or A's low byte under B's.
        ["lo.S", "ml.a"],
        ["sa.f0", "ml.b"],
        ["high.out", "ml.s"],
        ["hi.S", "mh.a"],
        ["sb.f0", "mh.b"],
        ["high.out", "mh.s"],
        ["ml.out", "y.f0"],
        ["mh.out", "y.f1"],
        ["y.out", "Y.in"],
        ["ml.out", "zo.a"],
        ["mh.out", "zo.b"],
        ["zo.out", "zs.in"],
        ...[..."abcdefgh"].map((port, i) => [`zs.f${i}`, `z.${port}`]),
        ["z.out", "Z.in"],
      ]),
    },
  };
}

/**
 * Challenge 13 (ADR 0041): one line for each word 0xF0 to 0xFF. Line k is an 8-input AND of the high nibble's
 * four bits and the low nibble's bits, each as it is in k or through a NOT.
 */
function decoder() {
  const lines = Array.from({ length: 16 }, (_, k) => k);
  const low = (k, j) => ((k >> j) & 1 ? `s.f${j}` : `n${j}.out`);
  return {
    id: "decoder",
    name: "Decoder",
    circuit: {
      components: [
        ...pins([["hi", 8]], [["y", 16]], 56),
        part("s", "split", 6, 0, { fields: ones(8) }),
        ...[0, 1, 2, 3].map((j) => part(`n${j}`, "not", 14, j * 4)),
        ...lines.map((k) => part(`g${k}`, "and", 22 + (k >> 3) * 10, (k % 8) * 18, { inputCount: 8 })),
        part("m", "merge", 46, 0, { fields: ones(16) }),
      ],
      junctions: [],
      wires: wires([
        ["hi.out", "s.in"],
        ...[0, 1, 2, 3].map((j) => [`s.f${j}`, `n${j}.in`]),
        ...lines.flatMap((k) => [
          ...[4, 5, 6, 7].map((j, i) => [`s.f${j}`, `g${k}.${"abcd"[i]}`]),
          ...[0, 1, 2, 3].map((j, i) => [low(k, j), `g${k}.${"efgh"[i]}`]),
          [`g${k}.out`, `m.f${k}`],
        ]),
        ["m.out", "y.in"],
      ]),
    },
  };
}

/**
 * Challenge 14 (ADR 0041): SHL with right 0, SHR with right 1. Bit k of Y is bit k - 1 of A going left, or bit
 * k + 1 going right; C is the bit that drops out, bit 7 or bit 0.
 */
function shifter() {
  // Each output bit, and C, as [the bit of A going left, the bit going right]; null where none comes in.
  const sources = [...Array.from({ length: 8 }, (_, k) => [k > 0 ? k - 1 : null, k < 7 ? k + 1 : null]), [7, 0]];
  const target = (k) => (k < 8 ? `m.f${k}` : "C.in");
  const parts = [];
  const pairs = [["A.out", "sa.in"], ["right.out", "nr.in"], ["m.out", "Y.in"]];
  sources.forEach(([l, r], k) => {
    const y = k * 6;
    if (l !== null) parts.push(part(`l${k}`, "and", 16, y));
    if (r !== null) parts.push(part(`r${k}`, "and", 22, y));
    if (l !== null) pairs.push([`sa.f${l}`, `l${k}.a`], ["nr.out", `l${k}.b`]);
    if (r !== null) pairs.push([`sa.f${r}`, `r${k}.a`], ["right.out", `r${k}.b`]);
    if (l !== null && r !== null) {
      parts.push(part(`o${k}`, "or", 28, y));
      pairs.push([`l${k}.out`, `o${k}.a`], [`r${k}.out`, `o${k}.b`], [`o${k}.out`, target(k)]);
    } else pairs.push([`${l !== null ? "l" : "r"}${k}.out`, target(k)]);
  });
  return {
    id: "shifter",
    name: "Shifter",
    circuit: {
      components: [
        ...pins([["A", 8], ["right", 1]], [["Y", 8], ["C", 1]], 44),
        part("sa", "split", 6, 0, { fields: ones(8) }),
        part("nr", "not", 8, 12),
        ...parts,
        part("m", "merge", 36, 0, { fields: ones(8) }),
      ],
      junctions: [],
      wires: wires(pairs),
    },
  };
}

/** The 4-bit register challenge 15 provides: Reference CPU 2's own, d, en and clk to q. */
const reg4 = pieceRegister("reg4", "4-bit register", 4);

/**
 * Challenge 15 (ADR 0041): 16 bytes in a RAM, and a 4-bit pointer. Two chains of full adders give sp + 1 and
 * sp - 1 (sp + 15) at all times; the pointer takes one on a push or a pop, and the RAM is addressed at sp for a
 * push and at sp - 1 otherwise, so top is the last byte pushed.
 */
function stack() {
  const bits = [0, 1, 2, 3];
  // A 4-bit choice from gates: `${id}` is `on` where `select` is 1, else `off`.
  const choose = (id, select, on, off, x, y) => ({
    parts: [
      part(`${id}w`, "merge", x, y, { fields: ones(4) }),
      part(`${id}n`, "not", x + 4, y + 8, { width: 4 }),
      part(`${id}1`, "and", x + 10, y, { width: 4 }),
      part(`${id}2`, "and", x + 10, y + 6, { width: 4 }),
      part(id, "or", x + 16, y + 3, { width: 4 }),
    ],
    pairs: [
      ...bits.map((i) => [select, `${id}w.f${i}`]),
      [`${id}w.out`, `${id}n.in`],
      [on, `${id}1.a`],
      [`${id}w.out`, `${id}1.b`],
      [off, `${id}2.a`],
      [`${id}n.out`, `${id}2.b`],
      [`${id}1.out`, `${id}.a`],
      [`${id}2.out`, `${id}.b`],
    ],
  });
  const next = choose("nx", "pop.out", "md.out", "mi.out", 50, 0);
  const address = choose("ad", "push.out", "spr.q", "md.out", 50, 20);
  const chain = (id, b, cin, x) =>
    bits.flatMap((i) => [
      [`ss.f${i}`, `${id}${i}.A`],
      [b, `${id}${i}.B`],
      [i === 0 ? cin : `${id}${i - 1}.Cout`, `${id}${i}.Cin`],
      [`${id}${i}.S`, `m${id}.f${i}`],
    ]);
  return {
    id: "stack",
    name: "Stack",
    circuit: {
      components: [
        ...pins([["clk", 1], ["push", 1], ["pop", 1], ["din", 8]], [["top", 8], ["sp", 4]], 96),
        // 0 and 1 from gates: pop and not pop is 0, whatever pop is.
        part("np", "not", 8, 20),
        part("zero", "and", 14, 18),
        part("one", "not", 20, 24),
        part("en", "or", 8, 28),
        chip("spr", "reg4", 26, 26),
        part("ss", "split", 34, 0, { fields: ones(4) }),
        ...bits.map((i) => chip(`i${i}`, "full-adder", 40, i * 8)),
        ...bits.map((i) => chip(`d${i}`, "full-adder", 40, 34 + i * 8)),
        part("mi", "merge", 46, 8, { fields: ones(4) }),
        part("md", "merge", 46, 40, { fields: ones(4) }),
        ...next.parts,
        ...address.parts,
        part("ram", "ram", 80, 20, { width: 8, addressWidth: 4 }),
      ],
      junctions: [],
      wires: wires([
        ["pop.out", "np.in"],
        ["pop.out", "zero.a"],
        ["np.out", "zero.b"],
        ["zero.out", "one.in"],
        ["push.out", "en.a"],
        ["pop.out", "en.b"],
        ["nx.out", "spr.d"],
        ["en.out", "spr.en"],
        ["clk.out", "spr.clk"],
        ["spr.q", "ss.in"],
        ["spr.q", "sp.in"],
        // sp + 1 is sp + 0 with a carry in; sp - 1 is sp + 15.
        ...chain("i", "zero.out", "one.out"),
        ...chain("d", "one.out", "zero.out"),
        ...next.pairs,
        ...address.pairs,
        ["ad.out", "ram.addr"],
        ["din.out", "ram.din"],
        ["push.out", "ram.we"],
        ["clk.out", "ram.clk"],
        ["ram.out", "top.in"],
      ]),
    },
  };
}

/**
 * Challenge 15's steps, from a model of the stack. As `clocked`, but with two outputs: sp always, and top while
 * push is 0 (a push addresses the RAM at sp, so top shows that byte instead).
 */
function stackSteps(ops) {
  const inputs = { push: 0, pop: 0, din: 0 };
  const bytes = Array(16).fill(0);
  let sp = 0;
  const expect = () => ({ sp, ...(inputs.push ? {} : { top: bytes[(sp + 15) % 16] }) });
  return ops.flatMap((op) => {
    if (op !== P && !op.high) {
      Object.assign(inputs, op);
      return [{ set: op, expect: expect() }];
    }
    if (inputs.push && inputs.pop) throw new Error("push and pop are never 1 together");
    if (inputs.push) bytes[sp] = inputs.din;
    if (inputs.push) sp = (sp + 1) % 16;
    if (inputs.pop) sp = (sp + 15) % 16;
    const rise = { set: { clk: 1 }, expect: expect() };
    if (op.high) Object.assign(inputs, op.high);
    return [rise, ...(op.high ? [{ set: op.high, expect: expect() }] : []), { set: { clk: 0 }, expect: expect() }];
  });
}

/** The 8-bit register challenge 17 provides: Reference CPU 3's own, d, en and clk to q. */
const reg8 = pieceRegister("reg8", "8-bit register", 8);

/**
 * Challenge 17 (ADR 0046): four registers, one written at a time, read onto one bus. Reference CPU 3's way: a 2-to-4
 * decoder of wsel, each line ANDed with we, loads one register; one of rsel enables one buffer onto q.
 */
function regfile() {
  const k4 = [0, 1, 2, 3];
  // Line k of a decoder of `split`'s two bits: bit i itself where k has it, else its NOT.
  const term = (k, i, split, not) => ((k >> i) & 1 ? `${split}.f${i}` : `${not}${i}.out`);
  return {
    id: "regfile",
    name: "Register file",
    circuit: {
      components: [
        ...pins([["clk", 1], ["we", 1], ["wsel", 2], ["rsel", 2], ["d", 8]], [["q", 8]], 64),
        part("ws", "split", 8, 4, { fields: [1, 1] }),
        part("rs", "split", 8, 12, { fields: [1, 1] }),
        ...[0, 1].flatMap((i) => [part(`nw${i}`, "not", 14, 2 + 4 * i), part(`nr${i}`, "not", 14, 26 + 4 * i)]),
        ...k4.map((k) => part(`ld${k}`, "and", 20, k * 8, { inputCount: 3 })),
        ...k4.map((k) => chip(`r${k}`, "reg8", 32, k * 8)),
        ...k4.map((k) => part(`rd${k}`, "and", 40, 34 + k * 6)),
        ...k4.map((k) => part(`t${k}`, "tri", 52, k * 8, { width: 8 })),
      ],
      junctions: [],
      wires: wires([
        ["wsel.out", "ws.in"],
        ["rsel.out", "rs.in"],
        ...[0, 1].flatMap((i) => [
          [`ws.f${i}`, `nw${i}.in`],
          [`rs.f${i}`, `nr${i}.in`],
        ]),
        ...k4.flatMap((k) => [
          // Write: we and line k of wsel load register k at the edge.
          ["we.out", `ld${k}.a`],
          [term(k, 0, "ws", "nw"), `ld${k}.b`],
          [term(k, 1, "ws", "nw"), `ld${k}.c`],
          ["d.out", `r${k}.d`],
          [`ld${k}.out`, `r${k}.en`],
          ["clk.out", `r${k}.clk`],
          // Read: line k of rsel puts register k on the bus.
          [term(k, 0, "rs", "nr"), `rd${k}.a`],
          [term(k, 1, "rs", "nr"), `rd${k}.b`],
          [`r${k}.q`, `t${k}.in`],
          [`rd${k}.out`, `t${k}.en`],
          [`t${k}.out`, "q.in"],
        ]),
      ]),
    },
  };
}

/**
 * Challenge 17's steps, from a model of the register file, as `stackSteps`. q is expected only while the four hold
 * different values, so a read that enables two buffers meets bits that differ and reads X there (ADR 0046 item 2).
 */
function regfileSteps(ops) {
  const inputs = { we: 0, wsel: 0, rsel: 0, d: 0 };
  const regs = [0, 0, 0, 0];
  const distinct = () => new Set(regs).size === 4;
  let read = false;
  const expect = () => {
    read ||= distinct();
    if (!read) return {};
    if (!distinct()) throw new Error(`the registers must differ while q is read: ${regs}`);
    return { q: regs[inputs.rsel] };
  };
  return ops.flatMap((op) => {
    if (op !== P && !op.high) {
      Object.assign(inputs, op);
      return [{ set: op, expect: expect() }];
    }
    if (inputs.we) regs[inputs.wsel] = inputs.d;
    const rise = { set: { clk: 1 }, expect: expect() };
    if (op.high) Object.assign(inputs, op.high);
    return [rise, ...(op.high ? [{ set: op.high, expect: expect() }] : []), { set: { clk: 0 }, expect: expect() }];
  });
}

function aluSteps() {
  const edges = [
    [0, 0, 0],
    [5, 5, 1],
    [3, 5, 1],
    [255, 1, 0],
    [0, 1, 1],
    [128, 128, 0],
    [200, 100, 1],
    [100, 200, 1],
    [0x55, 0xaa, 0],
    [255, 255, 1],
  ];
  // Every single bit of Y alone, so a Z that misses one fails; A - 0, whose carry is 1 (nothing borrowed).
  const bits = Array.from({ length: 8 }, (_, i) => [1 << i, 0, 0]);
  const minusZero = [
    [0, 0, 1],
    [7, 0, 1],
  ];
  const r = random(9);
  const more = Array.from({ length: 22 }, () => [r.next().value & 255, r.next().value & 255, r.next().value & 1]);
  return [...edges, ...bits, ...minusZero, ...more].map(([A, B, sub]) => {
    const total = A + (sub ? ~B & 255 : B) + sub;
    return { set: { A, B, sub }, expect: { Y: total & 255, C: total >> 8, Z: (total & 255) === 0 ? 1 : 0 } };
  });
}

/** Challenge 19's steps: [A, B, sub, high]. C is not expected with high 1, nor are sub and high ever 1 together. */
function alu16Steps() {
  const edges = [
    // Carries and borrows across bit 8 and out of bit 15, and neither.
    [0x00ff, 0x0001, 0, 0],
    [0x0100, 0x0001, 1, 0],
    [0x1234, 0x4321, 0, 0],
    [0x4321, 0x1234, 1, 0],
    [0x8000, 0x8001, 0, 0],
    [0xffff, 0xffff, 0, 0],
    [0x0001, 0x0002, 1, 0],
    [0x0200, 0x0300, 1, 0],
    [0x00ff, 0x0001, 1, 0],
    [0x01c8, 0x00c8, 1, 0],
    // Y 0: by a sum that wraps, by subtracting, and by high where A + B is not 0.
    [0x0000, 0x0000, 0, 0],
    [0xffff, 0x0001, 0, 0],
    [0xabcd, 0xabcd, 1, 0],
    [0x5500, 0x1200, 0, 1],
    // LDH: over a low byte, with B's high byte ignored and A's replaced; and 0 over a low byte that is not 0.
    [0x00c8, 0x0001, 0, 1],
    [0xffc8, 0xee01, 0, 1],
    [0x12c8, 0x3400, 0, 1],
    [0x0000, 0x00ff, 0, 1],
    // The sum is 0 and Y is not.
    [0xff01, 0x00ff, 0, 1],
  ];
  // Every single bit of Y alone, so a Z that misses one fails; A - 0, which borrows nothing.
  const bits = Array.from({ length: 16 }, (_, i) => [1 << i, 0, 0, 0]);
  const minusZero = [
    [0, 0, 1, 0],
    [0x0700, 0, 1, 0],
  ];
  const r = random(19);
  const more = Array.from({ length: 24 }, (_, i) => [r.next().value, r.next().value, i % 3 === 1 ? 1 : 0, i % 3 === 2 ? 1 : 0]);
  return [...edges, ...bits, ...minusZero, ...more].map(([A, B, sub, high]) => {
    const total = A + (sub ? ~B & 0xffff : B) + sub;
    const Y = high ? ((B & 255) << 8) | (A & 255) : total & 0xffff;
    return { set: { A, B, sub, high }, expect: { Y, ...(!high && { C: total >> 16 }), Z: Y === 0 ? 1 : 0 } };
  });
}

const challenges = [
  {
    file: "01-inverter",
    title: "Inverter",
    text: "Build a NOT gate from NAND gates: Y is 1 when A is 0, and 0 when A is 1.",
    parts: ["nand"],
    definition: {
      id: "inverter",
      name: "Inverter",
      circuit: {
        components: [...pins([["A", 1]], [["Y", 1]], 20), part("g", "nand", 8, 0)],
        junctions: [],
        wires: wires([["A.out", "g.a"], ["A.out", "g.b"], ["g.out", "Y.in"]]),
      },
    },
    steps: table(["A"], ({ A }) => ({ Y: 1 - A })),
  },
  {
    file: "02-xor",
    title: "XOR from NAND gates",
    text: "Build XOR from NAND gates alone: Y is 1 when exactly one of A and B is 1.",
    parts: ["nand"],
    definition: {
      id: "xor",
      name: "XOR",
      circuit: {
        components: [
          ...pins([["A", 1], ["B", 1]], [["Y", 1]], 36),
          part("n1", "nand", 8, 2),
          part("n2", "nand", 18, 0),
          part("n3", "nand", 18, 6),
          part("n4", "nand", 28, 2),
        ],
        junctions: [],
        wires: wires([
          ["A.out", "n1.a"],
          ["B.out", "n1.b"],
          ["A.out", "n2.a"],
          ["n1.out", "n2.b"],
          ["n1.out", "n3.a"],
          ["B.out", "n3.b"],
          ["n2.out", "n4.a"],
          ["n3.out", "n4.b"],
          ["n4.out", "Y.in"],
        ]),
      },
    },
    steps: table(["A", "B"], ({ A, B }) => ({ Y: A ^ B })),
  },
  {
    file: "03-half-adder",
    title: "Half adder",
    text: "Add two bits: S is the sum bit of A + B, and C the carry.",
    parts: GATES,
    definition: {
      id: "half-adder",
      name: "Half adder",
      circuit: {
        components: [...pins([["A", 1], ["B", 1]], [["S", 1], ["C", 1]], 20), part("x", "xor", 8, 0), part("n", "and", 8, 4)],
        junctions: [],
        wires: wires([["A.out", "x.a"], ["B.out", "x.b"], ["x.out", "S.in"], ["A.out", "n.a"], ["B.out", "n.b"], ["n.out", "C.in"]]),
      },
    },
    steps: table(["A", "B"], ({ A, B }) => ({ S: A ^ B, C: A & B })),
  },
  {
    file: "04-full-adder",
    title: "Full adder",
    text: "Add three bits: S is the sum bit of A + B + Cin, and Cout the carry out.",
    parts: GATES,
    definition: fullAdder,
    steps: table(["A", "B", "Cin"], ({ A, B, Cin }) => ({ S: (A + B + Cin) & 1, Cout: (A + B + Cin) >> 1 })),
  },
  {
    file: "05-adder8",
    title: "8-bit adder",
    text: "Add two 8-bit numbers and a carry in: S is A + B + Cin modulo 256, and Cout is 1 when the sum is 256 or more. A full adder is provided.",
    parts: [...GATES, "split", "merge"],
    definition: adder8(),
    given: [fullAdder],
    steps: adderSteps(),
  },
  {
    file: "06-register",
    title: "One-bit register",
    text: "Store one bit: Q starts at 0. At each rising edge of clk, Q takes D when load is 1, and keeps its value when load is 0.",
    parts: [...GATES, "dff"],
    definition: register1(),
    steps: clocked("Q", holds, { D: 0, load: 0 }, [
      { D: 1 },
      P,
      { load: 1 },
      P,
      { D: 0 },
      { load: 0 },
      P,
      { load: 1 },
      P,
      { D: 1 },
      P,
      { load: 0 },
      { D: 0 },
      P,
      // load rising while clk is high is no edge.
      { high: { load: 1 } },
      P,
    ]),
  },
  {
    file: "07-register8",
    title: "8-bit register",
    text: "Store eight bits: Q starts at 0. At each rising edge of clk, Q takes D when load is 1, and keeps its value when load is 0.",
    parts: [...GATES, "dff", "split", "merge"],
    definition: register8(),
    // 0x12 and 0x0f read differently with their bits in another order, so every bit must go to its own place.
    steps: clocked("Q", holds, { D: 0, load: 0 }, [
      { D: 0x12 },
      P,
      { load: 1 },
      P,
      { D: 0x0f, load: 0 },
      P,
      { load: 1 },
      P,
      { D: 0xff },
      P,
      { D: 0 },
      { load: 0 },
      P,
      { load: 1 },
      P,
      { D: 0x5a, load: 0 },
      { high: { load: 1 } },
      P,
    ]),
  },
  {
    file: "08-counter8",
    title: "8-bit counter",
    text: "Count clock edges: Q starts at 0. At each rising edge of clk, Q goes back to 0 when clr is 1; otherwise it adds 1 when en is 1, wrapping from 255 to 0, and keeps its value when en is 0.",
    parts: [...GATES, "dff", "split", "merge"],
    definition: counter8(),
    steps: clocked("Q", (i, q) => (i.clr ? 0 : (q + i.en) & 255), { en: 0, clr: 0 }, [
      P,
      { en: 1 },
      ...pulses(3),
      { en: 0 },
      P,
      { clr: 1 },
      P,
      { clr: 0, en: 1 },
      ...pulses(2),
      { clr: 1 },
      P,
      { clr: 0, en: 0 },
      // en rising while clk is high is no edge.
      { high: { en: 1 } },
      // To 255, held there, then round to 0, so every carry is used.
      ...pulses(255),
      { en: 0 },
      P,
      { en: 1 },
      P,
      // To 254, then cleared with en 0, so clearing reaches every bit that is set.
      ...pulses(254),
      { en: 0, clr: 1 },
      P,
    ]),
  },
  {
    file: "09-alu",
    title: "ALU",
    text: "Add or subtract: Y is A + B, or A - B when sub is 1, modulo 256. C is the carry out; when subtracting it is 1 when nothing is borrowed (A is at least B). Z is 1 when Y is 0. An 8-bit adder is provided.",
    parts: [...GATES, "split", "merge"],
    definition: alu(),
    given: [adder8(), fullAdder],
    steps: aluSteps(),
  },
  {
    file: "13-decoder",
    title: "Instruction decoder",
    text: "Decode an instruction's high byte, bits 15 to 8 of a Reference CPU 2 word: bit k of y is 1 when hi is 0xF0 + k, and every bit of y is 0 for any other byte. Opcode 0xF with k in bits 11 to 8 is one of the CPU's ten instructions under that opcode, AND to RET (k from 0 to 9), or a reserved word (10 to 15). Reference CPU 2 decodes with a control ROM; here gates do it, and a ROM is not allowed.",
    parts: [...GATES, "split", "merge"],
    definition: decoder(),
    // Every byte, so each line is checked against all the others.
    steps: Array.from({ length: 256 }, (_, hi) => ({ set: { hi }, expect: { y: hi >= 0xf0 ? 1 << (hi - 0xf0) : 0 } })),
  },
  {
    file: "17-register-file",
    title: "Register file",
    text: "Build a register file like Reference CPU 3's, with one bus: four 8-bit registers, R0 to R3, each starting at 0. At a rising edge of clk with we 1, register wsel takes d, and the other three keep their values; with we 0 nothing changes. q is always register rsel. Reference CPU 3 decodes wsel into four lines, each ANDed with we to load one register, and decodes rsel into four more, each enabling one tri-state buffer from its register onto the bus; it has two such buses, for two registers at once, and this has one. An 8-bit register with a load input is provided, and tri-state buffers are allowed. q is checked only while the four registers hold different values, so a read that enables two buffers reads X. The check reads q, not how it is chosen: gates that choose it pass too.",
    parts: [...GATES, "dff", "split", "merge", "tri"],
    definition: regfile(),
    given: [reg8],
    steps: regfileSteps([
      // One value to each register; q is checked once all four differ.
      { we: 1, wsel: 0, d: 0x3c },
      P,
      { wsel: 1, d: 0xa5 },
      P,
      { wsel: 2, d: 0x5a },
      P,
      { wsel: 3, d: 0xc3 },
      P,
      { we: 0 },
      // Each read back, both ways round.
      ...[0, 1, 2, 3, 2, 1, 0, 3].map((rsel) => ({ rsel })),
      // we 0: an edge changes nothing.
      { wsel: 1, d: 0xff, rsel: 1 },
      ...pulses(2),
      // A register written while it is read: the old value before the edge, the new one after.
      { rsel: 2, wsel: 2, we: 1, d: 0x96 },
      P,
      { we: 0 },
      // d and wsel changed while clk is high during a write: only what they were at the edge lands.
      { rsel: 3, wsel: 3, we: 1, d: 0x0f },
      { high: { d: 0xf0, wsel: 0 } },
      { we: 0 },
      { rsel: 0 },
      { rsel: 3 },
      // A write to R0 read through R1, then R0.
      { wsel: 0, d: 0x81, we: 1, rsel: 1 },
      P,
      { rsel: 0, we: 0 },
      // A write to R1, so every wsel has been written while q is checked: a register that also loads on another line
      // shows it in the reads below.
      { wsel: 1, d: 0x24, we: 1 },
      P,
      { we: 0 },
      // we rising while clk is high is no edge.
      { wsel: 1, d: 0x42 },
      { high: { we: 1 } },
      { we: 0, rsel: 1 },
      // An edge with we 0 at every wsel, then every register read: none changed, and a register that loads without
      // its line, or on every edge, shows it.
      ...[0, 1, 2, 3].flatMap((wsel) => [{ wsel, d: 0x18 + wsel }, P]),
      ...[0, 1, 2, 3].map((rsel) => ({ rsel })),
    ]),
  },
  {
    file: "19-alu16",
    title: "16-bit ALU",
    text: "Build a 16-bit ALU from 8-bit parts. With high 0, Y is A + B, or A - B when sub is 1, modulo 65,536; C is the carry out of bit 15, and when subtracting it is 1 when nothing is borrowed (A is at least B). With high 1, Y is A with its high byte replaced by B's low byte: from A = 0x00C8 and B = 0x0001, Y is 0x01C8. B's high byte is ignored, and C is not checked. sub and high are never 1 together. Z is 1 when all 16 bits of Y are 0, whatever high is. An 8-bit adder and an 8-bit multiplexer are provided. Reference CPU 4 makes its 16-bit adder from two 8-bit ones; high is its LDH instruction, which loads the high byte of a register, though it makes that value beside its ALU and not in it.",
    parts: [...GATES, "split", "merge"],
    definition: alu16(),
    given: [adder8(), fullAdder, mux8],
    steps: alu16Steps(),
  },
  {
    file: "15-stack",
    title: "Stack",
    text: "Build Reference CPU 2's return stack: 16 bytes and a 4-bit pointer, sp, which starts at 0 with every byte 0. At a rising edge of clk with push 1, din is written at sp and sp goes up by 1; with pop 1, sp goes down by 1. sp wraps from 15 to 0 and from 0 to 15, so a seventeenth push writes over the first byte. While push is 0, top is the byte at sp - 1: the last byte pushed, as RET reads it. While push is 1, top is not checked, since a RAM has one address and a push needs it at sp. push and pop are never 1 together. A 4-bit register and a full adder are provided.",
    parts: [...GATES, "dff", "split", "merge", "ram"],
    definition: stack(),
    given: [reg4, fullAdder],
    steps: stackSteps([
      { din: 0x11 },
      P,
      // Pushes, each a new byte, past sixteen: the seventeenth writes over the first, at 0.
      { push: 1 },
      ...Array.from({ length: 17 }, (_, i) => [{ din: 0x20 + i * 13 }, P]).flat(),
      { push: 0 },
      // Neither line: nothing moves.
      ...pulses(2),
      // A push whose din changes while clk is high: a write then would land at the new sp, read back when the pops reach it.
      { push: 1, din: 0x5a },
      { high: { din: 0xa5 } },
      { push: 0 },
      // Pops past empty, round to 0, then a push and a pop on the same byte.
      { pop: 1 },
      ...pulses(18),
      { pop: 0, din: 0x77 },
      { push: 1 },
      P,
      { push: 0 },
      { pop: 1 },
      P,
      { pop: 0 },
      // pop rising while clk is high is no edge.
      { high: { pop: 1 } },
      { pop: 0 },
    ]),
  },
  {
    file: "14-shifter",
    title: "Shifter",
    text: "Shift a byte one bit, as Reference CPU 2's SHL and SHR do. With right 0, Y is A shifted left: each bit moves up one place, bit 0 becomes 0, and C is the old bit 7. With right 1, Y is A shifted right: each bit moves down one place, bit 7 becomes 0, and C is the old bit 0. No multiplexer is provided: choose between the two with gates.",
    parts: [...GATES, "split", "merge"],
    definition: shifter(),
    steps: [0, 1].flatMap((right) =>
      Array.from({ length: 256 }, (_, A) => ({
        set: { A, right },
        expect: right ? { Y: A >> 1, C: A & 1 } : { Y: (A << 1) & 255, C: A >> 7 },
      })),
    ),
  },
];

// Format 10 names the challenge, so an imported solution or starter opens with its panel.
const document = (name, challenge, definitions) => ({
  format: "clockyard",
  version: 10,
  metadata: { name, createdAt: "2026-11-15T12:00:00.000Z", modifiedAt: "2026-11-15T12:00:00.000Z", challenge },
  circuit: { components: [], junctions: [], wires: [] },
  definitions,
});

const files = [];

// The benches of ADR 0034, one per slot, and the reference parts on them: each a whole computer.
// The bench holds its slot empty; the solution is the same sheet with the reference part in it.
const computer = (name, sheet, definitions, challenge) => ({
  format: "clockyard",
  version: 11,
  metadata: { name, createdAt: "2026-11-21T12:00:00.000Z", modifiedAt: "2026-11-21T12:00:00.000Z", ...(challenge && { challenge }) },
  circuit: sheet,
  definitions,
});
for (const [slot, c] of Object.entries(computers)) {
  files.push([`challenges/benches/${slot}.clockyard.json`, computer(`Bench: ${slot}`, c.sheet, [c.empty, ...c.owned])]);
}

// Challenges checked on a bench (ADR 0034): the part to build sits in the bench's slot, and the starter
// is the bench itself, so the main sheet is a computer to run the part in.
const INSTRUCTIONS = [
  "0 NOP: nothing",
  "1 LDI n: A = n",
  "2 LDA n: A = RAM[n]",
  "3 STA n: RAM[n] = A",
  "4 ADD n: A = A + RAM[n]",
  "5 SUB n: A = A - RAM[n]",
  "6 ADI n: A = A + n",
  "7 SBI n: A = A - n",
  "8 JMP n: PC = n",
  "9 JZ n: PC = n if Z",
  "A JC n: PC = n if C",
  "B OUT: out = A",
  "C HLT: halt",
].join("\n");
// What Reference CPU 2 adds (docs/reference-cpu-2.md), for challenge 16.
const INSTRUCTIONS_2 = [
  "D JNZ n: PC = n if not Z",
  "F0 AND n: A = A and RAM[n]",
  "F1 OR n: A = A or RAM[n]",
  "F2 XOR n: A = A xor RAM[n]",
  "F3 ANI n: A = A and n",
  "F4 ORI n: A = A or n",
  "F5 XRI n: A = A xor n",
  "F6 SHL: A shifted left one bit, C = the old bit 7",
  "F7 SHR: A shifted right one bit, C = the old bit 0",
  "F8 CALL n: push PC, PC = n",
  "F9 RET: pop PC",
].join("\n");
// Reference CPU 3's (docs/reference-cpu-3.md), for challenge 18: r and s name registers R0 to R3.
const INSTRUCTIONS_3 = [
  "0 NOP: nothing",
  "1 LDI r, n: r = n",
  "2 LD r, n: r = RAM[n]",
  "3 ST r, n: RAM[n] = r",
  "4 LDR r, [s]: r = RAM[s]",
  "5 STR r, [s]: RAM[s] = r",
  "6 register operations, op in bits 3-0:",
  "  0 MOV r, s: r = s",
  "  1 ADD r, s: r = r + s",
  "  2 SUB r, s: r = r - s",
  "  3, 4, 5 AND r, s / OR r, s / XOR r, s: r = r and, or, xor s",
  "  6 CMP r, s: the flags of r - s, r kept",
  "  7, 8 SHL r / SHR r: r shifted left or right one bit, C = the bit shifted out",
  "7 ADI r, n: r = r + n",
  "8 SBI r, n: r = r - n",
  "9 CPI r, n: the flags of r - n, r kept",
  "A ANI r, n: r = r and n",
  "B JMP n / JZ n / JNZ n / JC n / JNC n: PC = n, always or if Z, not Z, C, not C",
  "C CALL n: push PC, PC = n",
  "D RET: pop PC",
  "E OUT r: out = r",
  "F HLT: halt",
].join("\n");
// Reference CPU 4's (docs/reference-cpu-4.md), for challenge 20: the third's, but for RET's word and LDH in its place.
const INSTRUCTIONS_4 = INSTRUCTIONS_3.split("\n")
  .map((line) => {
    if (line.startsWith("0 ")) return "0 NOP: nothing / RET, with 1 in bits 3-0: pop PC";
    if (line.startsWith("1 ")) return "1 LDI r, n: r = n, the high byte 0";
    if (line.startsWith("A ")) return "A ANI r, n: r = r and n, the high byte 0";
    if (line.startsWith("D ")) return "D LDH r, n: the high byte of r = n, the low byte kept";
    return line;
  })
  .join("\n");
const benchChallenges = [
  {
    file: "10-cpu",
    slot: "cpu",
    title: "CPU",
    // Parts split by blank lines, which the panel shows as paragraphs; the opcodes one to a line (ADR 0040).
    text: [
      "Build a CPU that runs programs. Each instruction is a 16-bit word: its top four bits are the opcode and its low eight the operand n. " +
        "It takes two clock cycles. In the first, the word on instr is kept and PC goes up by one; in the second, the instruction is carried out.",
      `The opcodes:\n${INSTRUCTIONS}\nD to F do nothing.`,
      "A and PC are 8 bits and wrap; everything starts at 0. " +
        "Whenever A is loaded (LDI, LDA and the four additions and subtractions), Z becomes 1 if the new A is 0, else 0. " +
        "An addition makes C 1 on a carry, else 0; a subtraction makes C 1 when nothing is borrowed, else 0. Every other instruction leaves Z and C as they are, and LDI and LDA leave C.",
      "pc is the address of the next word. For RAM[n], put n on addr: the byte there arrives on din. To store, hold A on dout and we at 1 through the second cycle. " +
        "we is 0 at any other time. fetch is 1 during a first cycle. Once halted, halt is 1, fetch is 0 and nothing changes.",
      "Registers, a multiplexer and an 8-bit adder are provided, and a ROM can decode the opcode. The main sheet is a computer to run your CPU in: double-click CPU there to look inside it while it runs.",
    ].join("\n\n"),
    parts: [...GATES, "dff", "split", "merge", "rom"],
    runs: cpuRuns,
  },
  {
    file: "11-program",
    slot: "program",
    title: "Program",
    // The reference: the sum, by a loop that counts the key down.
    reference: program(SUM.words, SUM.source),
    text: [
      "Write a program for the CPU. It reads a number from 1 to 22 at address 0xFF, adds up 1 + 2 + ... up to it, shows the sum with OUT, and halts within 900 clock cycles: 5 gives 15.",
      "Select Program and choose Edit component, select its ROM, write the program in assembly, and press Assemble.",
      `The instructions:\n${INSTRUCTIONS}`,
      "n is a number, such as 16 or 0xFF. RAM[n] is a byte of memory you can use, for n from 0 to 0xEF; every byte starts at 0, and so does A. " +
        "Z is set when A becomes 0, and C by an addition that carries or a subtraction that borrows nothing.",
      "The main sheet is the computer: set Key, then step the Clock switch or wire a clock in to watch your program run. Double-click Program there and select its ROM to see the line it is at.",
    ].join("\n\n"),
    parts: ["rom"],
    runs: programRuns,
  },
  {
    file: "12-display",
    slot: "display",
    title: "Display",
    text: [
      "Connect the screen to the CPU. The CPU puts an address on addr and a byte on dout, with we at 1 through the clock cycle of a store.",
      "sptr is the screen pointer, 8 bits: a store to address 0xFE sets it to dout at the rising clk, and nothing else changes it.",
      "swe is 1 while a store to address 0xFD is under way, and 0 at any other time: the screen then takes dout at the byte sptr points to.",
      "A register is provided. The main sheet is the computer, with the screen on it: write a program that draws in Program's ROM to try yours.",
    ].join("\n\n"),
    parts: [...GATES, "dff", "split", "merge"],
    runs: displayRuns,
  },
  {
    file: "16-drawing",
    slot: "cpu2",
    title: "Drawing",
    // The reference: a loop that calls plot once a pixel.
    reference: program(assemble2(DIAGONAL), DIAGONAL),
    text: [
      "Write a program for Reference CPU 2 that draws. It reads a number n from 1 to 16 at address 0xFF, lights the pixels at column 3i, row 2i for i from 0 to n - 1, and halts " +
        `within ${DRAW_CYCLES.toLocaleString("en")} clock cycles. Every other pixel stays dark: 2 lights column 0, row 0 and column 3, row 2.`,
      "Write a routine that lights one pixel from a column and a row, and CALL it once for each. The check reads only the screen and whether the CPU halted, so it cannot see a CALL: a program without one that draws the same pixels passes too.",
      "Select Program and choose Edit component, select its ROM, write the program in assembly, and press Assemble.",
      `The first CPU's instructions:\n${INSTRUCTIONS}`,
      `And what Reference CPU 2 adds:\n${INSTRUCTIONS_2}`,
      "n is a number, such as 16 or 0xFF. RAM[n] is a byte of memory you can use, for n from 0 to 0xEF; every byte starts at 0, and so does A. " +
        "Z is set when A becomes 0, by a load, an addition, a subtraction, a logic instruction or a shift. C is set by an addition that carries, a subtraction that borrows nothing, or a shift. " +
        "Z and C start at 0. CALL and RET keep A, Z and C; the return addresses go on a stack of their own, 16 deep.",
      "The screen is 64 pixels wide and 32 high, in 256 bytes, eight to a row: the pixel at column x, row y is in byte y × 8 + x / 8, rounded down, at bit 7 - x mod 8, so the most significant bit is the leftmost pixel. " +
        "A store to 0xFE sets SPTR, the byte to draw. 0xFD is the byte SPTR points to: an instruction that reads RAM[n] reads it, and a store writes it.",
      "The main sheet is the computer: set Key, then step the Clock switch or wire a clock in to watch your program draw. Double-click Program there and select its ROM to see the line it is at.",
    ].join("\n\n"),
    parts: ["rom"],
    runs: drawRuns,
  },
  {
    file: "18-table",
    slot: "cpu3",
    title: "Table",
    // The reference: the last two terms in R0 and R1, written in turn through the pointer in R2.
    reference: program(FIBONACCI_WORDS, FIBONACCI, "cpu3"),
    text: [
      "Write a program for Reference CPU 3 that fills a table. It reads a number n from 1 to 32 at address 0xFF and writes the first n terms of the Fibonacci sequence, modulo 256, " +
        `at RAM 0 to n - 1, then halts within ${TABLE_CYCLES.toLocaleString("en")} clock cycles. RAM[0] and RAM[1] are 1, and each term after is the sum of the two before it: ` +
        "1, 1, 2, 3, 5, 8, 13, ... 233, then 121, as 377 wraps past 255. The check reads RAM 0 to 47: the terms, then zeros.",
      "Keep the address of the next term in a register and write through it with STR. The check reads only RAM and whether the CPU halted, so it cannot see the pointer: " +
        "a program that writes each term with ST to a fixed address and stops at n passes too.",
      "Select Program and choose Edit component, select its ROM, write the program in assembly, and press Assemble. The ROM is set to Reference CPU 3's instruction set, so Assemble reads that language.",
      `The instructions, by opcode:\n${INSTRUCTIONS_3}`,
      "r and s are registers, R0 to R3, and n is a number, such as 16 or 0xFF: LDR R0, [R1] loads the byte R1 points at. RAM[n] is a byte of memory you can use, for n from 0 to 0xEF; " +
        "every byte and register starts at 0, and so do Z and C. Additions and subtractions wrap. Every instruction that writes a register sets Z when the value is 0, else clears it. " +
        "ADD, ADI, SUB, SBI, CMP, CPI, SHL and SHR write C: 1 when an addition carries, or when a subtraction or comparison borrows nothing (r at least the other); the bit shifted out for a shift. " +
        "Every other instruction keeps C. CALL and RET keep the registers and flags; the return addresses go on a stack of their own, 16 deep.",
      "The main sheet is the computer: set Key, then step the Clock switch or wire a clock in to watch your program fill RAM. Double-click Program there and select its ROM to see the line it is at.",
    ].join("\n\n"),
    parts: ["rom"],
    runs: tableRuns,
  },
  {
    file: "20-collatz",
    slot: "cpu4",
    title: "Collatz",
    // The reference: each term written through the pointer in R1, then halved or tripled.
    reference: program(COLLATZ_WORDS, COLLATZ, "cpu4"),
    text: [
      "Write a program for Reference CPU 4 that writes a sequence. It starts from a number n, at least 1, read at address 0xFF. If a term is even, the next is half of it; if it is odd, the next is three times it plus 1. " +
        `Write n and every term after it, up to and including the first 1, at RAM 0x0100, 0x0101 and so on, then halt. From 7 that is ${collatz(7).join(", ")}.`,
      `Terms outgrow a byte: from 255 they reach ${Math.max(...collatz(255)).toLocaleString("en")}. And the table is past 0x00FF, the last address LD and ST can name, so write it with STR through a register that holds a 16-bit address.`,
      `The check starts from ${collatzRuns.length} numbers, each with at most ${Math.max(...collatzRuns.map((run) => collatz(run.steps[0].set.key).length))} terms, and gives each ${COLLATZ_CYCLES.toLocaleString("en")} clock cycles to halt. ` +
        "Some others take far longer: 27 has 112 terms. The check reads the 64 words from 0x0100: the terms, then zeros. It reads no other RAM, so keep what you like below 0x00F0.",
      "Select Program and choose Edit component, select its ROM, write the program in assembly, and press Assemble. The ROM is set to Reference CPU 4's instruction set, so Assemble reads that language.",
      `The instructions, by opcode:\n${INSTRUCTIONS_4}`,
      "r and s are registers, R0 to R3, of 16 bits, and n is a number up to 255, such as 16 or 0xFF. A larger one takes two instructions, LDI and then LDH, since LDI clears the high byte: LDI R0, 0xC8 then LDH R0, 0x01 makes 0x01C8. " +
        "LDR R0, [R1] loads the word R1 points at. LD R0, 0xFF reads the number to start from. RAM's words are 16 bits: 0 to 0xEF, for LD, ST, LDR and STR, and 0x0100 to 0xFFFF, for LDR and STR only. " +
        "Every word and register starts at 0, and so do Z and C. Additions and subtractions wrap past 65,535. Every instruction that writes a register sets Z when all 16 bits of it are 0, else clears it. " +
        "ADD, ADI, SUB, SBI, CMP, CPI, SHL and SHR write C: 1 when an addition carries, or when a subtraction or comparison borrows nothing (r at least the other); the bit shifted out for a shift. " +
        "Every other instruction keeps C. CALL and RET keep the registers and flags; the return addresses go on a stack of their own, 16 deep.",
      "The main sheet is the computer: set Key, then step the Clock switch or wire a clock in to watch your program fill RAM. Double-click Program there and select its ROM to see the line it is at. Select Data and enter 0x0100 under From address to see the table.",
    ].join("\n\n"),
    parts: ["rom"],
    runs: collatzRuns,
  },
];
for (const c of benchChallenges) {
  const { empty, given, owned, sheet } = computers[c.slot];
  const reference = c.reference ?? computers[c.slot].reference;
  const pins = (kind) => reference.circuit.components.filter((p) => p.kind === kind).map((p) => ({ name: p.id, width: p.props.width ?? 1 }));
  files.push(
    [
      `challenges/${c.file}.json`,
      { title: c.title, text: c.text, definition: reference.id, bench: c.slot, inputs: pins("switch"), outputs: pins("led"), parts: c.parts, steps: [], runs: c.runs },
    ],
    [`challenges/solutions/${c.file}.clockyard.json`, computer(`${c.title}: solution`, sheet, [reference, ...given, ...owned], c.file)],
    [`challenges/starters/${c.file}.clockyard.json`, computer(c.title, sheet, [empty, ...given, ...owned], c.file)],
  );
}

for (const c of challenges) {
  const { id, circuit } = c.definition;
  const kinds = (kind) => circuit.components.filter((p) => p.kind === kind);
  const spec = (p) => ({ name: p.id, width: p.props.width ?? 1 });
  const challenge = {
    title: c.title,
    text: c.text,
    definition: id,
    inputs: kinds("switch").map(spec),
    outputs: kinds("led").map(spec),
    parts: c.parts,
    steps: c.steps,
  };
  const given = c.given ?? [];
  // The starter keeps only the pins, so there is nothing between them; provided parts stay.
  const starter = { ...c.definition, circuit: { components: [...kinds("switch"), ...kinds("led")], junctions: [], wires: [] } };
  files.push(
    [`challenges/${c.file}.json`, challenge],
    [`challenges/solutions/${c.file}.clockyard.json`, document(`${c.title}: solution`, c.file, [c.definition, ...given])],
    [`challenges/starters/${c.file}.clockyard.json`, document(c.title, c.file, [starter, ...given])],
  );
}

/** JSON as written: indented, except a challenge's steps, one to a line, so long step lists stay readable. */
function format(value) {
  if (!value.steps) return `${JSON.stringify(value, null, 2)}\n`;
  const lines = (items) => (items.length > 0 ? `[\n${items.map((s) => `    ${JSON.stringify(s)}`).join(",\n")}\n  ]` : "[]");
  return `${JSON.stringify({ ...value, steps: [], ...(value.runs && { runs: [] }) }, null, 2)
    .replace('"steps": []', () => `"steps": ${lines(value.steps)}`)
    .replace('"runs": []', () => `"runs": ${lines(value.runs ?? [])}`)}\n`;
}

let stale = false;
for (const [path, value] of files) {
  const text = format(value);
  if (process.argv.includes("--check")) {
    let current = null;
    try {
      // Line endings may follow the checkout's settings; the content may not differ.
      current = readFileSync(root(path), "utf8").replaceAll("\r\n", "\n");
    } catch {}
    if (current !== text) {
      console.error(`${path} is out of date: run node scripts/challenges.mjs`);
      stale = true;
    }
  } else {
    mkdirSync(root(path.slice(0, path.lastIndexOf("/"))), { recursive: true });
    writeFileSync(root(path), text);
  }
}
if (stale) process.exit(1);
if (!process.argv.includes("--check")) console.log(`${challenges.length + benchChallenges.length} challenges written to challenges/`);
