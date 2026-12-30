// Writes examples/reference-cpu-4.clockyard.json, Reference CPU 4 of ADR 0049, as specified in
// docs/reference-cpu-4.md, and examples/multiply-16.clockyard.json, the same with that page's
// "Multiply" program. It is Reference CPU 3's sheet (scripts/reference-cpu-3.mjs) with a 16-bit
// data path: its registers, multiplexers and ALU adder are 16-bit blocks at the same places, and the
// parts listed here are added, moved or replaced. The PC, the program ROM, the stack and the devices
// but HEX stay 8 bits wide, so their buses are split and extended where they meet the data path.
//
//   node scripts/reference-cpu-4.mjs           writes the files
//   node scripts/reference-cpu-4.mjs --check   fails if either file is not what it would write

import { blocks, chip, HEX_DIGITS, io, mux, ones, part, register, wires } from "./cpu-pieces.mjs";
import { at, emit, inRegions } from "./reference-cpu.mjs";
import { components as third, CONTROL3, control3, names as names3, pairs as pairs3, program, range, regions as regions3, spots as spots3, wordOf, WORDS } from "./reference-cpu-3.mjs";

// --- The control ROM ---------------------------------------------------------------

/** Reference CPU 3's control lines, and `high`: the immediate is n over bus A's low byte (LDH). */
export const CONTROL4 = [...CONTROL3, "high"];
const word = wordOf(CONTROL4);
export const field4 = (name) => `cs.f${CONTROL4.indexOf(name)}`;
const F = field4;
/** Reference CPU 3's words, at its addresses, but for RET, now op 1 of opcode 0, and LDH in its place. */
export const control4 = control3.map((before, address) => {
  const [sel, execute, opcode] = [address & 15, (address >> 6) & 1, address >> 7];
  if (!execute) return 0;
  if (opcode === 0x0) return sel === 1 ? word("ret") : 0;
  if (opcode === 0xd) return word("wr", "zLoad", "bImm", "high");
  return before;
});

// --- The 16-bit blocks -----------------------------------------------------------------

/** Two 8-bit adders, the carry of the low byte's feeding the high byte's. */
const adder16 = {
  id: "adder16",
  name: "16-bit adder",
  circuit: {
    components: [
      part("a", "switch", 0, 0, { label: "a", width: 16 }),
      part("b", "switch", 0, 8, { label: "b", width: 16 }),
      part("cin", "switch", 0, 16, { label: "cin" }),
      part("as", "split", 9, 0, { fields: [8, 8] }),
      part("bs", "split", 9, 8, { fields: [8, 8] }),
      chip("low", "adder8", 18, 0, { label: "Low byte" }),
      chip("high", "adder8", 28, 8, { label: "High byte" }),
      part("join", "merge", 36, 4, { fields: [8, 8] }),
      part("sum", "led", 43, 4, { label: "sum", width: 16 }),
      part("cout", "led", 43, 10, { label: "cout" }),
    ],
    junctions: [],
    wires: wires([
      ["a.out", "as.in"],
      ["b.out", "bs.in"],
      ["as.f0", "low.a"],
      ["bs.f0", "low.b"],
      ["cin.out", "low.cin"],
      ["as.f1", "high.a"],
      ["bs.f1", "high.b"],
      ["low.cout", "high.cin"],
      ["low.sum", "join.f0"],
      ["high.sum", "join.f1"],
      ["join.out", "sum.in"],
      ["high.cout", "cout.in"],
    ]),
  },
};
export const wide = [mux("mux16", "Mux 16", 16), register("reg16", "Register 16", 16), adder16];

// --- The sheet -----------------------------------------------------------------------

/** Region notes that say something else here. */
const texts = {
  dev: "Devices\nData addresses 0x00FC to 0x00FF: KEY,\nthe key held; the screen's byte SPTR,\nSDATA; HEX on four digits. OUT.",
  mem: "Memory and I/O\n65,536 words. 0x00F0-0x00FF are I/O:\nRAM writes are gated off there. KEY,\nSPTR and SDATA read with high byte 0.",
  ctl: "Control\nA ROM addressed by the opcode, Z, C,\nExecute and sel: op (bits 3-0) for\nopcodes 0-7, cond (11-8) for 8-F.\nimm is n, or n over bus A's low byte.",
  reg: "Registers (R0-R3)\n16 bits each. Register r drives bus A,\ns bus B, through tri-state buffers.\nr takes W when wr is 1.",
  alu: "ALU\nbus A + B, or bus A − B as A + ¬B + 1,\non 16 bits. B is bus B, or imm. C takes\nthe carry, or the bit a shift dropped.",
  shifts: "Shifts, and the data address\nbus A moved one bit left (SHL) or right\n(SHR). addr is n, or bus B for LDR, STR.",
  write: "Write and Z\nW, the value written: B, read, or\nthe ALU's sum or logic. Z ← 1 if\nall 16 bits of W are 0.",
};
const regions = regions3.map((r) => ({ ...r, text: texts[r.key] ?? r.text }));
const R = Object.fromEntries(regions.map((r) => [r.key, r]));
const put = (key, x, y) => at(R[key], x, y);

