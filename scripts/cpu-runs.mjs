// A model of the reference CPU (docs/reference-cpu.md) and the runs of ADR 0034's challenges: for
// each program and key, what it leaves in OUT, the RAM and the screen, and how long it takes. The
// expected values written into the challenge files come from here; the reference solutions passing
// every run, in crates/sim-core/tests/challenges.rs, is what holds this model to the circuit.

/**
 * Runs `words` with `key` held, instruction by instruction, until HLT or `limit` instructions.
 * Returns what a check can see: OUT, whether it halted, the bytes stored (RAM and screen, by
 * address), and the clock cycles used (two per instruction).
 */
export function execute(words, key = 0, limit = 400) {
  const s = { pc: 0, a: 0, out: 0, z: false, c: false, sptr: 0, hex: 0 };
  const ram = new Map();
  const screen = new Map();
  const read = (n) => {
    if (n === 0xff) return key;
    if (n === 0xfe) return s.sptr;
    if (n === 0xfd) return screen.get(s.sptr) ?? 0;
    if (n === 0xfc) return s.hex;
    if (n >= 0xf0) return 0;
    return ram.get(n) ?? 0;
  };
  const store = (n, value) => {
    if (n === 0xfe) s.sptr = value;
    else if (n === 0xfd) screen.set(s.sptr, value);
    else if (n === 0xfc) s.hex = value;
    else if (n < 0xf0) ram.set(n, value);
  };
  const load = (value) => {
    s.a = value & 0xff;
    s.z = s.a === 0;
  };
  const add = (b) => {
    s.c = s.a + b > 0xff;
    load(s.a + b);
  };
  const sub = (b) => {
    s.c = s.a >= b;
    load(s.a - b);
  };
  let instructions = 0;
  let halted = false;
  while (!halted && instructions < limit) {
    const word = words[s.pc] ?? 0;
    s.pc = (s.pc + 1) & 0xff;
    instructions++;
    const n = word & 0xff;
    switch (word >> 12) {
      case 0x1: load(n); break;
      case 0x2: load(read(n)); break;
      case 0x3: store(n, s.a); break;
      case 0x4: add(read(n)); break;
      case 0x5: sub(read(n)); break;
      case 0x6: add(n); break;
      case 0x7: sub(n); break;
      case 0x8: s.pc = n; break;
      case 0x9: if (s.z) s.pc = n; break;
      case 0xa: if (s.c) s.pc = n; break;
      case 0xb: s.out = s.a; break;
      case 0xc: halted = true; break;
      default: break;
    }
  }
  return { out: s.out, halted, ram: Object.fromEntries(ram), screen: Object.fromEntries(screen), cycles: 2 * instructions };
}

/**
 * One run of a challenge: `words` (omitted when the user's own program is run) with `key` held
 * (undefined for a program that never reads it), until the CPU halts, then OUT and every byte the
 * program stored. The cycles allowed are the model's own and some more, so a correct circuit halts
 * well inside them. A first step looks at `fetch` after one instruction, and a last one clocks on
 * past the halt: nothing may change, and `fetch` stays 0.
 */
export function run(name, words, key, { source, program = words, bytes = true, cycles } = {}) {
  const end = execute(program, key ?? 0);
  if (!end.halted) throw new Error(`${name} does not halt in the model`);
  // `bytes: false` for a program the user writes: where it keeps its numbers is its own business.
  const memory = bytes
    ? {
        ...(Object.keys(end.ram).length > 0 && { ram: end.ram }),
        ...(Object.keys(end.screen).length > 0 && { screen: end.screen }),
      }
    : {};
  return {
    name,
    ...(source !== undefined && { source }),
    ...(words && { words }),
    steps: [
      // One instruction in: the next fetch is about to begin, so `fetch` is 1. No program starts with HLT.
      { ...(key !== undefined && { set: { key } }), cycles: 2, expect: { fetch: 1, halt: 0 } },
      {
        cycles: cycles ?? end.cycles + 20,
        until: "halt",
        expect: { out: end.out },
        ...(Object.keys(memory).length > 0 && { memory }),
      },
      { cycles: 4, expect: { out: end.out, halt: 1, fetch: 0 }, ...(Object.keys(memory).length > 0 && { memory }) },
    ],
  };
}

