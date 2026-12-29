//! Reference CPU 4 (ADR 0049) against its specification, `docs/reference-cpu-4.md`.
//!
//! `Model` (`common/cpu4.rs`) is written from that page. No circuit exists yet (ADR 0049 step 4), so
//! these tests hold the model to results worked out by hand from the page; step 4 runs the same
//! programs on the circuit too and compares them every cycle.

mod common;

use common::cpu4::{Model, State};

fn assemble(source: &str) -> Vec<u16> {
    asm::cpu4::assemble(source).unwrap_or_else(|e| panic!("{source} assembles: {e:?}"))
}

/// The state once `source` has halted, within 10,000 cycles.
fn halted(source: &str) -> State {
    halted_with(source, 0)
}

fn halted_with(source: &str, key: u8) -> State {
    let mut model = Model::new(&assemble(source));
    model.key = key;
    model.run(10_000);
    assert!(model.state.h, "{source} halts");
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

/// Source that puts `value` in register `r`.
fn load(r: usize, value: u16) -> String {
    format!("LDI R{r}, {}\nLDH R{r}, {}\n", value & 0xFF, value >> 8)
}

/// `Z`, `C` and `R0` after `op` with `R0` and `R1` as given. The loads leave C at 0.
fn flags(a: u16, b: u16, op: &str) -> (bool, bool, u16) {
    let s = halted(&format!("{}{}{op}\nHLT", load(0, a), load(1, b)));
    (s.z, s.c, s.r[0])
}

const MULTIPLY: &str = "        LDI R0, 0xC8    ; multiplicand 456: low byte
        LDH R0, 0x01    ;   high byte
        LDI R1, 123     ; multiplier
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
fn the_multiplication_halts_with_56088_after_108_cycles() {
    let mut model = Model::new(&assemble(MULTIPLY));
    let mut products = vec![0];
    while !model.state.h {
        model.cycle();
        if products.last() != Some(&model.state.r[2]) {
            products.push(model.state.r[2]);
        }
    }
    assert_eq!(products, [0, 456, 1368, 5016, 12312, 26904, 56088]);
    let mut model = Model::new(&assemble(MULTIPLY));
    assert_eq!(model.run(1_000), 108);
    let s = &model.state;
    assert_eq!((s.hex, s.out), (0xDB18, 0xDB18));
    // 456 shifted left eight times, modulo 65,536; the multiplier and the count at 0.
    assert_eq!((s.r[0], s.r[1], s.r[3]), (0xC800, 0, 0));
    assert!(s.ram.iter().all(|&word| word == 0));
}

#[test]
fn the_sum_through_a_pointer_adds_the_eight_words_at_0x0100() {
    let source = "LDI R0, 0\nLDI R1, 0\nLDH R1, 1\nLDI R3, 8\nloop: LDR R2, [R1]\nADD R0, R2\nADI R1, 1\nSBI R3, 1\nJNZ loop\nOUT R0\nHLT";
    let mut model = Model::new(&assemble(source));
    model.state.ram[0x100..0x108].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 65_000]);
    model.run(10_000);
    assert_eq!((model.state.out, model.state.r[1]), (65_028, 0x108));
}

#[test]
fn the_key_loop_shows_the_key_held_on_hex_and_out() {
    let words =
        assemble("LDI R1, 0xFF\nLDI R2, 0xFC\nloop: LDR R0, [R1]\nSTR R0, [R2]\nOUT R0\nJMP loop");
    let mut model = Model::new(&words);
    for (key, cycles) in [(0x41, 12), (0x82, 8)] {
        model.key = key;
        for _ in 0..cycles {
            model.cycle();
        }
        let shown = (model.state.hex, model.state.out, model.state.pc);
        assert_eq!(shown, (key.into(), key.into(), 2));
    }
}

