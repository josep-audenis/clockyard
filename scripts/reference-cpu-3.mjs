// Writes examples/reference-cpu-3.clockyard.json, Reference CPU 3 of ADR 0045, as specified in
// docs/reference-cpu-3.md, and examples/multiply.clockyard.json, the same with that page's
// "Multiply" program. Four registers in place of A, read onto two buses through tri-state
// buffers, and one control ROM addressed by the opcode, the op or cond bits, Z, C and the phase, so
// its word is 0 outside the execute cycle and no line needs a gate of its own. The clock, the fetch,
// the devices and the memory are the first CPU's (scripts/reference-cpu.mjs), the stack, the logic
// unit and the shifts Reference CPU 2's (scripts/cpu2-pieces.mjs), at the same places in their
// regions; the rest is new here. Laid out in regions joined by net labels (ADR 0039).
//
//   node scripts/reference-cpu-3.mjs           writes the files
//   node scripts/reference-cpu-3.mjs --check   fails if either file is not what it would write

import { blocks, chip, io, ones, part, register } from "./cpu-pieces.mjs";
import { addedParts } from "./cpu2-pieces.mjs";
import { at, CLK, components as first, DEV, emit, inRegions, region } from "./reference-cpu.mjs";

// --- The control ROM ---------------------------------------------------------------

/** The control lines, bit 0 first. */
export const CONTROL3 = [
  "wr", // register r loads W
  "zLoad",
  "cLoad",
  "bImm", // B is n, not bus B
  "mem", // W is read: RAM or a device
  "alu", // W is the ALU's: sum, or logic if unit
  "sub",
  "unit",
  "u0",
  "u1",
  "u2",
  "cShift", // C takes the bit a shift drops, not the carry
  "ind", // the data address is bus B, not n
  "ramWe",
  "jump", // the PC takes n: a jump taken, or CALL
  "call",
  "ret",
  "outLoad",
  "hlt",
];
/** Makes control words of these lines: `wordOf(lines)("wr", "alu")` has those two bits set. */
export const wordOf = (lines) => (...names) =>
  names.reduce((w, n) => {
    if (!lines.includes(n)) throw new Error(`no control line ${n}`);
    return w | (1 << lines.indexOf(n));
  }, 0);
const word = wordOf(CONTROL3);
export const field3 = (name) => `cs.f${CONTROL3.indexOf(name)}`;

/** Register operations by op (bits 3-0, docs/reference-cpu-3.md); 9 to 15 do nothing. */
const OPS = [
  word("wr", "zLoad"), // MOV r, s: W is B, which is bus B
  word("wr", "zLoad", "cLoad", "alu"), // ADD
  word("wr", "zLoad", "cLoad", "alu", "sub"), // SUB
  word("wr", "zLoad", "alu", "unit"), // AND
  word("wr", "zLoad", "alu", "unit", "u0"), // OR
  word("wr", "zLoad", "alu", "unit", "u1"), // XOR
  word("zLoad", "cLoad", "alu", "sub"), // CMP
  word("wr", "zLoad", "cLoad", "alu", "unit", "u0", "u1", "cShift"), // SHL
  word("wr", "zLoad", "cLoad", "alu", "unit", "u2", "cShift"), // SHR
];
/** Whether jump condition `cond` (bits 11-8) is met; 5 to 15 never are. */
const taken = (cond, z, c) => [true, z, !z, c, !c][cond] ?? false;
/**
 * The control word at each address: bits 3-0 the field `sel` (op for opcodes 0-7, cond for 8-F, so a word that uses
 * neither is repeated over all sixteen), bit 4 Z and bit 5 C, which only a jump reads, bit 6 Execute (outside the execute
 * cycle every word is 0, so nothing loads, writes or jumps), and bits 10-7 the opcode.
 */