/** Reference CPU 3's parts that are not here, or are placed anew below with wires of their own. */
const gone = new Set([
  ...["asplit", "shlm", "shrm", "amux", "zsplit", "znor", "iodec", "ios", "nio", "ramwe"],
  ...["rd0", "rd1", "rd2", "rd3", "rd4", "hexsplit", "hexhighrom", "hexlowrom", "hexhigh", "hexlow"],
]);
/** Its parts that become 16 bits wide. */
const widened = new Set([
  ...["r0", "r1", "r2", "r3", "outr", "hex", "bmux", "alu", "m1", "m2", "m3", "m4", "umux", "wm1", "wm2"],
  ...range(4).flatMap((k) => [`r${k}led`, `ta${k}`, `tb${k}`]),
  ...["busaled", "busbled", "outled", "x8", "land", "lor", "lxor", "ram"],
]);
/** Its parts that make room, by region and place. */
const movedTo = {
  x8: ["alu", 20, 7],
  screen: ["dev", 19, 5],
  hex: ["dev", 6, 23],
  outled: ["dev", 15, 37],
  key: ["dev", 6, 16],
  sptren: ["mem", 8, 35],
  sdwe: ["mem", 17, 35],
  hexen: ["mem", 26, 35],
  nu2: ["shifts", 22, 10],
  sb1: ["shifts", 28, 8],
  sb2: ["shifts", 28, 15],
  sbo: ["shifts", 34, 11],
  z: ["write", 37, 28],
  zled: ["write", 40, 37],
};
const missing = [...gone, ...widened, ...Object.keys(movedTo)].filter((id) => !third.some((c) => c.id === id));
if (missing.length > 0) throw new Error(`not on Reference CPU 3's sheet: ${missing.join(", ")}`);

const kept = third
  .filter((c) => !gone.has(c.id))
  .map((c) => {
    const [x, y] = movedTo[c.id] ? put(...movedTo[c.id]) : [c.position.x, c.position.y];
    const props = { ...c.props };
    if (c.id === "rom") props.isa = "cpu4";
    if (c.id === "ram") props.addressWidth = 16;
    if (c.id === "ctl") Object.assign(props, { width: CONTROL4.length, data: control4 });
    if (c.id === "cs") props.fields = ones(CONTROL4.length);
    if (widened.has(c.id) && c.kind !== "custom") props.width = 16;
    const definition = widened.has(c.id) && c.definition ? { definition: c.definition.replace(/8$/, "16") } : {};
    return { ...c, ...definition, position: { x, y }, props };
  });