#[test]
fn ldi_clears_the_high_byte_and_ldh_keeps_the_low_one_on_each_register() {
    for r in 0..4 {
        let s = halted(&format!("{}HLT", load(r, 0xABCD)));
        let mut expected = [0; 4];
        expected[r] = 0xABCD;
        assert_eq!(s.r, expected);
        let s = halted(&format!("{}LDI R{r}, 5\nHLT", load(r, 0xABCD)));
        assert_eq!(s.r[r], 5);
    }
    // Z is the whole register's: a high byte of 0 over a low byte that is not, and the reverse.
    assert!(!halted("LDI R0, 5\nLDH R0, 0\nHLT").z);
    assert!(!halted("LDI R0, 0\nLDH R0, 5\nHLT").z);
    assert!(halted("LDI R0, 0\nLDH R0, 0\nHLT").z);
    // C is kept, here set by a CMP of equals.
    let s = halted("CMP R1, R1\nLDI R0, 5\nLDH R0, 1\nHLT");
    assert_eq!((s.z, s.c, s.r[0]), (false, true, 0x105));
}

#[test]
fn add_and_sub_carry_across_bit_8_and_out_of_bit_15() {
    assert_eq!(flags(0x00FF, 1, "ADD R0, R1"), (false, false, 0x0100));
    assert_eq!(flags(0xFFFF, 1, "ADD R0, R1"), (true, true, 0));
    assert_eq!(flags(0x8000, 0x8001, "ADD R0, R1"), (false, true, 1));
    assert_eq!(flags(0xFFFE, 1, "ADD R0, R1"), (false, false, 0xFFFF));
    assert_eq!(flags(0x01C8, 0, "ADI R0, 200"), (false, false, 0x0290));
    assert_eq!(flags(0xFFFF, 0, "ADI R0, 1"), (true, true, 0));
    assert_eq!(flags(0x0100, 1, "SUB R0, R1"), (false, true, 0x00FF));
    assert_eq!(flags(0, 1, "SUB R0, R1"), (false, false, 0xFFFF));
    assert_eq!(flags(0x1234, 0x1234, "SUB R0, R1"), (true, true, 0));
    assert_eq!(flags(0x0100, 0, "SBI R0, 1"), (false, true, 0x00FF));
    assert_eq!(flags(0, 0, "SBI R0, 255"), (false, false, 0xFF01));
    // Zero in one byte only is not zero.
    assert_eq!(flags(0x00FF, 0x0001, "ADD R0, R1"), (false, false, 0x0100));
    assert_eq!(flags(0x0101, 0x0100, "SUB R0, R1"), (false, true, 0x0001));
}

#[test]
fn cmp_and_cpi_compare_the_whole_register_and_write_nothing() {
    assert_eq!(flags(0x0200, 0x01FF, "CMP R0, R1"), (false, true, 0x0200));
    assert_eq!(flags(0x01FF, 0x0200, "CMP R0, R1"), (false, false, 0x01FF));
    assert_eq!(flags(0xABCD, 0xABCD, "CMP R0, R1"), (true, true, 0xABCD));
    // Same low byte, another high one: not equal.
    assert_eq!(flags(0x0105, 0, "CPI R0, 5"), (false, true, 0x0105));
    assert_eq!(flags(5, 0, "CPI R0, 5"), (true, true, 5));
    assert_eq!(flags(4, 0, "CPI R0, 5"), (false, false, 4));
}

#[test]
fn the_logic_operations_work_on_sixteen_bits_and_keep_c() {
    assert_eq!(flags(0xF0F0, 0xFF00, "AND R0, R1"), (false, false, 0xF000));
    assert_eq!(flags(0xF0F0, 0x0F0F, "AND R0, R1"), (true, false, 0));
    assert_eq!(flags(0xF0F0, 0x0F00, "OR R0, R1"), (false, false, 0xFFF0));
    assert_eq!(flags(0xF0F0, 0xFFFF, "XOR R0, R1"), (false, false, 0x0F0F));
    assert_eq!(flags(0xF0F0, 0xF0F0, "XOR R0, R1"), (true, false, 0));
    assert_eq!(flags(1, 0x0200, "MOV R0, R1"), (false, false, 0x0200));
    // ANI clears the high byte, whatever n is.
    assert_eq!(flags(0xFFFF, 0, "ANI R0, 0xF0"), (false, false, 0x00F0));
    assert_eq!(flags(0xFF00, 0, "ANI R0, 0xFF"), (true, false, 0));
    // C set by a CMP of equals is still set after each.
    for op in ["AND", "OR", "XOR", "MOV"] {
        assert!(halted(&format!("CMP R0, R0\n{op} R0, R1\nHLT")).c, "{op}");
    }
    assert!(halted("CMP R0, R0\nANI R0, 1\nHLT").c);
}

