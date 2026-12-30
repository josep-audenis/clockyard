//! Reference CPU 4 (ADR 0049) against its specification, `docs/reference-cpu-4.md`.
//!
//! `Model` (`common/cpu4.rs`) is written from that page. A test runs its program on the model and on
//! `examples/reference-cpu-4.clockyard.json` together, one clock cycle at a time, and after every cycle
//! compares what the sheet shows (its register LEDs, the phase, the stack and its pointer, the devices, and
//! the RAM words written so far and the one addressed) with the model's state; at a program's end it
//! compares the whole RAM. Each cycle also checks the buses: each has exactly one buffer enabled, and
//! nothing on the sheet is unknown or in conflict. The last test does the same with the CPU cut from that
//! sheet, on the bench of challenge 20. The results the tests assert were worked out by hand from the page.

mod common;

use common::cpu4::{Model, State};
use common::{description, example, value};
use serde_json::{Value, json};
use sim_core::Simulator;
use std::collections::BTreeSet;

/// The example with `program` in its ROM, loaded without warnings.
fn cpu(program: &[u16]) -> Simulator {
    let mut document: Value =
        serde_json::from_str(&example("reference-cpu-4")).expect("valid project file");
    let rom = document["circuit"]["components"]
        .as_array_mut()
        .expect("components")
        .iter_mut()
        .find(|c| c["id"] == "rom")
        .expect("the program ROM");
    rom["props"]["data"] = json!(program);
    loaded(&document)
}

/// `document` in the engine, loaded without warnings.
fn loaded(document: &Value) -> Simulator {
    let (sim, warnings) =
        Simulator::load(&description(&document.to_string())).expect("valid circuit");
    assert_eq!(warnings, vec![], "the CPU loads without warnings");
    sim
}

/// Seven-segment patterns of the hex digits (segment a on bit 0), as the first page shows them.
const HEX_DIGITS: [u32; 16] = [
    0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E, 0x79, 0x71,
];

/// What the sheet shows, but for the RAM, left empty: 65,536 words are too many to copy every cycle. Fetch must
/// agree with T and H, the digits with HEX, and each bus LED with the register its field of IR names.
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
    let led = |id: &str| value(sim, id, "in");
    let t = value(sim, "t/r", "q") == 1;
    let h = led("haltled") == 1;
    assert_eq!(led("fetchled") == 1, !t && !h, "Fetch = ¬T ∧ ¬H");
    let hex = value(sim, "hex/r", "q");
    for digit in 0..4 {
        assert_eq!(
            value(sim, &format!("digit{digit}"), "seg"),
            HEX_DIGITS[(hex >> (4 * digit) & 0xF) as usize],
            "digit {digit} of HEX {hex:04X}"
        );
    }
    let bytes = |id: &str| -> Vec<u8> {
        let words = sim
            .memory(id)
            .unwrap_or_else(|| panic!("the sheet has {id}"));
        words.iter().map(|&w| w as u8).collect()
    };
    let ir = led("irled") as u16;
    let r: [u16; 4] = std::array::from_fn(|k| led(&format!("r{k}led")) as u16);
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
            led(bus) as u16,
            r[usize::from(field)],
            "{bus} carries R{field}"
        );
    }
    State {
        pc: led("pcled") as u8,
        ir,
        r,
        out: led("outled") as u16,
        z: led("zled") == 1,
        c: led("cled") == 1,
        t,
        h,
        sp: led("spled") as u8,
        stack: bytes("stack").try_into().expect("16 stack bytes"),
        ram: vec![],
        sptr: value(sim, "sptr/r", "q") as u8,
        hex: hex as u16,
        screen: bytes("screen"),
    }
}

