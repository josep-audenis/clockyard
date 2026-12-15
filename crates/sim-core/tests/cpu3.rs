//! Reference CPU 3 (ADR 0045) against its specification, `docs/reference-cpu-3.md`.
//!
//! `Model` (`common/cpu3.rs`) is written from that page, apart from the first two CPUs' models: it is the
//! independent reference. Every test runs its program on the model and on
//! `examples/reference-cpu-3.clockyard.json` together, one clock cycle at a time, and after every cycle
//! compares what the sheet shows (its register LEDs, the phase, the stack and its pointer, the RAM and the
//! devices) with the model's state. Each cycle also checks the buses: each has exactly one buffer enabled, and
//! nothing on the sheet is unknown or in conflict. The results the tests assert were worked out by hand from
//! the page.

mod common;

use common::cpu3::{Model, State};
use common::{description, example, value};
use serde_json::{Value, json};
use sim_core::Simulator;

/// The example with `program` in its ROM, loaded without warnings.
fn cpu(program: &[u16]) -> Simulator {
    let mut document: Value =
        serde_json::from_str(&example("reference-cpu-3")).expect("valid project file");
    let rom = document["circuit"]["components"]
        .as_array_mut()
        .expect("components")
        .iter_mut()
        .find(|c| c["id"] == "rom")
        .expect("the program ROM");
    rom["props"]["data"] = json!(program);
    let (sim, warnings) =
        Simulator::load(&description(&document.to_string())).expect("valid circuit");
    assert_eq!(warnings, vec![], "the CPU loads without warnings");
    sim
}

/// Seven-segment patterns of the hex digits (segment a on bit 0), as the first page shows them.
const HEX_DIGITS: [u32; 16] = [
    0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E, 0x79, 0x71,
];

/// What the sheet shows. Fetch must agree with T and H, the digits with HEX, each bus LED with the register its
/// field names, and each decoder must enable exactly one buffer. No bit anywhere may be unknown.
fn read(sim: &Simulator) -> State {
    // Every net is known but a disabled buffer's own output, which drives nothing; the bus it feeds must be known.
    let drivers = sim.net_drivers();
    let buses = sim.bus_drivers();
    let buffer = |n: usize| {
        drivers[n].is_some_and(|d| {
            let id = d.split(['.', '/']).next().unwrap_or(d);
            matches!(
                id,
                "ta0" | "ta1" | "ta2" | "ta3" | "tb0" | "tb1" | "tb2" | "tb3"
            )
        })
    };
    let unknown: Vec<_> = (0..drivers.len())
        .filter(|&n| sim.unknown()[n] != 0 && !(buffer(n) && !buses.contains_key(&(n as u32))))
        .map(|n| (n, drivers[n]))
        .collect();
    assert!(unknown.is_empty(), "every net is known: {unknown:?}");
    assert_eq!(buses.len(), 2, "two buses");
    let led = |id: &str| {
        assert!(sim.port_nets().contains_key(id), "the sheet has {id}");
        value(sim, id, "in")
    };
    let t = value(sim, "t/r", "q") == 1;
    let h = led("haltled") == 1;
    assert_eq!(led("fetchled") == 1, !t && !h, "Fetch = ¬T ∧ ¬H");
    let hex = value(sim, "hex/r", "q");
    let digits = (value(sim, "hexhigh", "seg"), value(sim, "hexlow", "seg"));
    let shown = (
        HEX_DIGITS[(hex >> 4) as usize],
        HEX_DIGITS[(hex & 0xF) as usize],
    );
    assert_eq!(digits, shown, "the digits show HEX {hex:02X}");
    let bytes = |id: &str| -> Vec<u8> {
        let words = sim
            .memory(id)
            .unwrap_or_else(|| panic!("the sheet has {id}"));
        words.iter().map(|&w| w as u8).collect()
    };
    let ir = led("irled") as u16;
    let r: [u8; 4] = std::array::from_fn(|k| led(&format!("r{k}led")) as u8);
    for (bus, decoder, field) in [
        ("busaled", "da", ir >> 10 & 3),
        ("busbled", "db", ir >> 8 & 3),
    ] {
        let lines: Vec<u32> = (0..4)
            .map(|k| value(sim, &format!("{decoder}{k}"), "out"))
            .collect();
        let mut one = [0; 4];
        one[usize::from(field)] = 1;
        assert_eq!(lines, one, "{decoder}: one line, for field {field}");
        assert_eq!(
            led(bus) as u8,
            r[usize::from(field)],
            "{bus} carries R{field}"
        );
    }
    State {
        pc: led("pcled") as u8,
        ir,
        r,
        out: led("outled") as u8,
        z: led("zled") == 1,
        c: led("cled") == 1,
        t,
        h,
        sp: led("spled") as u8,
        stack: bytes("stack").try_into().expect("16 stack bytes"),
        ram: bytes("ram"),
        sptr: value(sim, "sptr/r", "q") as u8,
        hex: hex as u8,
        screen: bytes("screen"),
    }
}