// Challenge 10's programs: source as the assembler reads it, and its words written out by hand.
// crates/sim-core/tests/challenges.rs fails if `asm::assemble(source)` is not `words`. One program
// has no source: its words of opcodes 0xD and 0xF, which do nothing on this CPU, are instructions of
// Reference CPU 2 to the assembler (ADR 0036), and 0xE has no name at all.
const PROGRAMS = [
  { name: "Load and show", source: "LDI 5\nOUT\nHLT", words: [0x1005, 0xb000, 0xc000] },
  {
    // Each jump is taken only with the right flag; a wrong one halts before OUT.
    name: "Add, subtract and flags",
    source: "LDI 200\nADI 100\nJC 5\nHLT\nHLT\nSBI 44\nJZ 8\nHLT\nLDI 3\nSBI 5\nJC 13\nOUT\nHLT\nHLT",
    words: [0x10c8, 0x6064, 0xa005, 0xc000, 0xc000, 0x702c, 0x9008, 0xc000, 0x1003, 0x7005, 0xa00d, 0xb000, 0xc000, 0xc000],
  },
  {
    name: "Store and load",
    source: "LDI 7\nSTA 16\nLDI 9\nSTA 17\nLDA 16\nADD 17\nSTA 18\nSUB 16\nOUT\nHLT",
    words: [0x1007, 0x3010, 0x1009, 0x3011, 0x2010, 0x4011, 0x3012, 0x5010, 0xb000, 0xc000],
  },
  {
    // Counts up once for each count down from the key: a loop whose length the key decides.
    name: "Count to the key",
    source: "LDA 0xFF\nSTA 0\nLDA 1\nADI 1\nSTA 1\nLDA 0\nSBI 1\nSTA 0\nJZ 10\nJMP 2\nLDA 1\nOUT\nHLT",
    words: [0x20ff, 0x3000, 0x2001, 0x6001, 0x3001, 0x2000, 0x7001, 0x3000, 0x900a, 0x8002, 0x2001, 0xb000, 0xc000],
    keys: [3, 9],
  },
  {
    name: "Branch on the key",
    source: "LDA 0xFF\nSBI 10\nJC 6\nLDI 1\nOUT\nHLT\nLDI 2\nOUT\nHLT",
    words: [0x20ff, 0x700a, 0xa006, 0x1001, 0xb000, 0xc000, 0x1002, 0xb000, 0xc000],
    keys: [4, 200],
  },
  {
    // Z and C survive every instruction that does not set them (LDI and LDA leave C; STA, OUT, NOP and
    // jumps leave both); ADD and SUB of a RAM byte set them; A changes after an OUT, which must not
    // show; and the words after the HLT would change OUT if the CPU did not stop.
    name: "Flags are kept",
    source:
      "LDI 200\nADI 100\nSTA 16\nLDI 0\nSTA 17\nOUT\nNOP\nJC 9\nHLT\nJZ 11\nHLT\nLDA 16\nADD 16\nJC 23\nSUB 16\nSUB 16\nJZ 18\nHLT\nJC 20\nHLT\nLDI 6\nOUT\nLDI 9\nHLT\nLDI 8\nOUT",
    words: [0x10c8, 0x6064, 0x3010, 0x1000, 0x3011, 0xb000, 0x0000, 0xa009, 0xc000, 0x900b, 0xc000, 0x2010, 0x4010, 0xa017, 0x5010, 0x5010, 0x9012, 0xc000, 0xa014, 0xc000, 0x1006, 0xb000, 0x1009, 0xc000, 0x1008, 0xb000],
  },
  {
    // Opcodes D, E and F do nothing, whatever their other bits: not to A before the OUT, and not to OUT after it.
    name: "Reserved opcodes",
    words: [0x1005, 0xd000, 0xe0ff, 0xf012, 0xb000, 0x1009, 0xd000, 0xe000, 0xf000, 0xc000],
  },
  {
    // A reserved address stores nothing and reads 0; NOP does nothing; the screen is reached through SPTR.
    name: "Devices",
    source: "LDI 9\nSTA 0xF0\nNOP\nLDA 0xF0\nJZ 6\nHLT\nLDI 3\nSTA 0xFE\nLDI 0x81\nSTA 0xFD\nLDA 0xFE\nOUT\nHLT",
    words: [0x1009, 0x30f0, 0x0000, 0x20f0, 0x9006, 0xc000, 0x1003, 0x30fe, 0x1081, 0x30fd, 0x20fe, 0xb000, 0xc000],
  },
];

