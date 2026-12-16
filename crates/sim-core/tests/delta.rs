//! Stepping one delta (ADR 0048; `docs/simulation-model.md`, Stepping one delta). That a settle stepped one delta at a
//! time ends where a whole one does, on random circuits, is a unit test in `src/sim.rs`; these check what the rule
//! says a step shows.

use serde_json::{Value, json};
use sim_core::{CircuitDescription, Holding, Simulator};

fn circuit(parts: Vec<Value>, list: &[(&str, &str)]) -> CircuitDescription {
    let end = |spec: &str| {
        let (component, port) = spec.split_once('.').expect("component.port");
        json!({ "component": component, "port": port })
    };
    let wires: Vec<Value> = list
        .iter()
        .enumerate()
        .map(|(i, (from, to))| json!({ "id": format!("w{i}"), "from": end(from), "to": end(to) }))
        .collect();
    serde_json::from_value(json!({ "components": parts, "connections": wires }))
        .expect("description")
}

fn load(description: &CircuitDescription) -> Simulator {
    let (sim, warnings) = Simulator::load(description).expect("valid");
    assert_eq!(warnings, vec![]);
    sim
}

/// A port's value and its unknown bits.
fn bits(sim: &Simulator, component: &str, port: &str) -> (u32, u32) {
    let net = sim.port_nets()[component][port] as usize;
    (sim.nets()[net], sim.unknown()[net])
}

fn holding(delta: usize, parts: &[&str]) -> Option<Holding> {
    Some(Holding {
        delta,
        parts: parts.iter().map(|p| p.to_string()).collect(),
    })
}

/// A switch `s` driving NOT gates `n1` to `n5` in a line, and an LED `l` on the last.
fn chain() -> CircuitDescription {
    let mut parts = vec![json!({ "id": "s", "kind": "switch" })];
    let mut list = vec![("s.out".to_string(), "n1.in".to_string())];
    for k in 1..=5 {
        parts.push(json!({ "id": format!("n{k}"), "kind": "not" }));
        let to = if k < 5 {
            format!("n{}.in", k + 1)
        } else {
            "l.in".to_string()
        };
        list.push((format!("n{k}.out"), to));
    }
    parts.push(json!({ "id": "l", "kind": "led" }));
    let list: Vec<(&str, &str)> = list.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    circuit(parts, &list)
}

#[test]
fn on_a_chain_delta_one_evaluates_the_switch_and_gate_k_changes_in_delta_k_plus_one() {
    let mut sim = load(&chain());
    // Settled from 0: the gates alternate 1, 0, 1, 0, 1.
    let outputs = |sim: &Simulator| -> Vec<u32> {
        (1..=5)
            .map(|k| bits(sim, &format!("n{k}"), "out").0)
            .collect()
    };
    assert_eq!(outputs(&sim), [1, 0, 1, 0, 1]);
    assert_eq!(sim.hold_inputs(&[("s", 1)]), Ok(vec![]));
    // Held: nothing evaluated yet, and the switch is what delta 1 evaluates.
    assert_eq!(bits(&sim, "s", "out"), (0, 0));
    assert_eq!(sim.held(), holding(1, &["s"]));
    assert_eq!(sim.step_delta(), vec![]);
    assert_eq!(bits(&sim, "s", "out"), (1, 0));
    let mut expected = vec![1, 0, 1, 0, 1];
    for k in 1..=5 {
        assert_eq!(
            sim.held(),
            holding(k + 1, &[&format!("n{k}")]),
            "before delta {}",
            k + 1
        );
        assert_eq!(sim.step_delta(), vec![]);
        expected[k - 1] ^= 1;
        assert_eq!(outputs(&sim), expected, "after delta {}", k + 1);
    }
    // The LED is not a primitive: delta 6 changed the last gate, and nothing is left.
    assert_eq!(sim.held(), None);
    assert_eq!(outputs(&sim), [0, 1, 0, 1, 0]);
}

