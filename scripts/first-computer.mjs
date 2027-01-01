// Writes examples/first-computer.clockyard.json, the first computer of ADR 0054 and docs/first-computer.md:
// a block diagram of five chips around a program ROM, one instruction a clock cycle.
//
//   node scripts/first-computer.mjs           writes the file
//   node scripts/first-computer.mjs --check   fails if the file is not what it would write
//
// crates/sim-core/tests/first.rs holds the circuit to a model of the specification, and crates/asm checks the
// table and the program below against that page.

import { readFileSync } from "node:fs";
import { chip, HEX_DIGITS, mux, ones, part, register, root, wires } from "./cpu-pieces.mjs";
import { emit } from "./reference-cpu.mjs";

const pin = (id, kind, x, y, width = 1) => part(id, kind, x, y, { label: id, ...(width > 1 && { width }) });
const input = (id, x, y, width) => pin(id, "switch", x, y, width);
const output = (id, x, y, width) => pin(id, "led", x, y, width);
const definition = (id, name, components, pairs) => ({ id, name, circuit: { components, junctions: [], wires: wires(pairs) } });
const BITS = [0, 1, 2, 3];

// The 4-bit adder example's full adder, copied so a change there is picked up. Its sum has no carry out: nothing here uses one.
const [fullAdder] = JSON.parse(readFileSync(root("examples/4-bit-adder.clockyard.json"), "utf8")).definitions;
const adder4 = definition(
  "adder4",
  "4-bit adder",
  [
    input("A", 0, 0, 4),
    input("B", 0, 10, 4),
    input("Cin", 0, 20),
    part("sa", "split", 8, 0, { fields: ones(4) }),
    part("sb", "split", 8, 10, { fields: ones(4) }),
    ...BITS.map((i) => chip(`fa${i}`, fullAdder.id, 20, i * 8)),
    part("ms", "merge", 32, 4, { fields: ones(4) }),
    output("S", 40, 4, 4),
  ],
  [
    ["A.out", "sa.in"],
    ["B.out", "sb.in"],
    ...BITS.flatMap((i) => [
      [`sa.f${i}`, `fa${i}.a`],
      [`sb.f${i}`, `fa${i}.b`],
      [i === 0 ? "Cin.out" : `fa${i - 1}.cout`, `fa${i}.cin`],
      [`fa${i}.s`, `ms.f${i}`],
    ]),
    ["ms.out", "S.in"],
  ],
);

const counter = definition(
  "counter",
  "Program counter",
  [
    input("n", 0, 0, 4),
    input("jump", 0, 6),
    input("halt", 0, 12),
    input("clk", 0, 18),
    // Constants: XOR and XNOR of a net with itself are 0 and 1.
    part("zero", "xor", 10, 24, { width: 4 }),
    part("one", "xnor", 10, 30),
    chip("next", "adder4", 18, 22, { label: "PC + 1" }),
    chip("from", "mux4", 28, 2, { label: "Next" }),
    part("go", "not", 28, 12),
    chip("r", "reg4", 38, 2, { label: "PC" }),
    output("pc", 50, 2, 4),
  ],
  [
    ["r.q", "next.A"],
    ["r.q", "zero.a"],
    ["r.q", "zero.b"],
    ["clk.out", "one.a"],
    ["clk.out", "one.b"],
    ["zero.out", "next.B"],
    ["one.out", "next.Cin"],
    ["next.S", "from.a"],
    ["n.out", "from.b"],
    ["jump.out", "from.s"],
    ["from.out", "r.d"],
    ["halt.out", "go.in"],
    ["go.out", "r.en"],
    ["clk.out", "r.clk"],
    ["r.q", "pc.in"],
  ],
);

/** The control lines, bit 0 first, and the control ROM's word for each opcode from 0 (docs/first-computer.md). */
const LINES = ["load", "keep", "sub", "show", "jmp", "jnz", "halt"];
const word = (...names) => names.reduce((w, name) => w | (1 << LINES.indexOf(name)), 0);
// Only the seven are stored, so the notes can say to add the eighth at the end.
const CONTROL = [
  word(), // NOP
  word("load"), // LDI n
  word("load", "keep"), // ADI n
  word("jmp"), // JMP n
  word("jnz"), // JNZ n
  word("show"), // OUT
  word("halt"), // HLT
];
const line = (name) => `bits.f${LINES.indexOf(name)}`;