/// The model and the circuit, run together: after reset and after every cycle they must agree.
struct Run {
    model: Model,
    sim: Simulator,
    /// What the circuit shows: [`read`] on the example's sheet, [`read_bench`] on the bench.
    read: fn(&Simulator) -> State,
    cycles: usize,
    /// Every data address a store has named, a device's included: the RAM there must not change.
    stored: BTreeSet<usize>,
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
        Run::on(cpu(program), read, program)
    }

    /// The program on `sim`, a circuit that holds it, read by `read`.
    fn on(sim: Simulator, read: fn(&Simulator) -> State, program: &[u16]) -> Run {
        let mut run = Run {
            model: Model::new(program),
            sim,
            read,
            cycles: 0,
            stored: BTreeSet::new(),
        };
        run.compare();
        run.compare_ram();
        run
    }

    fn compare(&mut self) {
        let ram = std::mem::take(&mut self.model.state.ram);
        assert_eq!(
            (self.read)(&self.sim),
            self.model.state,
            "after cycle {}",
            self.cycles
        );
        let addressed = value(&self.sim, "ram", "addr") as usize;
        let held = self.sim.memory("ram").expect("the RAM");
        for &at in self.stored.iter().chain([&addressed]) {
            assert_eq!(
                held[at],
                u32::from(ram[at]),
                "RAM at {at:04X} after cycle {}",
                self.cycles
            );
        }
        self.model.state.ram = ram;
    }

    fn compare_ram(&self) {
        let held = self.sim.memory("ram").expect("the RAM");
        let wrong = (held.iter().zip(&self.model.state.ram)).position(|(&a, &b)| a != u32::from(b));
        assert_eq!((held.len(), wrong), (0x1_0000, None), "the whole RAM");
    }

    /// One clock cycle on both, with the model's key held on the keyboard. No diagnostic: a bus conflict would be one.
    fn cycle(&mut self) {
        self.cycles += 1;
        let s = &self.model.state;
        if s.t && !s.h {
            match s.ir >> 12 {
                0x3 => self.stored.insert(usize::from(s.ir & 0xFF)),
                0x5 => self
                    .stored
                    .insert(usize::from(s.r[usize::from(s.ir >> 8 & 3)])),
                _ => false,
            };
        }
        self.sim
            .set_input("key", u32::from(self.model.key))
            .expect("the keyboard");
        // The bench's clock is a switch, set as a challenge's steps set it; the sheet has a clock.
        let reports = if self.sim.port_nets().contains_key("cpu") {
            [1, 0].map(|level| self.sim.set_input("clk", level).expect("the clock"))
        } else {
            [self.sim.step_cycle(), vec![]]
        };
        assert_eq!(reports, [vec![], vec![]], "settles, no bus in conflict");
        self.model.cycle();
        self.compare();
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
            }
            assert_eq!(self.model.state, halted, "halted: nothing changes");
        }
        self.compare_ram();
        cycles
    }
}

fn assemble(source: &str) -> Vec<u16> {
    asm::cpu4::assemble(source).unwrap_or_else(|e| panic!("{source} assembles: {e:?}"))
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
    run.model.state
}

/// The state after `cycles` cycles of `words`.
fn after(words: &[u16], cycles: usize) -> State {
    let mut run = Run::new(words);
    for _ in 0..cycles {
        run.cycle();
    }
    run.compare_ram();
    run.model.state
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
    // The page's program, which is the one shipped.
    let words = shipped("multiply-16");
    assert_eq!(words, assemble(MULTIPLY));
    let mut run = Run::new(&words);
    let mut products = vec![0];
    while !run.state.h {
        run.cycle();
        if products.last() != Some(&run.state.r[2]) {
            products.push(run.state.r[2]);
        }
    }
    assert_eq!(products, [0, 456, 1368, 5016, 12312, 26904, 56088]);
    let mut run = Run::new(&words);
    assert_eq!(run.run(1_000), 108);
    let s = &run.state;
    assert_eq!((s.hex, s.out), (0xDB18, 0xDB18));
    // 456 shifted left eight times, modulo 65,536; the multiplier and the count at 0.
    assert_eq!((s.r[0], s.r[1], s.r[3]), (0xC800, 0, 0));
    assert!(s.ram.iter().all(|&word| word == 0));
}

/// Eight words stored from 0x0100, then added up through a pointer: the specification's example.
fn sum_source() -> String {
    let stores: String = [1, 2, 3, 4, 5, 6, 7, 65_000]
        .iter()
        .zip(0x100..)
        .map(|(&word, at)| format!("{}{}STR R0, [R1]\n", load(0, word), load(1, at)))
        .collect();
    format!(
        "{stores}LDI R0, 0\nLDI R1, 0\nLDH R1, 1\nLDI R3, 8\nloop: LDR R2, [R1]\nADD R0, R2\nADI R1, 1\nSBI R3, 1\nJNZ loop\nOUT R0\nHLT"
    )
}