/// The model and the circuit, run together: after reset and after every cycle they must agree.
struct Run {
    model: Model,
    sim: Simulator,
    cycles: usize,
}

impl std::ops::Deref for Run {
    type Target = Model;
    fn deref(&self) -> &Model {
        &self.model
    }
}

impl std::ops::DerefMut for Run {
    fn deref_mut(&mut self) -> &mut Model {
        &mut self.model
    }
}

impl Run {
    fn new(program: &[u16]) -> Run {
        let run = Run {
            model: Model::new(program),
            sim: cpu(program),
            cycles: 0,
        };
        assert_eq!(read(&run.sim), run.model.state, "after reset");
        run
    }

    /// One clock cycle on both, with the model's key held on the keyboard. No diagnostic: a bus conflict would be one.
    fn cycle(&mut self) {
        self.cycles += 1;
        self.sim
            .set_input("key", u32::from(self.model.key))
            .expect("the keyboard");
        assert_eq!(self.sim.step_cycle(), vec![], "settles, no bus in conflict");
        self.model.cycle();
        assert_eq!(
            read(&self.sim),
            self.model.state,
            "after cycle {}",
            self.cycles
        );
    }

    /// Runs until halted, at most `limit` cycles; the cycles it took. Three more follow a halt, where nothing may
    /// change.
    fn run(&mut self, limit: usize) -> usize {
        let mut cycles = 0;
        while !self.model.state.h && cycles < limit {
            self.cycle();
            cycles += 1;
        }
        if self.model.state.h {
            let halted = self.model.state.clone();
            for _ in 0..3 {
                self.cycle();
                assert_eq!(self.model.state, halted, "halted: nothing changes");
            }
        }
        cycles
    }
}

fn assemble(source: &str) -> Vec<u16> {
    asm::cpu3::assemble(source).unwrap_or_else(|e| panic!("{source} assembles: {e:?}"))
}

/// The state once `source` has halted, within 10,000 cycles.
fn halted(source: &str) -> State {
    halted_with(source, 0)
}

fn halted_with(source: &str, key: u8) -> State {
    let mut run = Run::new(&assemble(source));
    run.key = key;
    run.run(10_000);
    assert!(run.state.h, "{source} halts");
    run.state.clone()
}

/// The state after `cycles` cycles of `words`.
fn after(words: &[u16], cycles: usize) -> State {
    let mut run = Run::new(words);
    for _ in 0..cycles {
        run.cycle();
    }
    run.state.clone()
}

/// Stores that put `bytes` at their addresses first, through R0.
fn seeded(bytes: &[(u8, u8)], source: &str) -> String {
    let stores: String = bytes
        .iter()
        .map(|(at, byte)| format!("LDI R0, {byte}\nST R0, {at}\n"))
        .collect();
    format!("{stores}{source}")
}

const MULTIPLY: &str = "        LDI R0, 13      ; multiplicand
        LDI R1, 11      ; multiplier
        LDI R2, 0       ; product
        LDI R3, 8       ; rounds left
loop:   SHR R1          ; the low bit goes to C
        JNC skip
        ADD R2, R0
skip:   SHL R0
        SBI R3, 1
        JNZ loop
        ST R2, 0xFC     ; HEX
        OUT R2
        HLT
";

#[test]
fn the_multiplication_halts_with_143_after_100_cycles() {
    let mut run = Run::new(&assemble(MULTIPLY));
    assert_eq!(run.run(1_000), 100);
    let s = &run.state;
    assert_eq!((s.hex, s.out, s.r[2]), (143, 143, 143));
    // 13 shifted left eight times, 11 shifted right to 0, the count at 0.
    assert_eq!((s.r[0], s.r[1], s.r[3]), (0, 0, 0));
    // The loop touches no RAM.
    assert!(s.ram.iter().all(|&b| b == 0));
    // Other factors: the product's low byte.
    let other = MULTIPLY
        .replace("LDI R0, 13", "LDI R0, 200")
        .replace("LDI R1, 11", "LDI R1, 3");
    assert_eq!(halted(&other).hex, (600 % 256) as u8);
}

#[test]
fn the_sum_through_a_pointer_adds_the_eight_bytes() {
    let table: Vec<(u8, u8)> = (0..8).zip([1, 2, 3, 4, 5, 6, 7, 200]).collect();
    let source = "LDI R0, 0\nLDI R1, 0\nloop: LDR R2, [R1]\nADD R0, R2\nADI R1, 1\nCPI R1, 8\nJNZ loop\nOUT R0\nHLT";
    let s = halted(&seeded(&table, source));
    // 228, modulo 256.
    assert_eq!((s.out, s.r[1]), (228, 8));
}