export const control3 = Array.from({ length: 2048 }, (_, address) => {
  const [sel, z, c, execute, opcode] = [address & 15, (address >> 4) & 1, (address >> 5) & 1, (address >> 6) & 1, address >> 7];
  if (!execute) return 0;
  switch (opcode) {
    case 0x1: return word("wr", "zLoad", "bImm"); // LDI r, n: W is B, which is n
    case 0x2: return word("wr", "zLoad", "mem"); // LD r, n
    case 0x3: return word("ramWe"); // ST r, n
    case 0x4: return word("wr", "zLoad", "mem", "ind"); // LDR r, [s]
    case 0x5: return word("ramWe", "ind"); // STR r, [s]
    case 0x6: return OPS[sel] ?? 0;
    case 0x7: return word("wr", "zLoad", "cLoad", "alu", "bImm"); // ADI
    case 0x8: return word("wr", "zLoad", "cLoad", "alu", "sub", "bImm"); // SBI
    case 0x9: return word("zLoad", "cLoad", "alu", "sub", "bImm"); // CPI
    case 0xa: return word("wr", "zLoad", "alu", "unit", "bImm"); // ANI
    case 0xb: return taken(sel, z === 1, c === 1) ? word("jump") : 0; // JMP, JZ, JNZ, JC, JNC
    case 0xc: return word("jump", "call"); // CALL n
    case 0xd: return word("ret"); // RET
    case 0xe: return word("outLoad"); // OUT r
    case 0xf: return word("hlt"); // HLT
    default: return 0; // NOP
  }
});

// --- The program the example opens with ------------------------------------------------

// ADR 0045 item 6: the key held, on the digits and OUT, through two registers used as pointers.
export const program = [
  "; Shows the key held on the hex digits and on OUT, until reset.",
  "",
  "        LDI R1, 0xFF    ; KEY's address",
  "        LDI R2, 0xFC    ; HEX's address",
  "loop:   LDR R0, [R1]    ; the key held",
  "        STR R0, [R2]    ; on the digits",
  "        OUT R0",
  "        JMP loop",
  "",
].join("\n");
/** `program` as crates/asm assembles it; crates/sim-core/tests/cpu3.rs fails if the two drift apart. */
export const WORDS = [0x14ff, 0x18fc, 0x4100, 0x5200, 0xe000, 0xb002];

// --- The sheet -----------------------------------------------------------------------

const FET = region(
  "fetch",
  2,
  0,
  "Fetch (PC, program ROM, IR)\nIR ← ROM[PC], PC ← PC + 1. A jump\nthat is taken overrides it; RET puts\nSTACK in the PC. n is IR's operand.",
);
const MEM = region(
  "mem",
  0,
  1,
  "Memory and I/O\naddr is n, or bus B for LDR and STR.\n0xF0-0xFF are I/O: RAM writes are gated\noff there. read is RAM or a device.",
);
const CTL = region(
  "ctl",
  1,
  1,
  "Control\nA ROM addressed by the opcode, Z, C,\nExecute and sel: op (bits 3-0) for\nopcodes 0-7, cond (11-8) for 8-F.\nIts word is 0 outside Execute.",
);
const DEC = region("dec", 2, 1, "Decoders\nr (bits 11-10) and s (9-8), each to one line of four.");
const REG = region(
  "reg",
  0,
  2,
  "Registers (R0-R3)\nRegister r drives bus A, s bus B,\nthrough tri-state buffers. r takes\nW when wr is 1.",
);
const ALU = region(
  "alu",
  1,
  2,
  "ALU\nbus A + B, or bus A − B as A + ¬B + 1.\nB is bus B, or n. C takes the carry,\nor the bit a shift dropped. addr is n,\nor bus B for LDR and STR.",
);
const LOG = region("logic", 2, 2, "Logic unit\nAND, OR and XOR of bus A with B, or\nbus A shifted (SHL, SHR).");
const STK = region(
  "stack",
  0,
  3,
  "Stack\n16 bytes and a 4-bit pointer, SP.\nCALL writes PC at SP, then SP + 1;\nRET reads at SP − 1 into STACK.",
);
const WRT = region(
  "write",
  1,
  3,
  "Write and Z\nW, the value written: B, read, or\nthe ALU's sum or logic. Z ← 1 if\nW is 0 (for CMP and CPI too).",
);
const SHF = region("shifts", 2, 3, "Shifts\nbus A moved one bit left (SHL) or\nright (SHR), and the bit it drops.");
export const regions = [DEV, CLK, FET, MEM, CTL, DEC, REG, ALU, LOG, STK, WRT, SHF];
const R = Object.fromEntries(regions.map((r) => [r.key, r]));
const put = (key, x, y) => at(R[key], x, y);