#[test]
fn the_sum_through_a_pointer_adds_the_eight_words_at_0x0100() {
    let s = halted(&sum_source());
    assert_eq!((s.out, s.r[1]), (65_028, 0x108));
}

#[test]
fn the_key_loop_shows_the_key_held_on_hex_and_out() {
    let words =
        assemble("LDI R1, 0xFF\nLDI R2, 0xFC\nloop: LDR R0, [R1]\nSTR R0, [R2]\nOUT R0\nJMP loop");
    let mut run = Run::new(&words);
    for (key, cycles) in [(0x41, 12), (0x82, 8)] {
        run.key = key;
        for _ in 0..cycles {
            run.cycle();
        }
        let shown = (run.state.hex, run.state.out, run.state.pc);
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
    let s = halted(&format!(
        "{}{}STR R0, [R1]\nLDR R1, [R1]\nHLT",
        load(0, 0xBEEF),
        load(1, 0x1234)
    ));
    assert_eq!(s.r[1], 0xBEEF);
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
            // Every register operation, then STR and LDR, on the pair: the circuit against the model.
            let mut words = vec![];
            let fields = (r << 10 | s << 8) as u16;
            for word in (0x6000..0x6009).chain([0x5000, 0x4000]) {
                words.extend(assemble(&loads));
                words.push(word | fields);
            }
            after(&words, 2 * words.len());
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

/// SDATA stored and loaded with SPTR at 7, then loaded with it at 8.
const SCREEN: &str = "LDI R0, 7\nST R0, 0xFE\nLDI R1, 9\nST R1, 0xFD\nLD R2, 0xFD\nADI R0, 1\nST R0, 0xFE\nLDI R3, 1\nLD R3, 0xFD\nHLT";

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
    let s = halted(SCREEN);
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
    // r = 0 and s = 1, which differ, so a register written in error shows.
    for op in 2..16 {
        assert_eq!(run(0x0100 | op), nop, "0x0, op {op}");
        assert_eq!(run(0x01F0 | op), nop, "0x0, op {op}, ignored bits set");
    }
    for op in 9..16 {
        assert_eq!(run(0x6100 | op), nop, "0x6, op {op}");
    }
    for cond in 5..16 {
        assert_eq!(run(0xB0C8 | cond << 8), nop, "0xB, cond {cond}");
    }
    assert_eq!(run(0x01F0), nop, "NOP with ignored bits set");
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
        // One word in 61 runs on the circuit too, a step that meets every op and field; all of them there would take
        // minutes.
        let mut s = if word.is_multiple_of(61) {
            after(&words, 2 * words.len())
        } else {
            let mut model = Model::new(&words);
            for _ in 0..2 * words.len() {
                model.cycle();
            }
            model.state
        };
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
    let mut run = Run::new(&assemble(&format!("{}OUT R0\nHLT", load(0, 0xBEEF))));
    assert_eq!(run.run(100), 8);
    let before = run.state.clone();
    run.key = 9;
    for _ in 0..5 {
        run.cycle();
    }
    assert_eq!(run.state, before);
    assert!(!before.t);
}

/// `count` programs of 256 random words, always the same for one `seed`: reserved encodings and ignored bits included.
/// Operands: any value in even programs; 0x00-0x0F when i % 4 == 1, so stores, loads, jumps and calls meet near the
/// start; 0xF0-0xFF when i % 4 == 3, so the devices are met often. One program in three is mostly register operations
/// and loads and stores through a register.
fn random_programs(mut seed: u64, count: usize) -> Vec<Vec<u16>> {
    // xorshift64.
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut program = |i: usize| {
        let window = if i.is_multiple_of(2) { 0xFFFF } else { 0xFF0F };
        let io = if i % 4 == 3 { 0x00F0 } else { 0 };
        (0..256)
            .map(|_| {
                let mut word = (next() as u16 & window) | io;
                // Three HLTs in four become RET or LDH, so programs run longer and meet both.
                if word >> 12 == 0xF {
                    word = match next() % 4 {
                        0 => word,
                        1 => word & 0x0FF0 | 1,
                        _ => word & 0x0FFF | 0xD000,
                    };
                }
                match (i % 3, next() % 4) {
                    (0, 0) => 0x4000 | word & 0x1FFF,
                    (0, 1 | 2) => 0x6000 | word & 0x0FFF,
                    _ => word,
                }
            })
            .collect()
    };
    (0..count).map(&mut program).collect()
}

/// The key held in a cycle of random program `i`: each for three cycles.
fn random_key(cycle: usize, i: usize) -> u8 {
    ((cycle as u64 / 3 + i as u64).wrapping_mul(0x9E37_79B9) >> 8) as u8
}

#[test]
fn random_programs_run_as_specified() {
    let (mut calls, mut returns, mut high, mut pointers, mut devices) = (0, 0, 0, 0, 0);
    for (i, program) in random_programs(0x2545_F491_4F6C_DD1D, 200)
        .iter()
        .enumerate()
    {
        let mut run = Run::new(program);
        for cycle in 1..=128usize {
            run.key = random_key(cycle, i);
            run.cycle();
            // Counted as executed: IR is loaded and the next cycle executes it.
            let s = &run.state;
            if s.t && !s.h {
                match s.ir >> 12 {
                    0x0 if s.ir & 0xF == 1 => returns += 1,
                    0xC => calls += 1,
                    0xD => high += 1,
                    0x4 | 0x5 => {
                        pointers += 1;
                        let at = s.r[usize::from(s.ir >> 8 & 3)];
                        devices += u32::from((0x00F0..=0x00FF).contains(&at));
                    }
                    _ => {}
                }
            }
        }
        run.compare_ram();
    }
    assert!(
        calls > 300 && returns > 100 && high > 500 && pointers > 1500 && devices > 40,
        "{calls} CALLs, {returns} RETs, {high} LDHs, {pointers} LDR and STR, {devices} of them at a device"
    );
}

/// An example's program ROM: its words, checked to be its source as assembled, in Reference CPU 4's set.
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
    assert_eq!(rom["props"]["isa"], "cpu4");
    words
}