#[test]
fn the_key_loop_shows_the_key_held_on_hex_and_out() {
    let mut run = Run::new(&assemble(
        "loop: LD R0, 0xFF\nST R0, 0xFC\nOUT R0\nJMP loop",
    ));
    run.key = 0x41;
    for _ in 0..8 {
        run.cycle();
    }
    assert_eq!((run.state.hex, run.state.out), (0x41, 0x41));
    run.key = 0x82;
    for _ in 0..8 {
        run.cycle();
    }
    assert_eq!(
        (run.state.hex, run.state.out, run.state.pc),
        (0x82, 0x82, 0)
    );
}

#[test]
fn loads_set_z_from_the_value_and_keep_c_and_stores_change_no_flag() {
    // C from an ADI, then loads: Z follows each value, C stays.
    let s = halted("LDI R0, 255\nADI R0, 1\nLDI R1, 0\nHLT");
    assert_eq!((s.z, s.c, s.r[0], s.r[1]), (true, true, 0, 0));
    let s = halted("LDI R0, 255\nADI R0, 1\nLDI R1, 7\nHLT");
    assert_eq!((s.z, s.c), (false, true));
    // MOV sets Z too.
    let s = halted("LDI R0, 5\nMOV R1, R2\nHLT");
    assert_eq!((s.z, s.r[1]), (true, 0));
    // A store keeps Z and C as they were, whatever it stores.
    let s = halted("LDI R0, 255\nADI R0, 1\nLDI R1, 7\nST R1, 9\nHLT");
    assert_eq!((s.z, s.c, s.ram[9]), (false, true, 7));
    let s = halted("LDI R1, 7\nLDI R0, 0\nST R1, 9\nHLT");
    assert_eq!((s.z, s.ram[9]), (true, 7));
    let s = halted("LDI R0, 4\nLDI R1, 9\nSTR R0, [R1]\nLD R2, 9\nHLT");
    assert_eq!((s.ram[9], s.r[2], s.z), (4, 4, false));
}

#[test]
fn add_and_sub_set_carry_and_no_borrow_each_way() {
    let flags = |source: &str| {
        let s = halted(source);
        (s.r[0], s.z, s.c)
    };
    assert_eq!(
        flags("LDI R0, 200\nLDI R1, 100\nADD R0, R1\nHLT"),
        (44, false, true)
    );
    assert_eq!(
        flags("LDI R0, 20\nLDI R1, 100\nADD R0, R1\nHLT"),
        (120, false, false)
    );
    assert_eq!(
        flags("LDI R0, 128\nLDI R1, 128\nADD R0, R1\nHLT"),
        (0, true, true)
    );
    // No borrow: C when r >= the second operand.
    assert_eq!(
        flags("LDI R0, 5\nLDI R1, 3\nSUB R0, R1\nHLT"),
        (2, false, true)
    );
    assert_eq!(
        flags("LDI R0, 3\nLDI R1, 5\nSUB R0, R1\nHLT"),
        (254, false, false)
    );
    assert_eq!(
        flags("LDI R0, 5\nLDI R1, 5\nSUB R0, R1\nHLT"),
        (0, true, true)
    );
    assert_eq!(flags("LDI R0, 250\nADI R0, 10\nHLT"), (4, false, true));
    assert_eq!(flags("LDI R0, 3\nSBI R0, 4\nHLT"), (255, false, false));
    assert_eq!(flags("LDI R0, 4\nSBI R0, 4\nHLT"), (0, true, true));
}

#[test]
fn cmp_and_cpi_set_the_flags_of_a_subtraction_and_write_nothing() {
    let s = halted("LDI R0, 7\nLDI R1, 7\nCMP R0, R1\nHLT");
    assert_eq!((s.r[0], s.z, s.c), (7, true, true));
    let s = halted("LDI R0, 6\nCPI R0, 7\nHLT");
    assert_eq!((s.r[0], s.z, s.c), (6, false, false));
    let s = halted("LDI R0, 8\nCPI R0, 7\nHLT");
    assert_eq!((s.r[0], s.z, s.c), (8, false, true));
    // CMP r, r: equal to itself, no borrow.
    let s = halted("LDI R2, 200\nCMP R2, R2\nHLT");
    assert_eq!((s.z, s.c), (true, true));
    // After CPI r, n, JNC jumps exactly when r < n.
    let below = "LDI R0, 3\nCPI R0, 4\nJNC yes\nHLT\nyes: LDI R1, 1\nHLT";
    assert_eq!(halted(below).r[1], 1);
    assert_eq!(halted(&below.replace("LDI R0, 3", "LDI R0, 4")).r[1], 0);
}