/** Challenge 10's runs: each program once, or once for each of its keys. */
export const cpuRuns = PROGRAMS.flatMap(({ name, source, words, keys }) =>
  keys ? keys.map((key) => run(`${name}, key ${key}`, words, key, { source })) : [run(name, words, undefined, { source })],
);

// Challenge 11: the program is the user's, so a run has no words. The sum of 1 to the key, by this
// reference program; any program that shows the same sums passes, wherever it keeps its numbers,
// in up to 900 cycles (this one takes 366 for 22).
export const SUM = {
  source: "LDA 0xFF\nSTA 0\nLDA 1\nADD 0\nSTA 1\nLDA 0\nSBI 1\nSTA 0\nJZ 10\nJMP 2\nLDA 1\nOUT\nHLT",
  words: [0x20ff, 0x3000, 0x2001, 0x4000, 0x3001, 0x2000, 0x7001, 0x3000, 0x900a, 0x8002, 0x2001, 0xb000, 0xc000],
};
export const programRuns = [1, 2, 5, 10, 22].map((key) => run(`Sum to ${key}`, undefined, key, { program: SUM.words, bytes: false, cycles: 900 }));

// Challenge 12: programs that draw, on the provided CPU; the screen's bytes show what `display` did.
const DRAWINGS = [
  { name: "One byte", source: "LDI 3\nSTA 0xFE\nLDI 0x81\nSTA 0xFD\nHLT", words: [0x1003, 0x30fe, 0x1081, 0x30fd, 0xc000] },
  {
    // The pointer moves between two stores, and reads back.
    name: "Two bytes",
    source: "LDI 200\nSTA 0xFE\nLDI 0xFF\nSTA 0xFD\nLDI 7\nSTA 0xFE\nLDI 0x0F\nSTA 0xFD\nLDA 0xFE\nOUT\nHLT",
    words: [0x10c8, 0x30fe, 0x10ff, 0x30fd, 0x1007, 0x30fe, 0x100f, 0x30fd, 0x20fe, 0xb000, 0xc000],
  },
  {
    // Stores to every address one bit away from 0xFE or 0xFD, in the top six bits and the low two,
    // move no pointer and draw nothing: each is tried both before and after the one real draw.
    // Then two additions read 0xFD and 0xFE: they are not stores, though A changes while the address
    // stays, so a display that ignores `we` draws the sum or moves the pointer, which is read back last.
    // No store to 0xFD follows them: it would draw over what an ungated `swe` drew.
    name: "Other addresses",
    source:
      "LDI 5\nSTA 0xFE\nLDI 0x11\nSTA 0x7E\nSTA 0xBE\nSTA 0xDE\nSTA 0xEE\nSTA 0xF6\nSTA 0xFA\nSTA 0xFC\nSTA 0xFF\nLDI 0x22\nSTA 0xFD\nLDI 0x33\nSTA 0x7D\nSTA 0xBD\nSTA 0xDD\nSTA 0xED\nSTA 0xF5\nSTA 0xF9\nSTA 0xFC\nSTA 0xFF\nLDI 1\nADD 0xFD\nADD 0xFE\nLDA 0xFE\nOUT\nHLT",
    words: [
      0x1005, 0x30fe, 0x1011, 0x307e, 0x30be, 0x30de, 0x30ee, 0x30f6, 0x30fa, 0x30fc, 0x30ff, 0x1022, 0x30fd, 0x1033,
      0x307d, 0x30bd, 0x30dd, 0x30ed, 0x30f5, 0x30f9, 0x30fc, 0x30ff, 0x1001, 0x40fd, 0x40fe, 0x20fe, 0xb000, 0xc000,
    ],
  },
];
export const displayRuns = DRAWINGS.map(({ name, source, words }) => run(name, words, undefined, { source }));