const control = definition(
  "control",
  "Control",
  [
    input("op", 0, 0, 4),
    input("z", 0, 22),
    part("rom", "rom", 8, 0, { label: "Control ROM", width: LINES.length, addressWidth: 4, data: CONTROL }),
    part("bits", "split", 20, 0, { fields: ones(LINES.length) }),
    part("nz", "not", 20, 20),
    part("taken", "and", 28, 18),
    part("any", "or", 36, 16),
    ...["load", "keep", "sub", "show", "jump", "halt"].map((id, i) => output(id, 46, i * 4)),
  ],
  [
    ["op.out", "rom.addr"],
    ["rom.out", "bits.in"],
    ...["load", "keep", "sub", "show", "halt"].map((name) => [line(name), `${name}.in`]),
    [line("jmp"), "any.a"],
    [line("jnz"), "taken.a"],
    ["z.out", "nz.in"],
    ["nz.out", "taken.b"],
    ["taken.out", "any.b"],
    ["any.out", "jump.in"],
  ],
);

// y = (keep ? a : 0) + (sub ? ¬n + 1 : n).
const alu = definition(
  "alu",
  "ALU",
  [
    input("a", 0, 0, 4),
    input("n", 0, 6, 4),
    input("keep", 0, 12),
    input("sub", 0, 20),
    part("keeps", "merge", 8, 10, { fields: ones(4) }),
    part("subs", "merge", 8, 18, { fields: ones(4) }),
    part("left", "and", 16, 0, { width: 4 }),
    part("right", "xor", 16, 6, { width: 4 }),
    chip("sum", "adder4", 26, 2),
    output("y", 38, 2, 4),
  ],
  [
    ...BITS.flatMap((i) => [
      ["keep.out", `keeps.f${i}`],
      ["sub.out", `subs.f${i}`],
    ]),
    ["a.out", "left.a"],
    ["keeps.out", "left.b"],
    ["n.out", "right.a"],
    ["subs.out", "right.b"],
    ["left.out", "sum.A"],
    ["right.out", "sum.B"],
    ["sub.out", "sum.Cin"],
    ["sum.S", "y.in"],
  ],
);

const accumulator = definition(
  "accumulator",
  "Accumulator",
  [
    input("d", 0, 0, 4),
    input("load", 0, 6),
    input("clk", 0, 12),
    chip("r", "reg4", 10, 0, { label: "A" }),
    part("bits", "split", 22, 6, { fields: ones(4) }),
    part("none", "nor", 30, 6, { inputCount: 4 }),
    output("a", 40, 0, 4),
    output("z", 40, 7),
  ],
  [
    ["d.out", "r.d"],
    ["load.out", "r.en"],
    ["clk.out", "r.clk"],
    ["r.q", "a.in"],
    ["r.q", "bits.in"],
    ...["a", "b", "c", "d"].map((port, i) => [`bits.f${i}`, `none.${port}`]),
    ["none.out", "z.in"],
  ],
);

const shown = definition(
  "output",
  "Output",
  [
    input("d", 0, 0, 4),
    input("show", 0, 6),
    input("clk", 0, 12),
    chip("r", "reg4", 10, 0, { label: "OUT" }),
    part("digits", "rom", 22, 6, { label: "Digits", width: 8, addressWidth: 4, data: HEX_DIGITS }),
    output("q", 34, 0, 4),
    output("seg", 34, 6, 8),
  ],
  [
    ["d.out", "r.d"],
    ["show.out", "r.en"],
    ["clk.out", "r.clk"],
    ["r.q", "q.in"],
    ["r.q", "digits.addr"],
    ["digits.out", "seg.in"],
  ],
);

const set = {
  id: "first-computer",
  name: "First computer",
  width: 8,
  text: "NOP   = 0000 ----\nLDI n = 0001 nnnn\nADI n = 0010 nnnn\nJMP n = 0011 nnnn\nJNZ n = 0100 nnnn\nOUT   = 0101 ----\nHLT   = 0110 ----\n",
};
const SOURCE = "       LDI 1\nloop:  OUT\n       ADI 1\n       JNZ loop\n       HLT\n";
/** `SOURCE` as crates/asm assembles it with the set. */
const PROGRAM = [0x11, 0x50, 0x21, 0x41, 0x60];