#[test]
fn the_logic_operations_set_z_and_keep_c() {
    let base = "LDI R0, 255\nADI R0, 1\n"; // C = 1
    let s = halted(&format!(
        "{base}LDI R0, 0b1100\nLDI R1, 0b1010\nAND R0, R1\nHLT"
    ));
    assert_eq!((s.r[0], s.z, s.c), (0b1000, false, true));
    let s = halted(&format!(
        "{base}LDI R0, 0b1100\nLDI R1, 0b1010\nOR R0, R1\nHLT"
    ));
    assert_eq!(s.r[0], 0b1110);
    let s = halted(&format!(
        "{base}LDI R0, 0b1100\nLDI R1, 0b1100\nXOR R0, R1\nHLT"
    ));
    assert_eq!((s.r[0], s.z, s.c), (0, true, true));
    let s = halted(&format!("{base}LDI R0, 0xF0\nANI R0, 0x0F\nHLT"));
    assert_eq!((s.r[0], s.z, s.c), (0, true, true));
}

#[test]
fn a_shift_moves_one_bit_and_puts_the_bit_it_drops_in_c() {
    let s = halted("LDI R3, 0b10000001\nSHL R3\nHLT");
    assert_eq!((s.r[3], s.c, s.z), (0b10, true, false));
    let s = halted("LDI R3, 0b10000001\nSHR R3\nHLT");
    assert_eq!((s.r[3], s.c, s.z), (0b1000000, true, false));
    let s = halted("LDI R3, 0b10000000\nSHL R3\nHLT");
    assert_eq!((s.r[3], s.c, s.z), (0, true, true));
    // A 0 comes in whatever C held.
    let s = halted("LDI R0, 255\nADI R0, 1\nLDI R3, 2\nSHR R3\nHLT");
    assert_eq!((s.r[3], s.c), (1, false));
}

#[test]
fn two_operands_from_one_register_read_its_value_from_before() {
    assert_eq!(halted("LDI R1, 21\nADD R1, R1\nHLT").r[1], 42);
    // LDR R1, [R1] loads the byte R1 pointed at.
    let s = halted(&seeded(&[(5, 99)], "LDI R1, 5\nLDR R1, [R1]\nHLT"));
    assert_eq!(s.r[1], 99);
    // STR R2, [R2] stores the pointer at itself.
    assert_eq!(halted("LDI R2, 7\nSTR R2, [R2]\nHLT").ram[7], 7);
}

#[test]
fn loads_and_stores_through_a_register_reach_the_devices() {
    let s = halted_with(
        "LDI R1, 0xFF\nLDR R0, [R1]\nLDI R2, 0xFC\nSTR R0, [R2]\nHLT",
        0x83,
    );
    assert_eq!((s.r[0], s.hex), (0x83, 0x83));
    // The screen byte at SPTR, set by an earlier store.
    let s = halted(
        "LDI R0, 3\nST R0, 0xFE\nLDI R1, 0xFD\nLDI R2, 0x81\nSTR R2, [R1]\nLDR R3, [R1]\nHLT",
    );
    assert_eq!((s.screen[3], s.r[3]), (0x81, 0x81));
    // KEY ignores a store; reserved devices read 0 and keep nothing; nothing reaches the RAM there.
    let s = halted_with(
        "LDI R0, 9\nST R0, 0xFF\nST R0, 0xF0\nLD R1, 0xF0\nLD R2, 0xFF\nHLT",
        0,
    );
    assert_eq!((s.r[1], s.r[2]), (0, 0));
    assert!(s.ram[0xF0..].iter().all(|&b| b == 0));
}

#[test]
fn every_jump_condition_is_taken_and_not() {
    // Each: flags set up, the jump, then R1 says whether it was taken.
    let cases = [
        ("LDI R0, 1", "JMP", true),
        ("LDI R0, 0", "JZ", true),
        ("LDI R0, 1", "JZ", false),
        ("LDI R0, 1", "JNZ", true),
        ("LDI R0, 0", "JNZ", false),
        ("LDI R0, 255\nADI R0, 1", "JC", true),
        ("LDI R0, 1\nADI R0, 1", "JC", false),
        ("LDI R0, 1\nADI R0, 1", "JNC", true),
        ("LDI R0, 255\nADI R0, 1", "JNC", false),
    ];
    for (setup, jump, taken) in cases {
        let s = halted(&format!("{setup}\n{jump} yes\nHLT\nyes: LDI R1, 1\nHLT"));
        assert_eq!(s.r[1] == 1, taken, "{setup} {jump}");
    }
    // Z and C are 0 after reset, though every register is 0: a JNZ and a JNC that come first are taken.
    assert_eq!(after(&[0xB202, 0xF000, 0x1401, 0xF000], 6).r[1], 1);
    assert_eq!(after(&[0xB402, 0xF000, 0x1401, 0xF000], 6).r[1], 1);
}