#[test]
fn the_shipped_program_is_its_source_as_assembled_and_shows_the_key_held() {
    let mut run = Run::new(&shipped("reference-cpu-4"));
    for key in [0x41, 0x00, 0xE7] {
        run.key = key;
        for _ in 0..16 {
            run.cycle();
        }
        assert_eq!((run.state.hex, run.state.out), (key.into(), key.into()));
    }
    assert!(!run.state.h);
}

// --- The cut CPU on its bench (ADR 0050) ------------------------------------------------

/// `challenges/benches/cpu4.clockyard.json` with `program` in the ROM of its `program` slot, which is set to
/// Reference CPU 4's instruction set.
fn bench(program: &[u16]) -> Simulator {
    let path = format!(
        "{}/../../challenges/benches/cpu4.clockyard.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut document: Value = serde_json::from_str(&text).expect("valid project file");
    let rom = document["definitions"]
        .as_array_mut()
        .expect("definitions")
        .iter_mut()
        .find(|d| d["id"] == "program")
        .expect("the program slot")["circuit"]["components"]
        .as_array_mut()
        .expect("components")
        .iter_mut()
        .find(|c| c["id"] == "rom")
        .expect("the slot's ROM");
    assert_eq!(rom["props"]["isa"], "cpu4");
    rom["props"]["data"] = json!(program);
    loaded(&document)
}

/// What the bench holds, but for the RAM, as [`read`]: the CPU's registers and stack inside the `cpu` instance, the
/// bench's LEDs on its outputs, and the memories and device registers on the bench sheet. Every port reads known, each
/// decoder enables one line, and each bus carries the register its field of IR names.
fn read_bench(sim: &Simulator) -> State {
    // Inside an instance a net's driver is named by the instance alone, so nets are found by their ports.
    let unknown: Vec<_> = sim
        .port_nets()
        .iter()
        .flat_map(|(id, ports)| ports.iter().map(move |(port, &net)| (id, port, net)))
        .filter(|&(_, _, net)| sim.unknown()[net as usize] != 0)
        .map(|(id, port, _)| format!("{id}.{port}"))
        .collect();
    assert!(unknown.is_empty(), "every net is known: {unknown:?}");
    assert_eq!(sim.bus_drivers().len(), 2, "two buses");
    let q = |id: &str| value(sim, id, "q");
    let led = |id: &str| value(sim, id, "in");
    let (t, h) = (q("cpu/t/r") == 1, led("halt") == 1);
    assert_eq!(h, q("cpu/h/r") == 1, "the halt pin shows H");
    assert_eq!(led("fetch") == 1, !t && !h, "Fetch = ¬T ∧ ¬H");
    let ir = (q("cpu/irh/r") << 8 | q("cpu/irl/r")) as u16;
    let r: [u16; 4] = std::array::from_fn(|k| q(&format!("cpu/r{k}/r")) as u16);
    // Each bus, read at a buffer's output port, which is the bus's net.
    for (buffer, decoder, field) in [
        ("cpu/ta0", "da", ir >> 10 & 3),
        ("cpu/tb0", "db", ir >> 8 & 3),
    ] {
        let lines: Vec<u32> = (0..4)
            .map(|k| value(sim, &format!("cpu/{decoder}{k}"), "out"))
            .collect();
        let mut one = [0; 4];
        one[usize::from(field)] = 1;
        assert_eq!(lines, one, "{decoder}: one line, for field {field}");
        assert_eq!(
            value(sim, buffer, "out") as u16,
            r[usize::from(field)],
            "the bus of {buffer} carries R{field}"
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
        out: led("out") as u16,
        z: q("cpu/z/r") == 1,
        c: q("cpu/c/r") == 1,
        t,
        h,
        sp: q("cpu/sp/r") as u8,
        stack: bytes("cpu/stack").try_into().expect("16 stack bytes"),
        ram: vec![],
        sptr: q("sptr/r") as u8,
        hex: q("hex/r") as u16,
        screen: bytes("screen"),
    }
}

#[test]
fn the_cut_cpu_on_its_bench_runs_as_specified() {
    let on_bench = |program: &[u16]| Run::on(bench(program), read_bench, program);

    // The examples' programs and the specification's.
    let mut run = on_bench(&shipped("multiply-16"));
    assert_eq!((run.run(1_000), run.state.out), (108, 56_088));
    let mut run = on_bench(&shipped("reference-cpu-4"));
    for key in [0x41, 0x00, 0xE7] {
        run.key = key;
        for _ in 0..16 {
            run.cycle();
        }
        assert_eq!(run.state.hex, u16::from(key));
    }
    let mut run = on_bench(&assemble(&sum_source()));
    run.run(1_000);
    assert_eq!(run.state.out, 65_028);

    let mut run = on_bench(&assemble(SCREEN));
    run.run(1_000);
    assert_eq!(
        (run.state.screen[7], run.state.r[2], run.state.r[3]),
        (9, 9, 0)
    );

    // Every device stored to and loaded from, then the RAM with the same low byte under each bit of the high byte.
    for low in 0xFC..=0xFFu16 {
        let access = |at| {
            format!(
                "{}{}STR R0, [R1]\nLDR R2, [R1]\nOUT R2\n",
                load(0, 0xBEEF),
                load(1, at)
            )
        };
        let source: String = std::iter::once(low)
            .chain((8..16).map(|bit| 1 << bit | low))
            .map(access)
            .collect();
        let mut run = on_bench(&assemble(&(source + "HLT")));
        run.key = 0x83;
        run.run(1_000);
        assert!(run.state.h);
        assert_eq!(run.state.out, 0xBEEF, "0x80{low:02X} is RAM");
    }

    for (i, program) in random_programs(0x9E37_79B9_7F4A_7C15, 40)
        .iter()
        .enumerate()
    {
        let mut run = on_bench(program);
        for cycle in 1..=128 {
            run.key = random_key(cycle, i);
            run.cycle();
        }
        run.compare_ram();
    }
}