const document = {
  format: "clockyard",
  version: 16,
  metadata: {
    name: "First computer",
    createdAt: "2027-01-01T12:00:00.000Z",
    modifiedAt: "2027-01-01T12:00:00.000Z",
    notes: [
      "The smallest computer here: 4 bits wide, 16 words of program, seven instructions (docs/first-computer.md). Each press of Step runs one. The program counts from 1 to 15 on the digit and halts at cycle 46: choose Until LED Halted lights beside the speed, then press Run. To see it again, press Reset, then Run.",
      "Above, the path of an instruction: the program counter picks a word of the program, and Control turns its opcode into control lines. Below, the path of the data: the ALU adds, the accumulator A keeps the result, and OUT shows it.",
      "Look inside. Press Reset, double-click Program counter and press Step: PC goes up by one, and back to 1 at each JNZ. Leave it, open Accumulator and Step again: A goes up by one each time round.",
      "Add an instruction, SBI n, which subtracts:\n1. Select Control, press Edit component and select its ROM. Add 0x07 at the end of its contents: load, keep and sub, for opcode 7.\n2. Go back to the main circuit and select Program. In Instruction sets…, press Edit beside First computer, add the line SBI n = 0111 nnnn, then press Save and Close.\n3. Replace the program with these lines and press Assemble:\nLDI 9\nloop: OUT\nSBI 1\nJNZ loop\nOUT\nHLT\nRun: it counts down from 9 and halts at cycle 29 with 0.",
      "Without step 1 it still assembles, but SBI does nothing and the count never ends: the table only turns text into words, and the circuit decides what they do. The machine could subtract before, too: in 4 bits, ADI 15 is SBI 1.",
    ].join("\n\n"),
  },
  circuit: {
    components: [
      part("clk", "clock", 0, 36, { label: "Clock" }),
      chip("pc", "counter", 8, 2, { label: "Program counter" }),
      part("rom", "rom", 20, 2, { label: "Program", width: 8, addressWidth: 4, isa: `set:${set.id}`, data: PROGRAM, source: SOURCE }),
      part("word", "split", 32, 2, { fields: [4, 4] }),
      chip("ctl", "control", 42, 2, { label: "Control" }),
      chip("alu", "alu", 14, 22, { label: "ALU" }),
      chip("acc", "accumulator", 26, 22, { label: "Accumulator" }),
      chip("out", "output", 40, 22, { label: "Output" }),
      part("digit", "seg7", 52, 20, { label: "Digit" }),
      part("outled", "led", 52, 29, { label: "OUT", width: 4 }),
      part("halted", "led", 52, 12, { label: "Halted" }),
    ],
    junctions: [],
    wires: wires([
      ["clk.out", "pc.clk"],
      ["clk.out", "acc.clk"],
      ["clk.out", "out.clk"],
      ["pc.pc", "rom.addr"],
      ["rom.out", "word.in"],
      ["word.f0", "alu.n"],
      ["word.f0", "pc.n"],
      ["word.f1", "ctl.op"],
      ["ctl.load", "acc.load"],
      ["ctl.keep", "alu.keep"],
      ["ctl.sub", "alu.sub"],
      ["ctl.show", "out.show"],
      ["ctl.jump", "pc.jump"],
      ["ctl.halt", "pc.halt"],
      ["ctl.halt", "halted.in"],
      ["acc.a", "alu.a"],
      ["acc.a", "out.d"],
      ["acc.z", "ctl.z"],
      ["alu.y", "acc.d"],
      ["out.q", "outled.in"],
      ["out.seg", "digit.seg"],
    ]),
  },
  definitions: [counter, control, alu, accumulator, shown, register("reg4", "Register 4", 4), mux("mux4", "Mux 4", 4), adder4, fullAdder],
  instructionSets: [set],
};

if (import.meta.main === undefined) throw new Error("this script needs Node 22.18 or 24.2 or later");
if (import.meta.main) emit("first-computer.mjs", [["first-computer", document]]);
