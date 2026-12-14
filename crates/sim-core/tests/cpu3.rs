//! Reference CPU 3 (ADR 0045) against its specification, `docs/reference-cpu-3.md`.
//!
//! `Model` (`common/cpu3.rs`) is written from that page, apart from the first two CPUs' models. No
//! circuit exists yet (ADR 0045 step 3), so these tests hold the model to results worked out by hand
//! from the page; step 3 runs the same programs on the circuit too and compares them every cycle.

mod common;

use common::cpu3::{Model, State};

fn assemble(source: &str) -> Vec<u16> {
    asm::cpu3::assemble(source).unwrap_or_else(|e| panic!("{e:?}"))
}

/// The state once `source` has halted, within 10,000 cycles.
fn halted(source: &str) -> State {
    halted_with(source, 0)
}

fn halted_with(source: &str, key: u8) -> State {
    let mut model = Model::new(&assemble(source));
    model.key = key;
    model.run(10_000);
    assert!(model.state.h, "halts");
    model.state
}

/// The state after `cycles` cycles of `words`.
fn after(words: &[u16], cycles: usize) -> State {
    let mut model = Model::new(words);
    for _ in 0..cycles {
        model.cycle();
    }
    model.state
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
    let mut model = Model::new(&assemble(MULTIPLY));
    assert_eq!(model.run(1_000), 100);
    let s = &model.state;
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
    let source = "LDI R0, 0\nLDI R1, 0\nloop: LDR R2, [R1]\nADD R0, R2\nADI R1, 1\nCPI R1, 8\nJNZ loop\nOUT R0\nHLT";
    let mut model = Model::new(&assemble(source));
    model.state.ram[..8].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 200]);
    model.run(10_000);
    // 228, modulo 256.
    assert_eq!(model.state.out, 228);
    assert_eq!(model.state.r[1], 8);
}

#[test]
fn the_key_loop_shows_the_key_held_on_hex_and_out() {
    let mut model = Model::new(&assemble(
        "loop: LD R0, 0xFF\nST R0, 0xFC\nOUT R0\nJMP loop",
    ));
    model.key = 0x41;
    for _ in 0..8 {
        model.cycle();
    }
    assert_eq!((model.state.hex, model.state.out), (0x41, 0x41));
    model.key = 0x82;
    for _ in 0..8 {
        model.cycle();
    }
    assert_eq!(
        (model.state.hex, model.state.out, model.state.pc),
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
    let mut model = Model::new(&assemble("LDI R1, 5\nLDR R1, [R1]\nHLT"));
    model.state.ram[5] = 99;
    model.run(100);
    assert_eq!(model.state.r[1], 99);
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
        (0xC005, 0xCF05), // CALL ignores bits 11-8
        (0xE800, 0xEBFF), // OUT ignores s and n
        (0xD000, 0xDFFF), // RET
        (0x0000, 0x0FFF), // NOP
    ];
    // Registers and RAM seeded so each instruction has something to work on.
    let run = |word: u16| {
        let mut model = Model::new(&[0x1007, 0x1403, 0x1805, 0x1C02, word, 0xF000]);
        model.state.ram[3] = 0x55;
        model.state.ram[5] = 0x66;
        model.key = 0x21;
        model.run(100);
        model.state
    };
    for (written, other) in pairs {
        let (a, b) = (run(written), run(other));
        assert_eq!(
            (a.r, a.z, a.c, a.out, a.sp, &a.stack, &a.ram),
            (b.r, b.z, b.c, b.out, b.sp, &b.stack, &b.ram),
            "{other:04X}"
        );
    }
    // Reserved: a register operation 9 to 15, a jump with condition 5 to 15, both as NOP.
    for word in [0x6F09, 0x600F, 0xB5FF, 0xBF00] {
        let (a, b) = (run(0x0000), run(word));
        assert_eq!((a.r, a.z, a.c, a.pc), (b.r, b.z, b.c, b.pc), "{word:04X}");
    }
}

#[test]
fn a_halted_cpu_keeps_everything() {
    let mut model = Model::new(&assemble("LDI R0, 3\nST R0, 0xFC\nHLT\nLDI R0, 9"));
    model.run(100);
    let halted = model.state.clone();
    for _ in 0..10 {
        model.cycle();
    }
    assert_eq!(model.state, halted);
    assert!(!halted.t);
}