/** The first CPU's parts that are here too, at their places: clock and phase, fetch, memory and I/O, devices. */
const KEPT = [
  ...["clk", "one", "zero", "zero8", "t", "h", "nt", "nh", "fetch", "exec", "fetchled", "haltled"],
  ...["rom", "romsplit", "irl", "irh", "irmerge", "irled", "inc", "pcmux", "pc", "pcled", "pcen"],
  ...["ram", "iodec", "ios", "nio", "ramwe", "sptren", "hexen", "sdwe", "rd0", "rd1", "rd2", "rd3", "rd4"],
  ...["sptr", "hex", "key", "screen", "hexsplit", "hexhighrom", "hexlowrom", "hexhigh", "hexlow", "outr", "outled"],
];
/** Reference CPU 2's: its PC's second source, the logic unit, the shifts, the C source and the stack. */
const KEPT2 = [
  ...["pcmux2", "pcen2", "land", "lor", "lxor", "m1", "m2", "m3", "m4"],
  ...["asplit", "shlm", "shrm", "nu2", "sb1", "sb2", "sbo", "ncs", "c1", "c2", "co"],
  ...["spen", "zero4", "sp", "spled", "spw", "spb", "spadd", "sumsplit", "spmux", "addrsplit", "stack"],
];
// Parts of Reference CPU 2 in regions this sheet does not have (its jumps, its A) are placed anywhere and not kept.
// Its callx and retx, CALL and RET gated by the phase, are not kept either: here the control ROM's word is 0 outside
// the execute cycle.
const byId = new Map([...first, ...addedParts((key, x, y) => (R[key] ? put(key, x, y) : [x, y]))].map((c) => [c.id, c]));
const reused = [...KEPT, ...KEPT2].map((id) => {
  const c = byId.get(id);
  if (!c) throw new Error(`no part ${id} to reuse`);
  if (id !== "rom") return c;
  return { ...c, props: { ...c.props, data: WORDS, source: program, isa: "cpu3" } };
});

const ROWS = [6, 15, 24, 33];
export const components = [
  ...reused,

  // Control: IR high split into the opcode's low bits and bit 15, sel chosen by bit 15, then the ROM.
  part("ctsplit", "split", ...put("ctl", 19, 13), { fields: [4, 3, 1] }),
  chip("selmux", "mux8", ...put("ctl", 13, 7), { label: "op or cond" }),
  part("selsplit", "split", ...put("ctl", 19, 7), { fields: [4, 4] }),
  part("ctladdr", "merge", ...put("ctl", 27, 7), { fields: [4, 1, 1, 1, 3, 1] }),
  part("ctl", "rom", ...put("ctl", 32, 7), { label: "Control", width: CONTROL3.length, addressWidth: 11, data: control3 }),
  part("cs", "split", ...put("ctl", 33, 15), { fields: ones(CONTROL3.length) }),

  // The decoders: r = bits 11-10 and s = bits 9-8, each to one line of four.
  part("dsplita", "split", ...put("dec", 8, 17), { fields: [1, 1, 1, 1, 4] }),
  part("dsplitb", "split", ...put("dec", 8, 27), { fields: [1, 1, 1, 1, 4] }),
  // Each NOT level with the first AND input it drives.
  part("nr0", "not", ...put("dec", 14, 3)),
  part("nr1", "not", ...put("dec", 14, 10)),
  ...[0, 1, 2, 3].map((k) => part(`da${k}`, "and", ...put("dec", 26, 3 + 5 * k))),
  part("ns0", "not", ...put("dec", 20, 29)),
  part("ns1", "not", ...put("dec", 20, 34)),
  ...[0, 1, 2, 3].map((k) => part(`db${k}`, "and", ...put("dec", 34, 21 + 5 * k))),

  // The registers: each loads W when it is r and wr is 1, and drives bus A when it is r, bus B when it is s.
  ...ROWS.flatMap((y, k) => [
    part(`we${k}`, "and", ...put("reg", 6, y)),
    chip(`r${k}`, "reg8", ...put("reg", 13, y), { label: `R${k}` }),
    part(`r${k}led`, "led", ...put("reg", 19, y + 5), { label: `R${k}`, width: 8 }),
    part(`ta${k}`, "tri", ...put("reg", 25, y), { width: 8 }),
    part(`tb${k}`, "tri", ...put("reg", 31, y + 3), { width: 8 }),
  ]),
  part("busaled", "led", ...put("reg", 36, 2), { label: "Bus A", width: 8 }),
  part("busbled", "led", ...put("reg", 38, 38), { label: "Bus B", width: 8 }),

  // The ALU: the first CPU's adder and its B, Reference CPU 2's C source.
  chip("bmux", "mux8", ...put("alu", 8, 7), { label: "ALU B" }),
  part("subfill", "merge", ...put("alu", 10, 15), { fields: ones(8) }),
  part("x8", "xor", ...put("alu", 17, 7), { width: 8 }),
  chip("alu", "adder8", ...put("alu", 26, 6), { label: "ALU" }),
  // The data address, beside B, which takes the same two: n, or bus B for LDR and STR.
  chip("amux", "mux8", ...put("alu", 10, 28), { label: "Address" }),
  chip("c", "reg1", ...put("alu", 37, 27), { label: "C" }),
  part("cled", "led", ...put("alu", 38, 36), { label: "C" }),

  // W and Z.
  chip("umux", "mux8", ...put("write", 8, 6), { label: "Sum or logic" }),
  chip("wm1", "mux8", ...put("write", 8, 16), { label: "B or read" }),
  chip("wm2", "mux8", ...put("write", 15, 7), { label: "W" }),
  part("zsplit", "split", ...put("write", 18, 15), { fields: ones(8) }),
  part("znor", "nor", ...put("write", 31, 12), { inputCount: 8 }),
  chip("z", "reg1", ...put("write", 37, 19), { label: "Z" }),
  part("zled", "led", ...put("write", 37, 32), { label: "Z" }),
];