export const components = [
  ...kept,

  // The immediate, B's second source: n with a high byte of 0, or for LDH n over bus A's low byte.
  part("immsplit", "split", ...put("ctl", 8, 24), { fields: [8, 8] }),
  chip("immlow", "mux8", ...put("ctl", 16, 22), { label: "Low byte" }),
  part("highfill", "merge", ...put("ctl", 8, 30), { fields: ones(8) }),
  part("immhigh", "and", ...put("ctl", 16, 30), { width: 8 }),
  part("imm", "merge", ...put("ctl", 24, 25), { fields: [8, 8] }),

  // The ALU's ¬: `sub` on sixteen bits.
  part("subwide", "merge", ...put("alu", 15, 13), { fields: [8, 8] }),

  // The shifts: bits 14-0 one place up, bits 15-1 one place down, a 0 in the place left.
  part("shls", "split", ...put("shifts", 7, 6), { fields: [15, 1] }),
  part("shlm", "merge", ...put("shifts", 16, 5), { fields: [1, 15] }),
  part("shrs", "split", ...put("shifts", 7, 15), { fields: [1, 15] }),
  part("shrm", "merge", ...put("shifts", 16, 16), { fields: [15, 1] }),

  // The data address, and whether its high byte is 0, where the devices are.
  part("nwide", "merge", ...put("shifts", 6, 27), { fields: [8, 8] }),
  chip("amux", "mux16", ...put("shifts", 12, 27), { label: "Address" }),
  part("adsplit", "split", ...put("shifts", 21, 27), { fields: [8, ...ones(8)] }),
  part("page0", "nor", ...put("shifts", 32, 24), { label: "High byte 0", inputCount: 8 }),

  // The I/O decoder on the low byte, every output 0 unless the high byte is.
  part("iodec", "rom", ...put("mem", 8, 20), third.find((c) => c.id === "iodec").props),
  part("pagefill", "merge", ...put("mem", 8, 26), { fields: ones(5) }),
  part("iogate", "and", ...put("mem", 15, 20), { width: 5 }),
  part("ios", "split", ...put("mem", 22, 21), { fields: ones(5) }),
  part("nio", "not", ...put("mem", 29, 21)),
  part("ramwe", "and", ...put("mem", 29, 27)),
  // The read bus: the 8-bit devices, extended to 16 bits, then HEX, then RAM or a device.
  chip("rd0", "mux8", ...put("mem", 3, 6), { label: "Read KEY" }),
  chip("rd1", "mux8", ...put("mem", 10, 6), { label: "Read SPTR" }),
  chip("rd2", "mux8", ...put("mem", 17, 6), { label: "Read SDATA" }),
  part("rdwide", "merge", ...put("mem", 24, 6), { fields: [8, 8] }),
  chip("rd3", "mux16", ...put("mem", 30, 6), { label: "Read HEX" }),
  chip("rd4", "mux16", ...put("mem", 37, 14), { label: "Read RAM or I/O" }),

  // SPTR and the screen take bus A's low byte; HEX shows on four digits, the highest on the left.
  part("dlow", "split", ...put("dev", 4, 5), { fields: [8, 8] }),
  part("hexsplit", "split", ...put("dev", 12, 22), { fields: [4, 4, 4, 4] }),
  ...range(4).flatMap((k) => [
    part(`hexrom${k}`, "rom", ...put("dev", 19, 16 + 5 * k), { label: `Digit ${k}`, width: 8, addressWidth: 4, data: HEX_DIGITS }),
    part(`digit${k}`, "seg7", ...put("dev", 41 - 5 * k, 36), { label: `Digit ${k}` }),
  ]),

  // Z: a bit of W set in either byte.
  part("wsplit", "split", ...put("write", 8, 24), { fields: [8, 8] }),
  part("wor", "or", ...put("write", 13, 24), { width: 8 }),
  part("zsplit", "split", ...put("write", 20, 25), { fields: ones(8) }),
  part("znor", "nor", ...put("write", 28, 21), { inputCount: 8 }),
];

/** Reference CPU 3's wires replaced here, as "from>to"; those of a part that is gone, or placed anew under its ID, go too. */
const movedWires = new Set(["irl.q>bmux.b", "subfill.out>x8.b", "ta0.out>sptr.d", "ta0.out>screen.din"]);
const keptPairs = pairs3.filter((pair) => !movedWires.has(pair.join(">")) && !pair.some((end) => gone.has(end.split(".")[0])));
for (const wire of movedWires) if (!pairs3.some((p) => p.join(">") === wire)) throw new Error(`no wire ${wire} on Reference CPU 3's sheet`);

