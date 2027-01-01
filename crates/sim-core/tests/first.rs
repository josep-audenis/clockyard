//! The first computer (ADR 0054) against its specification, `docs/first-computer.md`.
//!
//! `step` is written from that page's instruction table, and `Lines` from its control table. Every test
//! runs its program on the model and on `examples/first-computer.clockyard.json` together, and compares
//! every register, the digit and the Halted LED after reset and after every cycle.

mod common;

use common::{description, example, value};
use serde_json::Value;
use sim_core::description::ComponentDesc;
use sim_core::{CircuitDescription, Simulator};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct State {
    pc: u8,
    a: u8,
    out: u8,
}

/// One cycle as the instruction table says it, with `SBI` at opcode 7 if `sbi`.
fn step(s: State, rom: &[u8; 16], sbi: bool) -> State {
    let (opcode, n) = (rom[usize::from(s.pc)] >> 4, rom[usize::from(s.pc)] & 0xF);
    let next = State {
        pc: (s.pc + 1) % 16,
        ..s
    };
    match opcode {
        0x1 => State { a: n, ..next },
        0x2 => State {
            a: (s.a + n) % 16,
            ..next
        },
        0x3 => State { pc: n, ..next },
        0x4 if s.a != 0 => State { pc: n, ..next },
        0x5 => State { out: s.a, ..next },
        0x6 => s,
        0x7 if sbi => State {
            a: (s.a + 16 - n) % 16,
            ..next
        },
        _ => next,
    }
}

/// Seven-segment patterns of the hex digits (segment a on bit 0), as the reference CPU's page shows them.
const DIGITS: [u32; 16] = [
    0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E, 0x79, 0x71,
];

/// The example with `program` in its ROM, and `extra` stored in the control ROM after its seven words.
fn computer(program: &[u8], extra: Option<u8>) -> Simulator {
    // Read once: a test loads it thousands of times.
    static EXAMPLE: LazyLock<CircuitDescription> =
        LazyLock::new(|| description(&example("first-computer")));
    let mut circuit = EXAMPLE.clone();
    fn rom(parts: &mut [ComponentDesc]) -> &mut Vec<f64> {
        let rom = parts.iter_mut().find(|c| c.id == "rom");
        rom.expect("a ROM").data.as_mut().expect("words")
    }
    *rom(&mut circuit.components) = program.iter().map(|&w| w.into()).collect();
    let mut definitions = circuit.definitions.iter_mut();
    let control = definitions.find(|d| d.id == "control").expect("Control");
    let words = rom(&mut control.components);
    let shipped: [u8; 7] = [0x00, 0x01, 0x03, 0x10, 0x20, 0x08, 0x40];
    assert_eq!(*words, shipped.map(f64::from));
    words.extend(extra.map(f64::from));
    let (sim, warnings) = Simulator::load(&circuit).expect("valid");
    assert_eq!(warnings, vec![], "loads without warnings");
    sim
}

fn halted(sim: &Simulator) -> bool {
    value(sim, "halted", "in") == 1
}

fn read(sim: &Simulator) -> State {
    assert!(sim.unknown().iter().all(|&u| u == 0), "every net is known");
    let out = value(sim, "outled", "in");
    assert_eq!(value(sim, "digit", "seg"), DIGITS[out as usize]);
    State {
        pc: value(sim, "pc/r/r", "q") as u8,
        a: value(sim, "acc/r/r", "q") as u8,
        out: out as u8,
    }
}

/// Runs `program` for `cycles` on both, comparing after reset and after every cycle.
fn compare(program: [u8; 16], sbi: bool, cycles: usize) {
    let mut sim = computer(&program, sbi.then_some(0x07));
    let mut state = State::default();
    for cycle in 0..=cycles {
        let at = || format!("cycle {cycle} of {program:02X?}");
        assert_eq!(read(&sim), state, "{}", at());
        let on_halt = program[usize::from(state.pc)] >> 4 == 6;
        assert_eq!(halted(&sim), on_halt, "{}", at());
        assert_eq!(sim.tick(2), vec![], "{}", at());
        state = step(state, &program, sbi);
    }
}

/// Cycles until the Halted LED lights, and the state then.
fn run(mut sim: Simulator) -> (usize, State) {
    for cycle in 0..200 {
        if halted(&sim) {
            return (cycle, read(&sim));
        }
        sim.tick(2);
    }
    panic!("never halts");
}