#[test]
fn call_and_ret_keep_the_registers_and_flags_and_nest() {
    let source = "LDI R0, 5\nCALL twice\nCALL twice\nOUT R0\nHLT\ntwice: ADD R0, R0\nRET";
    let s = halted(source);
    assert_eq!((s.out, s.sp), (20, 0));
    assert_eq!(&s.stack[..1], &[3]);
    // A routine that calls another.
    let s = halted("CALL a\nHLT\na: CALL b\nRET\nb: LDI R3, 9\nRET");
    assert_eq!((s.r[3], s.sp, s.pc), (9, 0, 2));
    // Flags pass through: a CPI's Z survives RET.
    let s = halted("LDI R0, 4\nCALL f\nJZ yes\nHLT\nyes: LDI R1, 1\nHLT\nf: CPI R0, 4\nRET");
    assert_eq!(s.r[1], 1);
}

#[test]
fn the_stack_wraps_and_nothing_checks_it() {
    // A RET with nothing stored: SP to 15, PC to STACK[15], 0 after reset.
    let s = after(&[0xD000], 2);
    assert_eq!((s.sp, s.pc), (15, 0));
    // here: CALL here, sixteen times: every byte holds 1, SP back at 0.
    let s = after(&[0xC000], 32);
    assert_eq!((s.sp, s.stack), (0, [1; 16]));
}

#[test]
fn a_word_runs_as_the_assemblers_whatever_its_ignored_bits_hold() {
    // Pairs: the assembler's word, and one with only ignored bits set, from the page's list.
    let pairs = [
        (0x1C08, 0x1F08), // LDI ignores s
        (0x4600, 0x46FF), // LDR ignores n: R2 points at 5, which holds 0x66; n would read KEY, 0x21
        (0x5900, 0x59FF), // STR ignores n
        (0x6807, 0x6BF7), // SHL ignores s and bits 7-4
        (0x6801, 0x68F1), // a register operation ignores bits 7-4
        (0xC009, 0xCF09), // CALL ignores bits 11-8
        (0xE800, 0xEBFF), // OUT ignores s and n
        (0xD000, 0xDFFF), // RET
        (0x0000, 0x0FFF), // NOP
    ];
    // RAM and registers set up so each instruction has something to work on: RAM[3] = 0x55, RAM[5] = 0x66,
    // R0 to R3 = 7, 3, 5, 2; then the word, then HLT at 9.
    let run = |word: u16| {
        let program = [
            0x1055, 0x3003, 0x1066, 0x3005, 0x1007, 0x1403, 0x1805, 0x1C02, word, 0xF000,
        ];
        let mut run = Run::new(&program);
        run.key = 0x21;
        run.run(100);
        run.state.clone()
    };
    for (written, other) in pairs {
        let (a, b) = (run(written), run(other));
        assert_eq!(
            (a.r, a.z, a.c, a.out, a.sp, &a.stack, &a.ram),
            (b.r, b.z, b.c, b.out, b.sp, &b.stack, &b.ram),
            "{other:04X}"
        );
    }
    // Reserved: a register operation 9 to 15, a jump with condition 5 to 15, both as NOP, with Z and C clear
    // and with both set (LDI R0, 255; ADI R0, 1 gives 0 and a carry).
    for prefix in [&[][..], &[0x10FF, 0x7001]] {
        let run = |word: u16| {
            let mut rom = vec![0x1C02];
            rom.extend(prefix);
            rom.extend([word, 0xF000]);
            let mut run = Run::new(&rom);
            run.run(100);
            run.state.clone()
        };
        for word in [0x6F09, 0x600F, 0xB5FF, 0xBF00, 0xB510, 0xB810] {
            let (a, b) = (run(0x0000), run(word));
            assert_eq!(
                (a.z, a.c),
                (!prefix.is_empty(), !prefix.is_empty()),
                "the flags the prefix leaves"
            );
            assert_eq!(
                (a.r, a.z, a.c, a.pc),
                (b.r, b.z, b.c, b.pc),
                "{word:04X} after {prefix:04X?}"
            );
        }
    }
}

#[test]
fn a_halted_cpu_keeps_everything() {
    let mut run = Run::new(&assemble("LDI R0, 3\nST R0, 0xFC\nHLT\nLDI R0, 9"));
    run.run(100);
    let halted = run.state.clone();
    for _ in 0..10 {
        run.cycle();
    }
    assert_eq!(run.state, halted);
    assert!(!halted.t);
}

#[test]
fn every_pair_of_registers_reads_and_writes_as_its_fields_say() {
    // R0 to R3 hold 1, 2, 4, 8, and RAM[k] holds 0x10 + k: then MOV, ADD, CMP, LDR and STR on the pair (r, s),
    // r = s included. Each register is r once in four and s once in four.
    for r in 0..4 {
        for s in 0..4 {
            let source = format!(
                "LDI R0, 1\nLDI R1, 2\nLDI R2, 4\nLDI R3, 8\nADD R{r}, R{s}\nCMP R{r}, R{s}\nMOV R{r}, R{s}\nSTR R{r}, [R{s}]\nLDR R{r}, [R{s}]\nOUT R{r}\nHLT"
            );
            let table: Vec<(u8, u8)> = (0..16).map(|k| (k, 0x10 + k)).collect();
            let state = halted(&seeded(&table, &source));
            // MOV left R{r} = R{s}'s value, v; STR wrote v at v; LDR read it back.
            let v = [1u8, 2, 4, 8][s] * if r == s { 2 } else { 1 };
            assert_eq!(
                (state.out, state.ram[usize::from(v)]),
                (v, v),
                "r = {r}, s = {s}"
            );
        }
    }
}