/** An 8-bit split's fields onto an 8-input NOR, from the middle out: wires are routed in this order, and so do not cross. */
const fan = [3, 2, 1, 0, 4, 5, 6, 7].map((i) => [i, String.fromCharCode(97 + i)]);
export const pairs = [
  ...keptPairs,

  // The immediate.
  ["ta0.out", "immsplit.in"],
  ["irl.q", "immlow.a"],
  ["immsplit.f0", "immlow.b"],
  [F("high"), "immlow.s"],
  ...range(8).map((i) => [F("high"), `highfill.f${i}`]),
  ["highfill.out", "immhigh.a"],
  ["irl.q", "immhigh.b"],
  ["immlow.out", "imm.f0"],
  ["immhigh.out", "imm.f1"],
  ["imm.out", "bmux.b"],
  ["subfill.out", "subwide.f0"],
  ["subfill.out", "subwide.f1"],
  ["subwide.out", "x8.b"],

  // Shifts.
  ["ta0.out", "shls.in"],
  ["zero.out", "shlm.f0"],
  ["shls.f0", "shlm.f1"],
  ["ta0.out", "shrs.in"],
  ["shrs.f1", "shrm.f0"],
  ["zero.out", "shrm.f1"],
  ["shlm.out", "m2.b"],
  ["shrm.out", "m4.b"],
  ["shls.f1", "sb1.a"],
  ["shrs.f0", "sb2.a"],

  // The data address, the decoder and what it gates.
  ["irl.q", "nwide.f0"],
  ["zero8.out", "nwide.f1"],
  ["nwide.out", "amux.a"],
  ["tb0.out", "amux.b"],
  [F("ind"), "amux.s"],
  ["amux.out", "ram.addr"],
  ["amux.out", "adsplit.in"],
  ...fan.map(([i, input]) => [`adsplit.f${i + 1}`, `page0.${input}`]),
  ["adsplit.f0", "iodec.addr"],
  ...range(5).map((i) => ["page0.out", `pagefill.f${i}`]),
  ["iodec.out", "iogate.a"],
  ["pagefill.out", "iogate.b"],
  ["iogate.out", "ios.in"],
  [io("io"), "nio.in"],
  [F("ramWe"), "ramwe.a"],
  ["nio.out", "ramwe.b"],
  ["ramwe.out", "ram.we"],
  [io("sptr"), "sptren.b"],
  [io("hex"), "hexen.b"],
  [io("sdata"), "sdwe.b"],

  // The read bus.
  ["zero8.out", "rd0.a"],
  ["key.out", "rd0.b"],
  [io("key"), "rd0.s"],
  ["rd0.out", "rd1.a"],
  ["sptr.q", "rd1.b"],
  [io("sptr"), "rd1.s"],
  ["rd1.out", "rd2.a"],
  ["screen.out", "rd2.b"],
  [io("sdata"), "rd2.s"],
  ["rd2.out", "rdwide.f0"],
  ["zero8.out", "rdwide.f1"],
  ["rdwide.out", "rd3.a"],
  ["hex.q", "rd3.b"],
  [io("hex"), "rd3.s"],
  ["ram.out", "rd4.a"],
  ["rd3.out", "rd4.b"],
  [io("io"), "rd4.s"],
  ["rd4.out", "wm1.b"],

  // Devices.
  ["ta0.out", "dlow.in"],
  ["dlow.f0", "sptr.d"],
  ["dlow.f0", "screen.din"],
  ["hex.q", "hexsplit.in"],
  ...[1, 0, 2, 3].flatMap((k) => [
    [`hexsplit.f${k}`, `hexrom${k}.addr`],
    [`hexrom${k}.out`, `digit${k}.seg`],
  ]),

  // Z.
  ["wm2.out", "wsplit.in"],
  ["wsplit.f0", "wor.a"],
  ["wsplit.f1", "wor.b"],
  ["wor.out", "zsplit.in"],
  ...fan.map(([i, input]) => [`zsplit.f${i}`, `znor.${input}`]),
  ["znor.out", "z.d"],
];

const names = { ...names3, "imm.out": "imm", "adsplit.f0": "addr low", "page0.out": "high 0" };
/** Where labels sit: Reference CPU 3's places, but in the regions laid out anew: Devices, Memory, Control, Shifts, Write. */
const spots = {
  ...Object.fromEntries(Object.entries(spots3).filter(([key]) => !/@(mem|shifts|write|dev|ctl)$|^n@alu$/.test(key))),
  "imm@alu": [5, 10],
  // Control.
  "IR high@ctl": [16, 14],
  "Z@ctl": [25, 9],
  "C@ctl": [25, 10],
  "Execute@ctl": [25, 11],
  "bus A@ctl": [5, 25],
  "n@ctl": [10, 8],
  "imm@ctl": [30, 26],
  // Devices.
  "bus A@dev": [4, 13],
  "sptrWe@dev": [6, 10],
  "SPTR@dev": [15, 11],
  "sdataWe@dev": [17, 13],
  "SDATA@dev": [40, 6],
  "KEY@dev": [12, 17],
  "hexWe@dev": [6, 21],
  "HEX@dev": [11, 20],
  "outLoad@dev": [6, 36],
  "clk@dev": [7, 15],
  "alu@write": [13, 14],
  "zLoad@write": [34, 36],
  "clk@write": [35, 39],
  "Z@write": [42, 25],
  // Memory and I/O.
  "zero8@mem": [23, 13],
  "KEY@mem": [4, 14],
  "SPTR@mem": [11, 14],
  "SDATA@mem": [18, 14],
  "HEX@mem": [31, 14],
  "read@mem": [39, 9],
  "addr low@mem": [6, 21],
  "high 0@mem": [6, 29],
  "ramWe@mem": [4, 36],
  "sptrWe@mem": [14, 39],
  "sdataWe@mem": [23, 39],
  "hexWe@mem": [32, 39],
  "addr@mem": [33, 25],
  "bus A@mem": [35, 38],
  "clk@mem": [33, 34],
  // Shifts and the data address.
  "bus A@shifts": [4, 11],
  "zero@shifts": [13, 12],
  "u2@shifts": [20, 13],
  "dropped@shifts": [39, 16],
  "n@shifts": [3, 28],
  "zero8@shifts": [4, 33],
  "bus B@shifts": [10, 35],
  "ind@shifts": [12, 37],
  "addr@shifts": [18, 25],
  "addr low@shifts": [25, 23],
  "high 0@shifts": [39, 32],
};