#[test]
fn the_program_counts_to_15_and_halts_and_reset_starts_it_again() {
    let (sim, warnings) = Simulator::load(&description(&example("first-computer"))).expect("valid");
    assert_eq!(warnings, vec![]);
    let end = State {
        pc: 4,
        a: 0,
        out: 15,
    };
    assert_eq!(run(sim), (46, end));
    let mut sim = computer(&[0x11, 0x50, 0x21, 0x41, 0x60], None);
    sim.tick(200);
    assert_eq!(read(&sim), end, "halted, it stays");
    sim.reset();
    assert_eq!(read(&sim), State::default());
    assert_eq!(run(sim), (46, end));
}

#[test]
fn following_the_notes_adds_an_instruction_and_without_its_control_word_the_count_never_ends() {
    let countdown = [0x19, 0x50, 0x71, 0x41, 0x50, 0x60];
    let end = State {
        pc: 5,
        a: 0,
        out: 0,
    };
    assert_eq!(run(computer(&countdown, Some(0x07))), (29, end));
    let mut sim = computer(&countdown, None);
    sim.tick(1000);
    assert!(!halted(&sim));
    assert_eq!(read(&sim).a, 9);
}

/// Every word with every value of `A`, `OUT` not 0 before it: once as shipped, and `SBI`'s with its control word.
/// The word stands at address 15, so what does not jump also wraps `PC`.
#[test]
fn every_word_does_what_the_page_says_for_every_a() {
    for word in 0..=255u8 {
        for a in 0..16u8 {
            let mut program = [0; 16];
            program[..4].copy_from_slice(&[0x1A, 0x50, 0x10 | a, 0x3F]);
            program[15] = word;
            compare(program, false, 5);
            if word >> 4 == 7 {
                compare(program, true, 5);
            }
        }
    }
}

#[test]
fn random_programs_agree_after_every_cycle() {
    // xorshift: fixed seed, so a failure is the same every run.
    let mut x = 0x2545_F491_4F6C_DD1Du64;
    let mut next = || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x >> 32) as u8
    };
    for i in 0..300 {
        // Opcodes 0 to 7 in half of them: real instructions, and so longer runs.
        let mask = if i % 4 < 2 { 0x7F } else { 0xFF };
        compare(std::array::from_fn(|_| next() & mask), i % 2 == 1, 40);
    }
}

/// The page's control table, for words no instruction uses: each of the 128, stored for opcode 7.
#[test]
fn every_control_word_does_what_its_lines_say() {
    for word in 0..128u8 {
        let line = |bit: u8| word >> bit & 1 == 1;
        for (a, n) in [(0, 0), (0, 5), (9, 1), (3, 14), (15, 15)] {
            let mut sim = computer(&[0x1C, 0x50, 0x10 | a, 0x70 | n], Some(word));
            sim.tick(6);
            let before = State { pc: 3, a, out: 12 };
            assert_eq!(read(&sim), before);
            let left = if line(1) { a } else { 0 };
            let sum = if line(2) { left + 16 - n } else { left + n } % 16;
            let jump = line(4) || line(5) && a != 0;
            let after = State {
                pc: if line(6) {
                    3
                } else if jump {
                    n
                } else {
                    4
                },
                a: if line(0) { sum } else { a },
                out: if line(3) { a } else { 12 },
            };
            sim.tick(2);
            assert_eq!(read(&sim), after, "word {word:02X}, A {a}, n {n}");
        }
    }
}

/// ADR 0054 item 4: at most 12 parts on the main sheet and 100 in all, a chip counting as what it holds without its pins.
#[test]
fn it_stays_small() {
    let document: Value = serde_json::from_str(&example("first-computer")).expect("JSON");
    fn parts(document: &Value, circuit: &Value, inside: bool) -> usize {
        let count = |c: &Value| match c["definition"].as_str() {
            Some(id) => {
                let all = document["definitions"].as_array().expect("definitions");
                let definition = all.iter().find(|d| d["id"] == id).expect("defined");
                parts(document, &definition["circuit"], true)
            }
            None => usize::from(!inside || (c["kind"] != "switch" && c["kind"] != "led")),
        };
        let components = circuit["components"].as_array().expect("components");
        components.iter().map(count).sum()
    }
    let main = document["circuit"]["components"].as_array().expect("parts");
    assert!(main.len() <= 12, "{}", main.len());
    let all = parts(&document, &document["circuit"], false);
    assert!(all <= 100, "{all}");
}