#[test]
fn each_register_points_at_ram_and_at_every_device() {
    for p in 0..4 {
        let q = (p + 1) % 4;
        // R{p} points; R{q} carries the value.
        let source = format!(
            "LDI R{p}, 0xFE\nLDI R{q}, 9\nSTR R{q}, [R{p}]\nLDI R{p}, 0xFD\nLDI R{q}, 0x81\nSTR R{q}, [R{p}]\nLDI R{p}, 0xFC\nLDI R{q}, 0x5A\nSTR R{q}, [R{p}]\nLDI R{p}, 0xFF\nLDR R{q}, [R{p}]\nOUT R{q}\nLDI R{p}, 0x30\nSTR R{q}, [R{p}]\nLDI R{p}, 0xFD\nLDR R{q}, [R{p}]\nHLT"
        );
        let state = halted_with(&source, 0x42);
        assert_eq!(
            (
                state.sptr,
                state.screen[9],
                state.hex,
                state.out,
                state.ram[0x30],
                state.r[q]
            ),
            (9, 0x81, 0x5A, 0x42, 0x42, 0x81),
            "R{p}"
        );
    }
}

#[test]
fn routines_nest_sixteen_deep_and_the_seventeenth_writes_over_the_oldest() {
    let nest = |depth: usize| {
        let mut source = String::from("CALL f0\nOUT R0\nHLT\n");
        for i in 0..depth - 1 {
            source += &format!("f{i}: CALL f{}\nRET\n", i + 1);
        }
        source + &format!("f{}: ADI R0, 1\nRET\n", depth - 1)
    };
    let state = halted(&nest(16));
    assert_eq!((state.out, state.sp), (1, 0));
    assert_eq!(state.stack[..3], [1, 4, 6]);
    // Seventeen: the innermost call stores over the return to the top, so the program never gets back there.
    let mut run = Run::new(&assemble(&nest(17)));
    run.run(3_000);
    assert!(!run.state.h);
}

#[test]
fn a_call_at_the_last_address_stores_0_and_a_call_to_itself_stores_the_address_after_it() {
    let mut rom = vec![0u16; 256];
    rom[0] = 0xB0FF; // JMP 255
    rom[255] = 0xC010; // CALL 16
    rom[16] = 0xF000;
    let mut run = Run::new(&rom);
    run.run(100);
    assert_eq!((run.state.stack[0], run.state.sp, run.state.pc), (0, 1, 17));
    let mut run = Run::new(&assemble("NOP\nNOP\nhere: CALL here"));
    run.run(200);
    assert_eq!(run.state.stack, [3; 16]);
}

#[test]
fn random_programs_run_as_specified() {
    // xorshift64: a fixed seed, so every run checks the same programs.
    let mut seed: u64 = 0x2545_F491_4F6C_DD1D;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let (mut calls, mut pointers) = (0, 0);
    for i in 0..200u64 {
        // 256 raw words, reserved encodings and ignored bits included. Operands: any value in even programs;
        // 0x00-0x0F when i % 4 == 1, so stores, loads, jumps and calls meet near the start; 0xF0-0xFF when
        // i % 4 == 3, so the devices are met often. One program in three is mostly register operations and loads
        // and stores through a register, which random opcodes alone would meet one word in six.
        let window = if i % 2 == 0 { 0xFFFF } else { 0xFF0F };
        let io = if i % 4 == 3 { 0x00F0 } else { 0 };
        let program: Vec<u16> = (0..256)
            .map(|_| {
                let mut word = (next() as u16 & window) | io;
                // Three HLTs in four become opcode 0, NOP with its other bits set, so programs run longer.
                if word >> 12 == 0xF && next() % 4 != 0 {
                    word &= 0x0FFF;
                }
                match (i % 3, next() % 4) {
                    (0, 0) => 0x4000 | word & 0x1FFF,
                    (0, 1 | 2) => 0x6000 | word & 0x0FFF,
                    _ => word,
                }
            })
            .collect();
        let mut run = Run::new(&program);
        for cycle in 1..=128usize {
            run.key = ((cycle as u64 / 3 + i).wrapping_mul(0x9E37_79B9) >> 8) as u8;
            run.cycle();
            // Counted as executed: IR is loaded and the next cycle executes it.
            if run.state.t && !run.state.h {
                match run.state.ir >> 12 {
                    0xC => calls += 1,
                    0x4 | 0x5 => pointers += 1,
                    _ => {}
                }
            }
        }
    }
    assert!(
        calls > 400 && pointers > 1500,
        "{calls} CALLs, {pointers} LDR and STR executed"
    );
}