#[test]
fn a_shift_moves_one_bit_across_the_bytes_and_puts_the_bit_it_drops_in_c() {
    assert_eq!(flags(0x0080, 0, "SHL R0"), (false, false, 0x0100));
    assert_eq!(flags(0x8000, 0, "SHL R0"), (true, true, 0));
    assert_eq!(flags(0xC001, 0, "SHL R0"), (false, true, 0x8002));
    assert_eq!(flags(0x0100, 0, "SHR R0"), (false, false, 0x0080));
    assert_eq!(flags(0x0001, 0, "SHR R0"), (true, true, 0));
    assert_eq!(flags(0x8001, 0, "SHR R0"), (false, true, 0x4000));
}

#[test]
fn two_operands_from_one_register_read_its_value_from_before() {
    assert_eq!(flags(0x9001, 0, "ADD R0, R0"), (false, true, 0x2002));
    let mut model = Model::new(&assemble(&format!("{}LDR R1, [R1]\nHLT", load(1, 0x1234))));
    model.state.ram[0x1234] = 0xBEEF;
    model.run(100);
    assert_eq!(model.state.r[1], 0xBEEF);
    let s = halted(&format!("{}STR R1, [R1]\nHLT", load(1, 0x1234)));
    assert_eq!(s.ram[0x1234], 0x1234);
}

#[test]
fn every_pair_of_registers_reads_and_writes_as_its_fields_say() {
    let values = [0x1111, 0x2222, 0x4444, 0x8000];
    let loads: String = (0..4).map(|r| load(r, values[r])).collect();
    for r in 0..4 {
        for s in 0..4 {
            let state = halted(&format!("{loads}ADD R{r}, R{s}\nOUT R{r}\nHLT"));
            let mut expected = values;
            expected[r] = values[r].wrapping_add(values[s]);
            assert_eq!((state.r, state.out), (expected, expected[r]), "{r}, {s}");
        }
    }
}

#[test]
fn ram_is_every_address_but_the_devices() {
    // Each side of the devices, the ends, and each device's low byte under each bit of the high byte.
    let mut addresses = vec![0x0000, 0x00EF, 0x0100, 0x01FC, 0xFFFF];
    for low in 0xF0..=0xFF {
        addresses.extend((8..16).map(|bit| 1 << bit | low));
    }
    for at in addresses {
        let source = format!(
            "{}{}STR R0, [R1]\nLDR R2, [R1]\nHLT",
            load(0, 0xBEEF),
            load(1, at)
        );
        let s = halted_with(&source, 0x41);
        assert_eq!(
            (s.r[2], s.ram[usize::from(at)]),
            (0xBEEF, 0xBEEF),
            "{at:04X}"
        );
        assert_eq!((s.hex, s.sptr), (0, 0), "{at:04X}");
        assert!(s.screen.iter().all(|&b| b == 0), "{at:04X}");
        let written = s.ram.iter().filter(|&&word| word != 0).count();
        assert_eq!(written, 1, "{at:04X}");
    }
    // LD and ST reach the first RAM.
    let s = halted(&format!("{}ST R0, 0xEF\nLD R2, 0xEF\nHLT", load(0, 0xBEEF)));
    assert_eq!((s.r[2], s.ram[0xEF]), (0xBEEF, 0xBEEF));
}