// Challenge 16 (ADR 0041): a program for Reference CPU 2 that lights the pixels at column 3i, row 2i, for i from 0
// to the key - 1. The expected screen is the picture itself, not a model's run. The reference program calls a
// routine, plot, once a pixel; scripts/reference-cpu-2.mjs's assembler makes its words, and
// crates/sim-core/tests/challenges.rs holds them to crates/asm and runs them on Reference CPU 2's model.
export const DIAGONAL = [
  "; Lights the pixels at column 3i, row 2i, for i from 0 to the key - 1, then halts.",
  "; RAM: 0 the pixels left, 1 the column, 2 the row, 3 to 5 plot's scratch.",
  "",
  "        LDA 0xFF        ; KEY: how many pixels",
  "        STA 0",
  "        LDI 0",
  "        STA 1",
  "        STA 2",
  "next:   CALL plot",
  "        LDA 1",
  "        ADI 3",
  "        STA 1",
  "        LDA 2",
  "        ADI 2",
  "        STA 2",
  "        LDA 0",
  "        SBI 1",
  "        STA 0",
  "        JNZ next",
  "        HLT",
  "",
  "; plot: lights the pixel at column RAM[1], row RAM[2].",
  "plot:   LDA 2",
  "        SHL",
  "        SHL",
  "        SHL",
  "        STA 3           ; row * 8",
  "        LDA 1",
  "        SHR",
  "        SHR",
  "        SHR             ; column / 8",
  "        ADD 3",
  "        STA 0xFE        ; SPTR: the screen byte",
  "        LDA 1",
  "        ANI 7",
  "        STA 4           ; how far right in the byte",
  "        LDI 0x80        ; the leftmost pixel",
  "        STA 5",
  "        LDA 4",
  "        JZ done",
  "shift:  LDA 5           ; one place right, as many times as the offset",
  "        SHR",
  "        STA 5",
  "        LDA 4",
  "        SBI 1",
  "        STA 4",
  "        JNZ shift",
  "done:   LDA 5",
  "        OR 0xFD         ; SDATA: the pixels already there",
  "        STA 0xFD",
  "        RET"
].join("\n");

/**
 * Cycles a run allows the program to halt in: twice the reference program's count for 16 pixels, rounded up to a
 * hundred. challenges.rs fails if this is not what the model makes of it.
 */
export const DRAW_CYCLES = 3800;

/** The screen's 256 bytes once the first `n` pixels are lit. */
export function picture(n) {
  const bytes = Array(256).fill(0);
  for (let i = 0; i < n; i++) bytes[16 * i + ((3 * i) >> 3)] |= 0x80 >> ((3 * i) & 7);
  return Object.fromEntries(bytes.map((b, i) => [i, b]));
}

/** A run of challenge 16: the key, then cycles until the CPU halts, then the whole screen; four more change nothing. */
export const drawRuns = [1, 2, 7, 8, 16].map((n) => {
  const memory = { screen: picture(n) };
  return {
    name: `${n} pixel${n > 1 ? "s" : ""}`,
    steps: [
      { set: { key: n }, cycles: 2, expect: { fetch: 1, halt: 0 } },
      { cycles: DRAW_CYCLES, until: "halt", memory },
      { cycles: 4, expect: { halt: 1, fetch: 0 }, memory },
    ],
  };
});

// Challenge 18 (ADR 0046): a program for Reference CPU 3 that writes the first n Fibonacci terms, modulo 256, at
// RAM 0 to n - 1, n from the key. The expected bytes are the sequence itself, not a model's run. There is no
// assembler for Reference CPU 3 in these scripts: the words beside the source are crates/asm's, and
// crates/sim-core/tests/challenges.rs holds them to it and runs them on Reference CPU 3's model.
export const FIBONACCI = [
  "; Writes the first n Fibonacci terms, modulo 256, at RAM 0 to n - 1, n from 1 to 32 at KEY, then halts.",
  "; R0 and R1 hold the next two terms, each in turn two terms on; R2 points where the next goes; R3 is n.",
  "",
  "        LDI R3, 0xFF",
  "        LDR R3, [R3]    ; KEY: how many terms",
  "        LDI R0, 1",
  "        LDI R1, 1",
  "        LDI R2, 0",
  "loop:   STR R0, [R2]",
  "        ADI R2, 1",
  "        CMP R2, R3      ; all n written?",
  "        JZ done",
  "        ADD R0, R1      ; R0 two terms on",
  "        STR R1, [R2]",
  "        ADI R2, 1",
  "        CMP R2, R3",
  "        JZ done",
  "        ADD R1, R0      ; R1 two terms on",
  "        JMP loop",
  "done:   HLT",
].join("\n");
export const FIBONACCI_WORDS = [
  0x1cff, 0x4f00, 0x1001, 0x1401, 0x1800, 0x5200, 0x7801, 0x6b06, 0xb110, 0x6101, 0x5600, 0x7801, 0x6b06, 0xb110, 0x6401,
  0xb005, 0xf000,
];