#[test]
fn records_wait_for_the_end_and_an_input_change_while_held_finishes_the_settle_first() {
    let mut sim = load(&chain());
    sim.watch_wires(&["w5"]);
    let waves = sim.waves();
    assert_eq!(sim.hold_inputs(&[("s", 1)]), Ok(vec![]));
    for _ in 0..4 {
        sim.step_delta();
        assert_eq!(sim.waves(), waves, "nothing is recorded while held");
    }
    // A second change finishes the first settle, then holds its own, from delta 1.
    assert_eq!(sim.hold_inputs(&[("s", 0)]), Ok(vec![]));
    assert_eq!(bits(&sim, "l", "in"), (0, 0), "the first settle finished");
    // Recorded once it ended: still tick 0, so it replaces that tick's value.
    assert_eq!(waves, vec![vec![(0, 1, 0)]]);
    assert_eq!(sim.waves(), vec![vec![(0, 0, 0)]]);
    assert_eq!(sim.held(), holding(1, &["s"]));
    assert_eq!(sim.finish(), vec![]);
    assert_eq!(bits(&sim, "l", "in"), (1, 0));
    // No clock: with nothing held, a step changes nothing, time included.
    let time = sim.time();
    assert_eq!(sim.step_delta(), vec![]);
    assert_eq!((sim.held(), sim.time()), (None, time));
}

#[test]
fn a_held_tick_starts_with_the_clock_and_set_inputs_finishes_it() {
    let parts = vec![
        json!({ "id": "c", "kind": "clock" }),
        json!({ "id": "d", "kind": "switch" }),
        json!({ "id": "f", "kind": "dff" }),
        json!({ "id": "l", "kind": "led" }),
    ];
    let description = circuit(
        parts,
        &[("c.out", "f.clk"), ("d.out", "f.d"), ("f.q", "l.in")],
    );
    let mut sim = load(&description);
    assert_eq!(sim.set_input("d", 1), Ok(vec![]));
    // With nothing held, a step holds the next tick, the clock rising, and runs its first delta.
    assert_eq!(sim.step_delta(), vec![]);
    assert_eq!(sim.time(), 1);
    assert_eq!(sim.held(), holding(2, &["f"]));
    assert_eq!(
        bits(&sim, "l", "in"),
        (0, 0),
        "the flip-flop has not sampled yet"
    );
    // Another input change finishes that tick first: the flip-flop samples the old d.
    assert_eq!(sim.set_input("d", 0), Ok(vec![]));
    assert_eq!((sim.held(), bits(&sim, "l", "in")), (None, (1, 0)));
}

#[test]
fn a_bus_whose_enables_change_one_delta_apart_floats_or_clashes_for_a_delta_and_reports_nothing() {
    // One select enables `ta` and, through the NOT `n`, `tb` (ADR 0044's case).
    let parts = vec![
        json!({ "id": "a", "kind": "switch", "width": 8 }),
        json!({ "id": "b", "kind": "switch", "width": 8 }),
        json!({ "id": "sel", "kind": "switch" }),
        json!({ "id": "n", "kind": "not" }),
        json!({ "id": "ta", "kind": "tri", "width": 8 }),
        json!({ "id": "tb", "kind": "tri", "width": 8 }),
        json!({ "id": "l", "kind": "led", "width": 8 }),
    ];
    let list = [
        ("a.out", "ta.in"),
        ("b.out", "tb.in"),
        ("sel.out", "ta.en"),
        ("sel.out", "n.in"),
        ("n.out", "tb.en"),
        ("ta.out", "l.in"),
        ("tb.out", "l.in"),
    ];
    let mut sim = load(&circuit(parts, &list));
    assert_eq!(sim.set_inputs(&[("a", 0x0F), ("b", 0xF0)]), Ok(vec![]));
    assert_eq!(bits(&sim, "l", "in"), (0xF0, 0));
    // Select a: `ta` is enabled a delta before `tb` is disabled, so both drive the bus for a delta.
    sim.hold_inputs(&[("sel", 1)]).unwrap();
    let mut seen = Vec::new();
    while sim.held().is_some() {
        let held = sim.held().unwrap();
        if held.parts.contains(&"ta".to_string()) && held.parts.contains(&"tb".to_string()) {
            seen.push("bus");
        }
        assert_eq!(sim.step_delta(), vec![], "no conflict is reported");
        seen.push(match bits(&sim, "l", "in") {
            (_, 0xFF) => "unknown",
            (0x0F, 0) => "a",
            (0xF0, 0) => "b",
            _ => "other",
        });
    }
    assert!(
        seen.contains(&"unknown") && seen.last() == Some(&"a"),
        "{seen:?}"
    );
    assert!(
        seen.contains(&"bus"),
        "a bus is named by its buffers: {seen:?}"
    );
    // Back to b: `ta` lets go a delta before `tb` drives, so the bus floats for a delta.
    sim.hold_inputs(&[("sel", 0)]).unwrap();
    let mut floated = false;
    while sim.held().is_some() {
        assert_eq!(sim.step_delta(), vec![]);
        floated |= bits(&sim, "l", "in") == (0, 0xFF);
    }
    assert!(floated);
    assert_eq!(bits(&sim, "l", "in"), (0xF0, 0));
}