const F = field3;
const clocked = ["irl", "irh", "pc", "t", "h", "r0", "r1", "r2", "r3", "z", "c", "outr", "sptr", "hex", "sp"];
export const range = (n) => Array.from({ length: n }, (_, i) => i);
export const pairs = [
  // Clock, constants, phase and halt: the first CPU's.
  ["clk.out", "one.a"],
  ["clk.out", "one.b"],
  ["clk.out", "zero.a"],
  ["clk.out", "zero.b"],
  ...range(8).map((i) => ["zero.out", `zero8.f${i}`]),
  ...clocked.map((r) => ["clk.out", `${r}.clk`]),
  ["clk.out", "ram.clk"],
  ["clk.out", "screen.clk"],
  ["clk.out", "stack.clk"],
  ["t.q", "nt.in"],
  ["h.q", "nh.in"],
  ["nt.out", "t.d"],
  ["nh.out", "t.en"],
  ["one.out", "h.d"],
  [F("hlt"), "h.en"],
  ["nt.out", "fetch.a"],
  ["nh.out", "fetch.b"],
  ["t.q", "exec.a"],
  ["nh.out", "exec.b"],
  ["fetch.out", "fetchled.in"],
  ["h.q", "haltled.in"],

  // Fetch, with Reference CPU 2's second PC source for RET.
  ["pc.q", "rom.addr"],
  ["rom.out", "romsplit.in"],
  ["romsplit.f0", "irl.d"],
  ["romsplit.f1", "irh.d"],
  ["fetch.out", "irl.en"],
  ["fetch.out", "irh.en"],
  ["irl.q", "irmerge.f0"],
  ["irh.q", "irmerge.f1"],
  ["irmerge.out", "irled.in"],
  ["pc.q", "inc.a"],
  ["zero8.out", "inc.b"],
  ["one.out", "inc.cin"],
  ["inc.sum", "pcmux.a"],
  ["irl.q", "pcmux.b"],
  [F("jump"), "pcmux.s"],
  ["pcmux.out", "pcmux2.a"],
  ["stack.out", "pcmux2.b"],
  [F("ret"), "pcmux2.s"],
  ["pcmux2.out", "pc.d"],
  ["fetch.out", "pcen.a"],
  [F("jump"), "pcen.b"],
  ["pcen.out", "pcen2.a"],
  [F("ret"), "pcen2.b"],
  ["pcen2.out", "pc.en"],
  ["pc.q", "pcled.in"],

  // Control.
  ["irh.q", "ctsplit.in"],
  ["irl.q", "selmux.a"],
  ["irh.q", "selmux.b"],
  ["ctsplit.f2", "selmux.s"],
  ["selmux.out", "selsplit.in"],
  ["selsplit.f0", "ctladdr.f0"],
  ["z.q", "ctladdr.f1"],
  ["c.q", "ctladdr.f2"],
  ["exec.out", "ctladdr.f3"],
  ["ctsplit.f1", "ctladdr.f4"],
  ["ctsplit.f2", "ctladdr.f5"],
  ["ctladdr.out", "ctl.addr"],
  ["ctl.out", "cs.in"],

  // Decoders, each with its own split of IR high: fields f0, f1 are s's bits 0 and 1, f2, f3 r's.
  ["irh.q", "dsplita.in"],
  ["irh.q", "dsplitb.in"],
  ["dsplita.f2", "nr0.in"],
  ["dsplita.f3", "nr1.in"],
  ["dsplitb.f0", "ns0.in"],
  ["dsplitb.f1", "ns1.in"],
  ...[
    ["da", "nr1.out", "dsplita.f3", "nr0.out", "dsplita.f2"],
    ["db", "ns1.out", "dsplitb.f1", "ns0.out", "dsplitb.f0"],
  ].flatMap(([d, low1, high1, low0, high0]) => [
    // a: bit 0 (or its NOT), b: bit 1 (or its NOT).
    [low0, `${d}0.a`],
    [low1, `${d}0.b`],
    [high0, `${d}1.a`],
    [low1, `${d}1.b`],
    [low0, `${d}2.a`],
    [high1, `${d}2.b`],
    [high0, `${d}3.a`],
    [high1, `${d}3.b`],
  ]),

  // Registers and buses.
  ...range(4).flatMap((k) => [
    [`da${k}.out`, `we${k}.a`],
    [F("wr"), `we${k}.b`],
    [`we${k}.out`, `r${k}.en`],
    ["wm2.out", `r${k}.d`],
    [`r${k}.q`, `r${k}led.in`],
    [`r${k}.q`, `ta${k}.in`],
    [`da${k}.out`, `ta${k}.en`],
    [`r${k}.q`, `tb${k}.in`],
    [`db${k}.out`, `tb${k}.en`],
    [`ta${k}.out`, "busaled.in"],
    [`tb${k}.out`, "busbled.in"],
  ]),

  // ALU and C.
  ["tb0.out", "bmux.a"],
  ["irl.q", "bmux.b"],
  [F("bImm"), "bmux.s"],
  ...range(8).map((i) => [F("sub"), `subfill.f${i}`]),
  ["bmux.out", "x8.a"],
  ["subfill.out", "x8.b"],
  ["ta0.out", "alu.a"],
  ["x8.out", "alu.b"],
  [F("sub"), "alu.cin"],
  [F("cShift"), "ncs.in"],
  ["alu.cout", "c1.a"],
  ["ncs.out", "c1.b"],
  ["sbo.out", "c2.a"],
  [F("cShift"), "c2.b"],
  ["c1.out", "co.a"],
  ["c2.out", "co.b"],
  ["co.out", "c.d"],
  [F("cLoad"), "c.en"],
  ["c.q", "cled.in"],

  // Logic unit and shifts, as on Reference CPU 2 with bus A for A.
  ["ta0.out", "land.a"],
  ["bmux.out", "land.b"],
  ["ta0.out", "lor.a"],
  ["bmux.out", "lor.b"],
  ["ta0.out", "lxor.a"],
  ["bmux.out", "lxor.b"],
  ["land.out", "m1.a"],
  ["lor.out", "m1.b"],
  [F("u0"), "m1.s"],
  ["lxor.out", "m2.a"],
  ["shlm.out", "m2.b"],
  [F("u0"), "m2.s"],
  ["m1.out", "m3.a"],
  ["m2.out", "m3.b"],
  [F("u1"), "m3.s"],
  ["m3.out", "m4.a"],
  ["shrm.out", "m4.b"],
  [F("u2"), "m4.s"],
  ["ta0.out", "asplit.in"],
  ["zero.out", "shlm.f0"],
  ...range(7).map((i) => [`asplit.f${i}`, `shlm.f${i + 1}`]),
  ...range(7).map((i) => [`asplit.f${i + 1}`, `shrm.f${i}`]),
  ["zero.out", "shrm.f7"],
  [F("u2"), "nu2.in"],
  ["asplit.f7", "sb1.a"],
  ["nu2.out", "sb1.b"],
  ["asplit.f0", "sb2.a"],
  [F("u2"), "sb2.b"],
  ["sb1.out", "sbo.a"],
  ["sb2.out", "sbo.b"],

  // W and Z.
  ["alu.sum", "umux.a"],
  ["m4.out", "umux.b"],
  [F("unit"), "umux.s"],
  ["bmux.out", "wm1.a"],
  ["rd4.out", "wm1.b"],
  [F("mem"), "wm1.s"],
  ["wm1.out", "wm2.a"],
  ["umux.out", "wm2.b"],
  [F("alu"), "wm2.s"],
  ["wm2.out", "zsplit.in"],
  ...range(8).map((i) => [`zsplit.f${i}`, `znor.${String.fromCharCode(97 + i)}`]),
  ["znor.out", "z.d"],
  [F("zLoad"), "z.en"],
  ["z.q", "zled.in"],

  // Memory and I/O: the first CPU's, the address from its multiplexer and the data from bus A.
  ["irl.q", "amux.a"],
  ["tb0.out", "amux.b"],
  [F("ind"), "amux.s"],
  ["amux.out", "ram.addr"],
  ["amux.out", "iodec.addr"],
  ["ta0.out", "ram.din"],
  ["ramwe.out", "ram.we"],
  ["iodec.out", "ios.in"],
  [io("io"), "nio.in"],
  [F("ramWe"), "ramwe.a"],
  ["nio.out", "ramwe.b"],
  [F("ramWe"), "sptren.a"],
  [io("sptr"), "sptren.b"],
  [F("ramWe"), "hexen.a"],
  [io("hex"), "hexen.b"],
  [F("ramWe"), "sdwe.a"],
  [io("sdata"), "sdwe.b"],
  ["ram.out", "rd0.a"],
  ["zero8.out", "rd0.b"],
  [io("io"), "rd0.s"],
  ["rd0.out", "rd1.a"],
  ["key.out", "rd1.b"],
  [io("key"), "rd1.s"],
  ["rd1.out", "rd2.a"],
  ["sptr.q", "rd2.b"],
  [io("sptr"), "rd2.s"],
  ["rd2.out", "rd3.a"],
  ["screen.out", "rd3.b"],
  [io("sdata"), "rd3.s"],
  ["rd3.out", "rd4.a"],
  ["hex.q", "rd4.b"],
  [io("hex"), "rd4.s"],

  // Devices.
  ["ta0.out", "sptr.d"],
  ["sptren.out", "sptr.en"],
  ["ta0.out", "hex.d"],
  ["hexen.out", "hex.en"],
  ["sptr.q", "screen.addr"],
  ["ta0.out", "screen.din"],
  ["sdwe.out", "screen.we"],
  ["hex.q", "hexsplit.in"],
  ["hexsplit.f1", "hexhighrom.addr"],
  ["hexsplit.f0", "hexlowrom.addr"],
  ["hexhighrom.out", "hexhigh.seg"],
  ["hexlowrom.out", "hexlow.seg"],
  ["ta0.out", "outr.d"],
  [F("outLoad"), "outr.en"],
  ["outr.q", "outled.in"],

  // The stack: Reference CPU 2's.
  [F("call"), "spen.a"],
  [F("ret"), "spen.b"],
  ...range(4).map((i) => ["zero.out", `zero4.f${i}`]),
  ["sp.q", "spw.f0"],
  ["zero4.out", "spw.f1"],
  ["one.out", "spb.f0"],
  ...range(3).map((i) => [F("ret"), `spb.f${i + 1}`]),
  ...range(4).map((i) => ["zero.out", `spb.f${i + 4}`]),
  ["spw.out", "spadd.a"],
  ["spb.out", "spadd.b"],
  ["zero.out", "spadd.cin"],
  ["spadd.sum", "sumsplit.in"],
  ["sumsplit.f0", "sp.d"],
  ["spen.out", "sp.en"],
  ["sp.q", "spled.in"],
  ["spw.out", "spmux.a"],
  ["sumsplit.in", "spmux.b"], // SP − 1 for RET: the sum, taken where it reaches the splitter
  [F("ret"), "spmux.s"],
  ["spmux.out", "addrsplit.in"],
  ["addrsplit.f0", "stack.addr"],
  ["pc.q", "stack.din"],
  ["spen.a", "stack.we"], // CALL: taken beside the OR, as Reference CPU 2 takes it from its gate there
];