/// An example's program ROM: its words, checked to be its source as assembled, in Reference CPU 3's set.
fn shipped(name: &str) -> Vec<u16> {
    let document: Value = serde_json::from_str(&example(name)).expect("valid");
    let rom = document["circuit"]["components"]
        .as_array()
        .expect("components")
        .iter()
        .find(|c| c["id"] == "rom")
        .expect("the program ROM");
    let source = rom["props"]["source"].as_str().expect("its source");
    let words: Vec<u16> = rom["props"]["data"]
        .as_array()
        .expect("its words")
        .iter()
        .map(|w| w.as_u64().expect("a word") as u16)
        .collect();
    assert_eq!(words, assemble(source));
    assert_eq!(rom["props"]["isa"], "cpu3");
    words
}

#[test]
fn multiply_halts_after_100_cycles_with_143_on_hex_and_out() {
    let words = shipped("multiply");
    // The words docs/reference-cpu-3.md lists.
    assert_eq!(
        words,
        [
            0x100D, 0x140B, 0x1800, 0x1C08, 0x6408, 0xB407, 0x6801, 0x6007, 0x8C01, 0xB204, 0x38FC,
            0xE800, 0xF000
        ]
    );
    let mut run = Run::new(&words);
    assert_eq!(run.run(1_000), 100, "50 instructions, two cycles each");
    let s = &run.state;
    assert!(s.h);
    assert_eq!((s.hex, s.out), (143, 143));
    // R0 doubled eight times, so 0; R1 halved to 0; the product; no rounds left.
    assert_eq!(s.r, [0, 0, 143, 0]);
}

#[test]
fn the_shipped_program_is_its_source_as_assembled_and_shows_the_key_held() {
    let words = shipped("reference-cpu-3");
    let mut run = Run::new(&words);
    for key in [0x41, 0x00, 0xE7] {
        run.key = key;
        for _ in 0..16 {
            run.cycle();
        }
        assert_eq!((run.state.hex, run.state.out), (key, key));
    }
    assert!(!run.state.h);
}

// --- The cut CPU on its bench (ADR 0046) ------------------------------------------------