export const sheet = inRegions(components, pairs, regions, names, spots);

const document = {
  format: "clockyard",
  version: 15,
  metadata: {
    name: "Reference CPU 4",
    createdAt: "2026-12-30T12:00:00.000Z",
    modifiedAt: "2026-12-30T12:00:00.000Z",
    notes:
      "Reference CPU 4 (docs/reference-cpu-4.md): Reference CPU 3 made 16 bits wide. Four 16-bit registers, R0 to R3, on two buses, and 65,536 words of RAM. An instruction holds an 8-bit value, so a larger constant takes two: LDI loads the low byte and LDH the high one.\n\nSet the speed to 1 kHz or more and press Run. Click the keyboard and hold a key: the program reads it through R1, which holds KEY's address, and writes it to the four hex digits through R2, and to OUT.\n\nSelect the ROM to read the program; its instruction set is Reference CPU 4. Select the RAM to list its words from any address. The devices are at 0x00F0 to 0x00FF; every other address is RAM.",
  },
  circuit: sheet,
  definitions: [...blocks, register("reg4", "Register 4", 4), ...wide],
};

// Multiply 16 (ADR 0049 item 9): the same sheet with docs/reference-cpu-4.md's "Multiply" program in its ROM.
const multiplySource = [
  "; 456 × 123 by shifts and adds: the product, modulo 65,536, on HEX and OUT.",
  "        LDI R0, 0xC8    ; multiplicand 456: low byte",
  "        LDH R0, 0x01    ;   high byte",
  "        LDI R1, 123     ; multiplier",
  "        LDI R2, 0       ; product",
  "        LDI R3, 8       ; rounds left",
  "loop:   SHR R1          ; the low bit goes to C",
  "        JNC skip",
  "        ADD R2, R0",
  "skip:   SHL R0",
  "        SBI R3, 1",
  "        JNZ loop",
  "        ST R2, 0xFC     ; HEX",
  "        OUT R2",
  "        HLT",
  "",
].join("\n");
/** `multiplySource` as crates/asm assembles it, as the specification lists it; crates/sim-core/tests/cpu4.rs checks both. */
const MULTIPLY = [0x10c8, 0xd001, 0x147b, 0x1800, 0x1c08, 0x6408, 0xb408, 0x6801, 0x6007, 0x8c01, 0xb205, 0x38fc, 0xe800, 0xf000];
const multiply = {
  ...document,
  metadata: {
    name: "Multiply 16",
    createdAt: "2026-12-30T12:00:00.000Z",
    modifiedAt: "2026-12-30T12:00:00.000Z",
    notes:
      "Multiply 16, on Reference CPU 4 (docs/reference-cpu-4.md): 456 × 123 by shifts and adds, the product on the four hex digits and OUT, then a halt. Set the speed to 100 Hz or more, choose Run until Halted lights and press Run: it stops at cycle 108 with DB18 (56,088), too large for a byte.\n\nR0 holds the multiplicand, doubled each round; R1 the multiplier, halved each round, its low bit going to C; R2 the product; R3 the rounds left, 8 down to 0. Each round adds R0 to R2 when the bit was 1.\n\nRun until Fetch steps it one instruction at a time (two cycles each): watch R2 grow, 456, 1368, 5016, 12312, 26904, 56088. To multiply other numbers, select the ROM, change the LDI and LDH of R0 (its low and high byte) and the LDI of R1, up to 255, and Assemble; a product over 65,535 shows its low 16 bits.",
  },
  circuit: {
    ...sheet,
    components: sheet.components.map((c) =>
      c.id === "rom" ? { ...c, props: { ...c.props, data: MULTIPLY, source: multiplySource } } : c,
    ),
  },
};

if (import.meta.main === undefined) throw new Error("this script needs Node 22.18 or 24.2 or later");
if (import.meta.main) {
  emit("reference-cpu-4.mjs", [
    ["reference-cpu-4", document],
    ["multiply-16", multiply],
  ]);
}