/** Names of the nets that cross regions, by one of their ports. */
export const names = {
  "clk.out": "clk",
  "one.out": "one",
  "zero.out": "zero",
  "zero8.out": "zero8",
  "fetch.out": "Fetch",
  "exec.out": "Execute",
  "irl.q": "n",
  "irh.q": "IR high",
  "pc.q": "PC",
  "stack.out": "STACK",
  ...Object.fromEntries(CONTROL3.map((n) => [F(n), n])),
  ...Object.fromEntries(range(4).flatMap((k) => [[`da${k}.out`, `r=${k}`], [`db${k}.out`, `s=${k}`]])),
  "ta0.out": "bus A",
  "tb0.out": "bus B",
  "bmux.out": "B",
  "alu.sum": "sum",
  "m4.out": "logic",
  "shlm.out": "SHL",
  "shrm.out": "SHR",
  "sbo.out": "dropped",
  "wm2.out": "W",
  "amux.out": "addr",
  "z.q": "Z",
  "c.q": "C",
  "rd4.out": "read",
  "sptr.q": "SPTR",
  "hex.q": "HEX",
  "key.out": "KEY",
  "screen.out": "SDATA",
  "sdwe.out": "sdataWe",
  "sptren.out": "sptrWe",
  "hexen.out": "hexWe",
};