/** Cycles a run allows: twice the reference program's count for 32 terms, rounded up to a hundred, as for 16. */
export const TABLE_CYCLES = 800;

/** RAM 0 to 47 once the first `n` terms are written: the terms, then zeros. */
export function terms(n) {
  const bytes = Array(48).fill(0);
  for (let k = 0; k < n; k++) bytes[k] = k < 2 ? 1 : (bytes[k - 1] + bytes[k - 2]) % 256;
  return Object.fromEntries(bytes.map((b, i) => [i, b]));
}

/** A run of challenge 18: the key, then cycles until the CPU halts, then RAM 0 to 47; four more change nothing. */
export const tableRuns = [1, 2, 3, 13, 32].map((n) => {
  const memory = { ram: terms(n) };
  return {
    name: `${n} term${n > 1 ? "s" : ""}`,
    steps: [
      { set: { key: n }, cycles: 2, expect: { fetch: 1, halt: 0 } },
      { cycles: TABLE_CYCLES, until: "halt", memory },
      { cycles: 4, expect: { halt: 1, fetch: 0 }, memory },
    ],
  };
});

// Challenge 20 (ADR 0050): a program for Reference CPU 4 that writes the Collatz sequence from n, the key, at 0x0100
// and up. The expected words come from the rule itself; the program's words are crates/asm's, as for challenge 18.
export const COLLATZ = [
  "; Writes n (KEY, at least 1) and the terms after it at 0x0100 and up, to the first 1, then halts:",
  "; half an even term, three times an odd one plus 1. R0 is the term, R1 points where it goes.",
  "",
  "        LDI R1, 0x00",
  "        LDH R1, 0x01    ; R1 = 0x0100",
  "        LD R0, 0xFF     ; KEY: n",
  "loop:   STR R0, [R1]",
  "        CPI R0, 1",
  "        JZ done",
  "        ADI R1, 1",
  "        MOV R2, R0",
  "        SHR R2          ; half of it, and its low bit in C",
  "        JC odd",
  "        MOV R0, R2",
  "        JMP loop",
  "odd:    MOV R2, R0",
  "        SHL R0",
  "        ADD R0, R2      ; twice it, and once more",
  "        ADI R0, 1",
  "        JMP loop",
  "done:   HLT",
].join("\n");
export const COLLATZ_WORDS = [0x1400, 0xd401, 0x20ff, 0x5100, 0x9001, 0xb111, 0x7401, 0x6800, 0x6808, 0xb30c, 0x6200, 0xb003, 0x6800, 0x6007, 0x6201, 0x7001, 0xb003, 0xf000];

/** Cycles a run allows: twice the reference program's longest count, for 255, rounded up to a hundred. */
export const COLLATZ_CYCLES = 1900;

/** The sequence from n: n, then each term's half or three times it plus 1, to the first 1. */
export function collatz(n) {
  const terms = [n];
  for (let x = n; x !== 1; ) terms.push((x = x % 2 === 0 ? x / 2 : 3 * x + 1));
  return terms;
}

/**
 * A run of challenge 20: the key, then cycles until the CPU halts, then the 64 words from 0x0100, the terms and zeros;
 * four more change nothing. 135 is there so that a program which only stores words chosen by the key does not fit.
 */
export const collatzRuns = [1, 2, 7, 39, 135, 255].map((n) => {
  const terms = collatz(n);
  const memory = { ram: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [0x100 + i, terms[i] ?? 0])) };
  return {
    name: `from ${n}`,
    steps: [
      { set: { key: n }, cycles: 2, expect: { fetch: 1, halt: 0 } },
      { cycles: COLLATZ_CYCLES, until: "halt", memory },
      { cycles: 4, expect: { halt: 1, fetch: 0 }, memory },
    ],
  };
});