#[test]
fn devices_keep_their_width_and_never_reach_the_ram() {
    // Address, what 0xBEEF stored there reads back as with key 0x41 held.
    let mut devices = vec![(0xFF, 0x41), (0xFE, 0xEF), (0xFD, 0xEF), (0xFC, 0xBEEF)];
    devices.extend((0xF0..=0xFB).map(|at| (at, 0)));
    for (at, read) in devices {
        for (store, back) in [
            (format!("ST R0, {at}"), format!("LD R2, {at}")),
            ("STR R0, [R1]".to_string(), "LDR R2, [R1]".to_string()),
        ] {
            let s = halted_with(
                &format!("{}LDI R1, {at}\n{store}\n{back}\nHLT", load(0, 0xBEEF)),
                0x41,
            );
            assert_eq!(s.r[2], read, "{store} at {at:02X}");
            assert_eq!(s.z, read == 0);
            assert!(s.ram.iter().all(|&word| word == 0), "{at:02X}");
            assert_eq!(s.hex, if at == 0xFC { 0xBEEF } else { 0 });
            assert_eq!(s.sptr, if at == 0xFE { 0xEF } else { 0 });
            assert_eq!(s.screen[0], if at == 0xFD { 0xEF } else { 0 });
        }
    }
    // SDATA is the byte SPTR points at, stored and loaded: 9 at 7, then 0 at 8.
    let s = halted(
        "LDI R0, 7\nST R0, 0xFE\nLDI R1, 9\nST R1, 0xFD\nLD R2, 0xFD\nADI R0, 1\nST R0, 0xFE\nLDI R3, 1\nLD R3, 0xFD\nHLT",
    );
    assert_eq!((s.sptr, s.screen[7], s.r[2], s.r[3]), (8, 9, 9, 0));
}

#[test]
fn loads_set_z_from_all_sixteen_bits_and_keep_c() {
    for load_it in ["LD R2, 9", "LDR R2, [R1]"] {
        for (value, z) in [(0x0100, false), (0x0001, false), (0, true)] {
            let s = halted(&format!(
                "{}ST R0, 9\nLDI R1, 9\nCMP R0, R0\n{load_it}\nHLT",
                load(0, value)
            ));
            assert_eq!((s.r[2], s.z, s.c), (value, z, true), "{load_it}");
            // And with C at 0.
            let s = halted(&format!(
                "{}ST R0, 9\nLDI R1, 9\nCPI R1, 10\n{load_it}\nHLT",
                load(0, value)
            ));
            assert_eq!((s.r[2], s.z, s.c), (value, z, false), "{load_it}");
        }
    }
}

#[test]
fn the_immediate_instructions_use_the_register_r_names() {
    let values = [0x1111, 0x2222, 0x4444, 0x8008];
    let loads: String = (0..4).map(|r| load(r, values[r])).collect();
    for r in 0..4 {
        for (name, result) in [
            ("ADI", values[r] + 8),
            ("SBI", values[r] - 8),
            ("ANI", values[r] & 8),
        ] {
            let s = halted(&format!("{loads}{name} R{r}, 8\nHLT"));
            let mut expected = values;
            expected[r] = result;
            assert_eq!(s.r, expected, "{name} R{r}");
        }
        // Only R{r} holds 5, so a CPI of another register is not equal.
        let s = halted(&format!("{loads}LDI R{r}, 5\nCPI R{r}, 5\nHLT"));
        assert!(s.z && s.c, "CPI R{r}");
    }
}

#[test]
fn stores_and_out_change_no_flag() {
    let s = halted("CMP R0, R0\nST R0, 9\nSTR R0, [R1]\nOUT R0\nHLT");
    assert!(s.z && s.c);
    let s = halted("LDI R0, 1\nCPI R0, 2\nST R0, 9\nSTR R0, [R1]\nOUT R0\nHLT");
    assert!(!s.z && !s.c);
}

#[test]
fn every_jump_condition_is_taken_and_not() {
    // Setup leaves Z and C as named; R3 is 1 when the jump was not taken.
    let setups = [
        ("CMP R0, R0", true, true),
        ("LDI R0, 2\nCPI R0, 1", false, true),
        ("LDI R0, 1\nCPI R0, 2", false, false),
        ("LDI R0, 0", true, false),
    ];
    for (setup, z, c) in setups {
        for (jump, taken) in [
            ("JMP", true),
            ("JZ", z),
            ("JNZ", !z),
            ("JC", c),
            ("JNC", !c),
        ] {
            let s = halted(&format!("{setup}\n{jump} end\nLDI R3, 1\nend: HLT"));
            assert_eq!(s.r[3], u16::from(!taken), "{setup}; {jump}");
            // A jump keeps both flags; when it is not taken, the LDI after it sets Z.
            assert_eq!((s.z, s.c), (taken && z, c), "{setup}; {jump}");
        }
    }
    // Before any instruction has set Z, JNZ is taken.
    assert_eq!(halted("JNZ end\nLDI R3, 1\nend: HLT").r[3], 0);
}