/** Where labels sit, where 3 cells out from their first port does not do: the first two CPUs' where the parts are theirs. */
export const spots = {
  // The first CPU's regions, with A now bus A and RAM[n] read.
  "clk@mem": [33, 33],
  "bus A@mem": [35, 38],
  "hexWe@mem": [32, 39],
  "sdataWe@mem": [22, 39],
  "sptrWe@mem": [12, 39],
  "ramWe@mem": [4, 35],
  "HEX@mem": [32, 16],
  "SDATA@mem": [25, 16],
  "SPTR@mem": [18, 16],
  "KEY@mem": [11, 16],
  "zero8@mem": [4, 16],
  "read@mem": [40, 7],
  "addr@mem": [3, 26],
  "KEY@dev": [40, 34],
  "outLoad@dev": [6, 36],
  "hexWe@dev": [5, 27],
  "HEX@dev": [15, 28],
  "SDATA@dev": [40, 9],
  "SPTR@dev": [15, 10],
  "sdataWe@dev": [15, 13],
  "clk@dev": [8, 40],
  "sptrWe@dev": [5, 9],
  "bus A@dev": [7, 5],
  "one@clock": [18, 9],
  "zero8@clock": [26, 14],
  "zero@clock": [16, 23],
  "clk@clock": [6, 21],
  "Fetch@clock": [35, 29],
  "Execute@clock": [36, 32],
  "hlt@clock": [6, 36],
  // Reference CPU 2's.
  "zero8@fetch": [5, 12],
  "one@fetch": [5, 14],
  "jump@fetch": [13, 16],
  "Fetch@fetch": [12, 21],
  "n@fetch": [28, 24],
  "clk@fetch": [19, 24],
  "PC@fetch": [38, 14],
  "STACK@fetch": [26, 16],
  "ret@fetch": [21, 23],
  "IR high@fetch": [30, 35],
  "call@stack": [10, 9],
  "ret@stack": [10, 16],
  "one@stack": [31, 23],
  "zero@stack": [19, 23],
  "clk@stack": [17, 18],
  "PC@stack": [34, 36],
  "STACK@stack": [40, 36],
  "bus B@alu": [5, 8],
  "n@alu": [5, 10],
  "bImm@alu": [5, 12],
  "sub@alu": [6, 19],
  "bus A@alu": [24, 3],
  "B@alu": [14, 13],
  "sum@alu": [33, 4],
  "cShift@alu": [25, 15],
  "dropped@alu": [31, 20],
  "cLoad@alu": [34, 32],
  "clk@alu": [35, 35],
  "C@alu": [35, 38],
  "bus A@logic": [4, 7],
  "B@logic": [4, 9],
  "u0@logic": [13, 26],
  "SHL@logic": [14, 28],
  "u1@logic": [22, 15],
  "SHR@logic": [29, 17],
  "u2@logic": [33, 17],
  "bus A@shifts": [5, 15],
  "zero@shifts": [3, 37],
  "u2@shifts": [25, 15],
  "dropped@shifts": [39, 20],
  // New here.
  "IR high@ctl": [16, 14],
  "Z@ctl": [25, 9],
  "C@ctl": [25, 10],
  "Execute@ctl": [25, 11],
  "n@ctl": [10, 8],
  "IR high@dec": [6, 18],
  "W@reg": [10, 13],
  "alu@write": [13, 14],
  "Z@write": [42, 17],
  "zLoad@write": [36, 29],
  "clk@write": [39, 29],
};