/// `challenges/benches/cpu3.clockyard.json` with `program` in the ROM of its `program` slot, loaded
/// without warnings. The slot's ROM is set to Reference CPU 3's instruction set.
fn bench(program: &[u16]) -> Simulator {
    let path = format!(
        "{}/../../challenges/benches/cpu3.clockyard.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut document: Value = serde_json::from_str(&text).expect("valid project file");
    let slot = document["definitions"]
        .as_array_mut()
        .expect("definitions")
        .iter_mut()
        .find(|d| d["id"] == "program")
        .expect("the program slot");
    let rom = slot["circuit"]["components"]
        .as_array_mut()
        .expect("components")
        .iter_mut()
        .find(|c| c["id"] == "rom")
        .expect("the slot's ROM");
    assert_eq!(
        rom["props"]["isa"], "cpu3",
        "the slot assembles Reference CPU 3"
    );
    rom["props"]["data"] = json!(program);
    let (sim, warnings) =
        Simulator::load(&description(&document.to_string())).expect("valid circuit");
    assert_eq!(warnings, vec![], "the bench loads without warnings");
    sim
}

/// What the bench holds: the CPU's registers and stack inside the `cpu` instance, the bench's LEDs on its
/// outputs, and the memories and device registers on the bench sheet. As on the sheet, each decoder enables
/// one buffer, each bus carries the register its field names, and nothing is unknown but a disabled buffer's
/// own output.
fn read_bench(sim: &Simulator) -> State {
    // Every port reads a known value but a buffer's output: a port of the bus, checked below for its value. (Inside an instance a net's driver is named by the instance alone, so
    // nets are found by their ports.)
    let buses = sim.bus_drivers();
    let buffer = |id: &str| {
        let id = id.strip_prefix("cpu/").unwrap_or(id);
        id.len() == 3 && (id.starts_with("ta") || id.starts_with("tb"))
    };
    let unknown: Vec<_> = sim
        .port_nets()
        .iter()
        .flat_map(|(id, ports)| ports.iter().map(move |(port, &net)| (id, port, net)))
        .filter(|&(id, port, net)| {
            sim.unknown()[net as usize] != 0 && !(buffer(id) && port == "out")
        })
        .map(|(id, port, _)| format!("{id}.{port}"))
        .collect();
    assert!(unknown.is_empty(), "every net is known: {unknown:?}");
    assert_eq!(buses.len(), 2, "two buses");
    let q = |id: &str| value(sim, id, "q");
    let led = |id: &str| value(sim, id, "in");
    let t = q("cpu/t/r") == 1;
    let h = led("halt") == 1;
    assert_eq!(h, q("cpu/h/r") == 1, "the halt pin shows H");
    assert_eq!(led("fetch") == 1, !t && !h, "Fetch = ¬T ∧ ¬H");
    let ir = (q("cpu/irh/r") << 8 | q("cpu/irl/r")) as u16;
    let r: [u8; 4] = std::array::from_fn(|k| q(&format!("cpu/r{k}/r")) as u8);
    // Each bus, read at a buffer's output port, which is the bus's net.
    for ((part, port), decoder, field) in [
        (("cpu/ta0", "out"), "da", ir >> 10 & 3),
        (("cpu/tb0", "out"), "db", ir >> 8 & 3),
    ] {
        let lines: Vec<u32> = (0..4)
            .map(|k| value(sim, &format!("cpu/{decoder}{k}"), "out"))
            .collect();
        let mut one = [0; 4];
        one[usize::from(field)] = 1;
        assert_eq!(lines, one, "{decoder}: one line, for field {field}");
        assert_eq!(
            value(sim, part, port) as u8,
            r[usize::from(field)],
            "the bus at {part}.{port} carries R{field}"
        );
    }
    let bytes = |id: &str| -> Vec<u8> {
        let words = sim
            .memory(id)
            .unwrap_or_else(|| panic!("the bench has {id}"));
        words.iter().map(|&w| w as u8).collect()
    };
    State {
        pc: q("cpu/pcr/r") as u8,
        ir,
        r,
        out: led("out") as u8,
        z: q("cpu/z/r") == 1,
        c: q("cpu/c/r") == 1,
        t,
        h,
        sp: q("cpu/sp/r") as u8,
        stack: bytes("cpu/stack").try_into().expect("16 stack bytes"),
        ram: bytes("ram"),
        sptr: q("sptr/r") as u8,
        hex: q("hex/r") as u8,
        screen: bytes("screen"),
    }
}

/// The program run on the bench and on the model, a cycle at a time, the clock a switch set to 1, then to 0,
/// with the key set while it is low, as a challenge's steps do it. No step reports anything, a bus conflict
/// included.
fn check_bench(program: &[u16], cycles: usize, keys: impl Fn(usize) -> u8) {
    let mut sim = bench(program);
    let mut model = Model::new(program);
    assert_eq!(read_bench(&sim), model.state, "after reset");
    for cycle in 1..=cycles {
        model.key = keys(cycle);
        for (id, value) in [("key", u32::from(model.key)), ("clk", 1), ("clk", 0)] {
            assert_eq!(
                sim.set_input(id, value).expect("a switch"),
                vec![],
                "settles"
            );
        }
        model.cycle();
        assert_eq!(
            read_bench(&sim),
            model.state,
            "after cycle {cycle} of {program:04X?}"
        );
    }
}

#[test]
fn the_cut_cpu_on_its_bench_runs_as_specified() {
    // The examples' programs and the specification's, run to their halt and past it.
    check_bench(&shipped("multiply"), 110, |_| 0);
    check_bench(&shipped("reference-cpu-3"), 60, |cycle| (cycle * 7) as u8);
    for source in [
        &seeded(
            &[
                (0, 1),
                (1, 2),
                (2, 3),
                (3, 4),
                (4, 5),
                (5, 6),
                (6, 7),
                (7, 200),
            ],
            "LDI R0, 0\nLDI R1, 0\nloop: LDR R2, [R1]\nADD R0, R2\nADI R1, 1\nCPI R1, 8\nJNZ loop\nOUT R0\nHLT",
        ),
        "LDI R1, 0xFF\nLDR R0, [R1]\nLDI R2, 0xFC\nSTR R0, [R2]\nLDI R3, 0xFE\nLDI R0, 9\nSTR R0, [R3]\nLDI R2, 0xFD\nLDI R0, 0x81\nSTR R0, [R2]\nLDR R1, [R2]\nOUT R1\nHLT",
        "LDI R0, 5\nCALL twice\nCALL twice\nOUT R0\nHLT\ntwice: ADD R0, R0\nRET",
    ] {
        check_bench(&assemble(source), 250, |_| 0x83);
    }
    // Random words, as `random_programs_run_as_specified` makes them, fewer: a bench cycle is two settles.
    let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for i in 0..40u64 {
        let window = if i % 2 == 0 { 0xFFFF } else { 0xFF0F };
        let io = if i % 4 == 3 { 0x00F0 } else { 0 };
        let program: Vec<u16> = (0..256)
            .map(|_| {
                let mut word = (next() as u16 & window) | io;
                if word >> 12 == 0xF && next() % 4 != 0 {
                    word &= 0x0FFF;
                }
                match (i % 3, next() % 4) {
                    (0, 0) => 0x4000 | word & 0x1FFF,
                    (0, 1 | 2) => 0x6000 | word & 0x0FFF,
                    _ => word,
                }
            })
            .collect();
        let keys =
            move |cycle: usize| ((cycle as u64 / 3 + i).wrapping_mul(0x9E37_79B9) >> 8) as u8;
        check_bench(&program, 128, keys);
    }
}