#[test]
fn call_and_ret_keep_the_registers_and_flags_and_wrap() {
    let s = halted(&format!(
        "{}CMP R0, R0\nCALL f\nLDI R1, 7\nHLT\nf: CALL g\nRET\ng: OUT R0\nRET",
        load(0, 0xBEEF)
    ));
    assert_eq!((s.r[0], s.out, s.r[1], s.sp), (0xBEEF, 0xBEEF, 7, 0));
    assert!(s.c && !s.z);
    assert_eq!(s.stack[..3], [4, 7, 0]);
    // A RET with nothing stored: SP goes to 15, and STACK[15] is 0.
    let s = after(&assemble("RET"), 2);
    assert_eq!((s.sp, s.pc), (15, 0));
    // Seventeen calls: the last writes over the first entry.
    let s = after(&assemble("NOP\nhere: CALL here"), 2 + 2 * 17);
    assert_eq!((s.sp, s.stack), (1, [2; 16]));
    // A CALL at 255 stores 0.
    let mut words = vec![0xB0FF];
    words.resize(255, 0);
    words.push(0xC010);
    let s = after(&words, 4);
    assert_eq!((s.pc, s.stack[0], s.sp), (0x10, 0, 1));
}

/// A word that does nothing leaves only the fetch's effect.
#[test]
fn reserved_words_do_nothing() {
    let setup = format!("{}CMP R1, R1\n", load(1, 0xBEEF));
    let first = assemble(&setup);
    let run = |word: u16| {
        let mut words = first.clone();
        words.push(word);
        let mut s = after(&words, 2 * words.len());
        assert_eq!(s.ir, word);
        s.ir = 0;
        s
    };
    let nop = run(0);
    for op in 2..16 {
        assert_eq!(run(op), nop, "0x0, op {op}");
        assert_eq!(run(0x0FF0 | op), nop, "0x0, op {op}, ignored bits set");
    }
    for op in 9..16 {
        assert_eq!(run(0x6500 | op), nop, "0x6, op {op}");
    }
    for cond in 5..16 {
        assert_eq!(run(0xB0C8 | cond << 8), nop, "0xB, cond {cond}");
    }
    assert_eq!(run(0x0FF0), nop, "NOP with ignored bits set");
}

#[test]
fn a_word_runs_as_the_assemblers_whatever_its_ignored_bits_hold() {
    // Registers that tell r, s and the flags apart; R3 a RAM address, so loads and stores show.
    let setup = assemble(&format!(
        "{}{}{}{}CMP R0, R0\nCALL next\nnext: NOP",
        load(0, 0x8001),
        load(1, 0x0102),
        load(2, 0x7FFF),
        load(3, 0x0300)
    ));
    let run = |word: u16| {
        let mut words = setup.clone();
        words.push(word);
        let mut s = after(&words, 2 * words.len());
        s.ir = 0;
        s
    };
    // The assembler's own words are the reference, one run for each.
    let mut plain = std::collections::BTreeMap::new();
    for word in (0..=u16::MAX).step_by(7) {
        let canonical = assemble(&asm::cpu4::disassemble(word))[0];
        if canonical != word {
            let expected = plain.entry(canonical).or_insert_with(|| run(canonical));
            assert_eq!(&run(word), expected, "{word:04X}");
        }
    }
}

#[test]
fn a_halted_cpu_keeps_everything() {
    let mut model = Model::new(&assemble(&format!("{}OUT R0\nHLT", load(0, 0xBEEF))));
    assert_eq!(model.run(100), 8);
    let before = model.state.clone();
    model.key = 9;
    for _ in 0..5 {
        model.cycle();
    }
    assert_eq!(model.state, before);
    assert!(!before.t);
}