export const sheet = inRegions(components, pairs, regions, names, spots);

const document = {
  format: "clockyard",
  version: 14,
  metadata: {
    name: "Reference CPU 3",
    createdAt: "2026-12-14T12:00:00.000Z",
    modifiedAt: "2026-12-14T12:00:00.000Z",
    notes:
      "Reference CPU 3 (docs/reference-cpu-3.md): four registers, R0 to R3, in place of the accumulator. An instruction names the register it writes (r) and a second one it reads (s). Register r drives bus A and register s bus B, each through a tri-state buffer that its decoder enables: exactly one buffer drives each bus.\n\nSet the speed to 1 kHz or more and press Run. Click the keyboard and hold a key: the program reads it through R1, which holds KEY's address, and writes it to the hex digits through R2, and to OUT.\n\nSelect the ROM to read the program; its instruction set is Reference CPU 3. The control ROM is addressed by the opcode, Z, C, Execute and four more bits: the register operation (bits 3-0) or the jump's condition (bits 11-8). Its word is 0 outside Execute.",
  },
  circuit: sheet,
  definitions: [...blocks, register("reg4", "Register 4", 4)],
};

// Multiply (ADR 0045 item 7): the same sheet with docs/reference-cpu-3.md's "Multiply" program in its ROM.
const multiplySource = [
  "; 13 × 11 by shifts and adds: the product, modulo 256, on HEX and OUT.",
  "        LDI R0, 13      ; multiplicand",
  "        LDI R1, 11      ; multiplier",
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
/** `multiplySource` as crates/asm assembles it, as the specification lists it; crates/sim-core/tests/cpu3.rs checks both. */
const MULTIPLY = [0x100d, 0x140b, 0x1800, 0x1c08, 0x6408, 0xb407, 0x6801, 0x6007, 0x8c01, 0xb204, 0x38fc, 0xe800, 0xf000];
const multiply = {
  ...document,
  metadata: {
    name: "Multiply",
    createdAt: "2026-12-14T12:00:00.000Z",
    modifiedAt: "2026-12-14T12:00:00.000Z",
    notes:
      "Multiply, on Reference CPU 3 (docs/reference-cpu-3.md): 13 × 11 by shifts and adds, the product on the hex digits and OUT, then a halt. Set the speed to 100 Hz or more, choose Run until Halted lights and press Run: it stops at cycle 100 with 8F (143).\n\nR0 holds the multiplicand, doubled each round; R1 the multiplier, halved each round, its low bit going to C; R2 the product; R3 the rounds left, 8 down to 0. Each round adds R0 to R2 when the bit was 1.\n\nRun until Fetch steps it one instruction at a time (two cycles each): watch R2 grow, 13, 39, 143. To multiply other numbers, select the ROM, change the first two LDIs and Assemble; a product over 255 shows its low byte.",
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
  emit("reference-cpu-3.mjs", [
    ["reference-cpu-3", document],
    ["multiply", multiply],
  ]);
}