#[test]
fn a_switch_changed_again_before_any_delta_lets_the_held_settle_end_on_its_own_value() {
    // A switch clocks a flip-flop with d at 1. Raised, held, and lowered before any delta: the held settle still
    // sees the rising edge, as two whole settles would.
    let parts = vec![
        json!({ "id": "s", "kind": "switch" }),
        json!({ "id": "d", "kind": "switch" }),
        json!({ "id": "f", "kind": "dff" }),
        json!({ "id": "l", "kind": "led" }),
    ];
    let description = circuit(
        parts,
        &[("s.out", "f.clk"), ("d.out", "f.d"), ("f.q", "l.in")],
    );
    let (mut whole, mut held) = (load(&description), load(&description));
    for sim in [&mut whole, &mut held] {
        sim.set_input("d", 1).unwrap();
    }
    whole.set_input("s", 1).unwrap();
    whole.set_input("s", 0).unwrap();
    held.hold_inputs(&[("s", 1)]).unwrap();
    held.set_input("s", 0).unwrap();
    assert_eq!(bits(&whole, "l", "in"), (1, 0));
    assert_eq!(bits(&held, "l", "in"), (1, 0));
    // The same with the second change held too.
    let mut held = load(&description);
    held.set_input("d", 1).unwrap();
    held.hold_inputs(&[("s", 1)]).unwrap();
    held.hold_inputs(&[("s", 0)]).unwrap();
    assert_eq!(held.finish(), vec![]);
    assert_eq!(bits(&held, "l", "in"), (1, 0));
}

#[test]
fn a_refused_value_leaves_a_held_settle_as_it_was() {
    let mut sim = load(&chain());
    sim.hold_inputs(&[("s", 1)]).unwrap();
    sim.step_delta();
    let before = (sim.held(), sim.nets().to_vec());
    assert!(sim.hold_inputs(&[("s", 2)]).is_err());
    assert!(sim.set_inputs(&[("s", 0), ("nothing", 0)]).is_err());
    assert_eq!((sim.held(), sim.nets().to_vec()), before);
}

#[test]
fn a_held_settle_reaches_the_delta_limit_on_its_last_step_and_reports_as_a_whole_one() {
    // A switch enabling a NOT fed back through an AND: a ring that oscillates once enabled.
    let parts = vec![
        json!({ "id": "e", "kind": "switch" }),
        json!({ "id": "a", "kind": "and" }),
        json!({ "id": "n", "kind": "not" }),
    ];
    let description = circuit(
        parts,
        &[("e.out", "a.a"), ("n.out", "a.b"), ("a.out", "n.in")],
    );
    let (mut whole, mut held) = (load(&description), load(&description));
    let expected = whole.set_input("e", 1).unwrap();
    assert!(
        expected.first().is_some_and(|d| d.is_error()),
        "{expected:?}"
    );
    held.hold_inputs(&[("e", 1)]).unwrap();
    let mut steps = 0;
    let report = loop {
        steps += 1;
        let report = held.step_delta();
        if held.held().is_none() {
            break report;
        }
        assert_eq!(report, vec![]);
    };
    // The limit is the primitives (three) plus 64.
    assert_eq!((steps, report), (3 + 64, expected));
    assert_eq!(held.nets(), whole.nets());
}
