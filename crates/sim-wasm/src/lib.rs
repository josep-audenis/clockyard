//! Thin wasm-bindgen adapter over `sim-core`. No simulation logic here.
//! Structured values cross the boundary as JSON; net values as a `Uint32Array`.

use asm::table::Table;
use serde::Serialize;
use sim_core::catalog::{MAX_INPUTS, MAX_WIDTH};
use sim_core::{CircuitDescription, Code, Diagnostic, Kind, PortNets, Simulator};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Part {
    kind: &'static str,
    inputs: &'static [&'static str],
    outputs: &'static [&'static str],
    /// Present on kinds whose `width` prop sets every port's width.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    sized: bool,
    /// Present on gates whose `inputCount` adds inputs past `a` and `b` (ADR 0038).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    counted: bool,
    /// Present on split and merge: the ports their `fields` add.
    #[serde(skip_serializing_if = "Option::is_none")]
    field_ports: Option<FieldPorts>,
}

/// Field ports are named `{prefix}0`, `{prefix}1`, … on the given side.
#[derive(Serialize)]
struct FieldPorts {
    side: &'static str,
    prefix: &'static str,
}

/// The built-in catalog as JSON (ADRs 0004, 0014):
/// `[{ kind, inputs, outputs, sized?: true, fieldPorts?: { side, prefix } }]`.
/// `inputs` and `outputs` are the fixed ports; field ports come from `fieldPorts`.
#[wasm_bindgen]
pub fn catalog() -> String {
    let parts = Kind::ALL.into_iter().map(|kind| Part {
        kind: kind.name(),
        inputs: kind.inputs(),
        outputs: kind.outputs(),
        sized: kind.sized(),
        counted: kind.counted(),
        field_ports: kind.field_ports().map(|(output, prefix)| FieldPorts {
            side: if output { "outputs" } else { "inputs" },
            prefix,
        }),
    });
    serde_json::to_string(&parts.collect::<Vec<_>>()).expect("catalog serializes")
}

/// Most inputs a gate may have (ADR 0038).
#[wasm_bindgen]
pub fn max_inputs() -> u32 {
    MAX_INPUTS
}

/// Widest signal a port may carry, so the editor never hard-codes it.
#[wasm_bindgen]
pub fn max_width() -> u32 {
    MAX_WIDTH
}

/// What `assemble` returns: an empty program and a failed one both have no
/// words, so the editor tells them apart by `errors`.
#[derive(Serialize)]
struct Assembled {
    words: Vec<u32>,
    errors: Vec<AsmError>,
    second: usize,
}

#[derive(Serialize)]
struct AsmError {
    line: usize,
    message: String,
}

impl From<asm::Error> for AsmError {
    fn from(e: asm::Error) -> Self {
        AsmError {
            line: e.line,
            message: e.message,
        }
    }
}

fn asm_errors(errors: Vec<asm::Error>) -> Vec<AsmError> {
    errors.into_iter().map(AsmError::from).collect()
}

/// Which instruction set a ROM holds (ADRs 0045, 0049).
enum Isa {
    /// `""`: the first two reference CPUs'.
    First,
    /// `"cpu3"`: Reference CPU 3's.
    Cpu3,
    /// `"cpu4"`: Reference CPU 4's.
    Cpu4,
}

/// The set `isa` names. Anything else is refused.
fn set(isa: &str) -> Result<Isa, JsError> {
    match isa {
        "" => Ok(Isa::First),
        "cpu3" => Ok(Isa::Cpu3),
        "cpu4" => Ok(Isa::Cpu4),
        _ => Err(JsError::new(&format!("{isa:?} is not an instruction set"))),
    }
}

/// Assembles reference-CPU source (ADRs 0019, 0036, 0045, 0049) in the set `isa`
/// names as JSON `{ words, errors, second }`: the ROM words when it assembles,
/// else every error with its 1-based line. `second` counts the words only
/// Reference CPU 2 runs, which the first reference CPU ignores: always 0 for
/// the other sets.
#[wasm_bindgen]
pub fn assemble(source: &str, isa: &str) -> Result<String, JsError> {
    let isa = set(isa)?;
    let result = match isa {
        Isa::First => asm::assemble(source),
        Isa::Cpu3 => asm::cpu3::assemble(source),
        Isa::Cpu4 => asm::cpu4::assemble(source),
    };
    let assembled = match result {
        Ok(words) => Assembled {
            second: match isa {
                Isa::First => words.iter().filter(|&&w| asm::needs_cpu_2(w)).count(),
                Isa::Cpu3 | Isa::Cpu4 => 0,
            },
            words: words.into_iter().map(u32::from).collect(),
            errors: Vec::new(),
        },
        Err(errors) => Assembled {
            second: 0,
            words: Vec::new(),
            errors: asm_errors(errors),
        },
    };
    Ok(serde_json::to_string(&assembled).expect("plain data serializes"))
}

/// One ROM word as reference-CPU assembly (ADR 0019) in the set `isa` names
/// (ADR 0045). A JS number that is not a whole number from 0 to 0xFFFF is
/// refused, not wrapped.
#[wasm_bindgen]
pub fn disassemble(word: f64, isa: &str) -> Result<String, JsError> {
    let isa = set(isa)?;
    if word.fract() != 0.0 || !(0.0..=f64::from(u16::MAX)).contains(&word) {
        return Err(JsError::new(&format!("{word:?} is not a 16-bit ROM word")));
    }
    let word = word as u16;
    Ok(match isa {
        Isa::First => asm::disassemble(word),
        Isa::Cpu3 => asm::cpu3::disassemble(word),
        Isa::Cpu4 => asm::cpu4::disassemble(word),
    })
}

/// What is wrong with a table that describes an instruction set of words
/// `width` bits wide (ADR 0053), as JSON `[{ line, message }]`: empty when it is
/// accepted. Line 0 is the table as a whole, or
/// how many more errors there are.
#[wasm_bindgen]
pub fn check_table(table: &str, width: u32) -> String {
    let errors = Table::read(table, width).err().unwrap_or_default();
    serde_json::to_string(&asm_errors(errors)).expect("plain data serializes")
}

/// Assembles `source` with a table (ADR 0053) for a ROM of `room` addresses, as
/// `assemble` does. A table that is refused is an error: `check_table` says why.
#[wasm_bindgen]
pub fn assemble_with(source: &str, table: &str, width: u32, room: u32) -> Result<String, JsError> {
    let table = accepted(table, width)?;
    let (words, errors) = match table.assemble(source, room as usize) {
        Ok(words) => (words, Vec::new()),
        Err(errors) => (Vec::new(), asm_errors(errors)),
    };
    let assembled = Assembled {
        words,
        errors,
        second: 0,
    };
    Ok(serde_json::to_string(&assembled).expect("plain data serializes"))
}

/// ROM words as assembly with a table (ADR 0053), one line each. A table that is
/// refused is an error.
#[wasm_bindgen]
pub fn disassemble_with(words: &[u32], table: &str, width: u32) -> Result<Vec<String>, JsError> {
    let table = accepted(table, width)?;
    Ok(words.iter().map(|&word| table.disassemble(word)).collect())
}

fn accepted(table: &str, width: u32) -> Result<Table, JsError> {
    Table::read(table, width).map_err(|_| JsError::new("the instruction set's table is refused"))
}

/// Checks a challenge (ADR 0025) against a circuit description, both JSON, on
/// a bench of its own: the report as JSON, `{ result: "passed" | "failed" |
/// "refused", … }`. With `bench`, a circuit description too, the definition is
/// checked in that bench's slot (ADR 0034). A description, challenge or bench
/// that does not parse is an error.
#[wasm_bindgen]
pub fn check(description: &str, challenge: &str, bench: Option<String>) -> Result<String, JsError> {
    let parse = |text: &str, what: &str| -> Result<CircuitDescription, JsError> {
        serde_json::from_str(text).map_err(|e| JsError::new(&format!("invalid {what}: {e}")))
    };
    let description = parse(description, "circuit description")?;
    let challenge: sim_core::check::Challenge = serde_json::from_str(challenge)
        .map_err(|e| JsError::new(&format!("invalid challenge: {e}")))?;
    let report = match bench {
        Some(bench) => {
            sim_core::check::check_on(&description, &challenge, &parse(&bench, "bench")?)
        }
        None => sim_core::check::check(&description, &challenge),
    };
    Ok(serde_json::to_string(&report).expect("plain data serializes"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Loaded<'a> {
    net_count: usize,
    wire_nets: &'a BTreeMap<String, u32>,
    /// Wire ID → width of its net. Per wire, since every undriven net is net 0.
    wire_widths: &'a BTreeMap<String, u32>,
    port_nets: &'a PortNets,
    /// Net index → the part driving it, by full path (ADR 0052), `null` for ground (ADR 0016).
    net_drivers: Vec<Option<&'a str>>,
    /// Each net several tri-state buffers share (ADR 0035) → the parts that own its buffers, by full path: Make
    /// component may not split them (ADR 0040).
    bus_drivers: BTreeMap<u32, Vec<&'a str>>,
    /// Validation results: errors, or warnings such as unconnected inputs.
    diagnostics: &'a [Diagnostic],
    /// The initial settle's report (an unstable loop alone, else a loop's `X` and buses in conflict, ADR 0044),
    /// superseded by later settles.
    runtime: &'a [Diagnostic],
}

/// Up to `count` of `words` from index `start`; fewer near the end, none past it.
fn part(words: &[u32], start: u32, count: u32) -> Vec<u32> {
    let rest = words.iter().skip(start as usize);
    rest.take(count as usize).copied().collect()
}

/// A switch value as a `u32`: anything but a whole number from 0 to `u32::MAX`
/// is refused rather than wrapped or truncated.
fn whole(value: f64) -> Result<u32, JsError> {
    if value.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&value) {
        // `{:?}` keeps 1e-300, inf and NaN short.
        let message = format!(
            "switch value {value:?} is not a whole number from 0 to {}",
            u32::MAX
        );
        return Err(JsError::new(&message));
    }
    Ok(value as u32)
}

/// `{ id: value }` as engine values, each checked by `whole`.
fn wholes(values: &BTreeMap<String, f64>) -> Result<Vec<(&str, u32)>, JsError> {
    values
        .iter()
        .map(|(id, &value)| Ok((id.as_str(), whole(value)?)))
        .collect()
}

/// One loaded circuit. `load` replaces it.
#[wasm_bindgen]
#[derive(Default)]
pub struct Engine {
    sim: Option<Simulator>,
    /// The last circuit that compiled, while an edit has errors: the edit's fix carries its state (ADR 0033).
    kept: Option<Simulator>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Engine {
        Engine::default()
    }

    /// Compiles a circuit description (JSON). Returns
    /// `{ netCount, wireNets, wireWidths, portNets, netDrivers, busDrivers, diagnostics, runtime }` as JSON;
    /// on validation errors the maps are empty and no circuit is loaded. A
    /// description that does not parse is an error, and also leaves none loaded.
    ///
    /// With `keep` (an edit, ADR 0033), state is carried from the circuit loaded before, or from the last one that
    /// compiled if that edit had errors; on validation errors this one keeps it for the next. Without `keep` (an open),
    /// nothing is carried or kept. A description that does not parse drops any kept circuit too.
    ///
    /// A held settle (ADR 0048) is finished before an edit's load carries state, and dropped by an open. Its report is
    /// not returned: the load's own settle replaces it.
    pub fn load(&mut self, description: &str, keep: bool) -> Result<String, JsError> {
        let mut previous = self
            .sim
            .take()
            .or_else(|| self.kept.take())
            .filter(|_| keep);
        if let Some(previous) = previous.as_mut() {
            previous.finish();
        }
        let description: CircuitDescription = serde_json::from_str(description)?;
        let empty = (BTreeMap::new(), PortNets::new());
        let loaded = match &previous {
            Some(previous) => Simulator::load_keeping(&description, previous),
            None => Simulator::load(&description),
        };
        let (sim, diagnostics) = match loaded {
            Ok((sim, warnings)) => (Some(sim), warnings),
            Err(errors) => {
                self.kept = previous;
                (None, errors)
            }
        };
        self.sim = sim;
        let (runtime, diagnostics): (Vec<_>, Vec<_>) = diagnostics
            .into_iter()
            // A settle's runtime report, so the next settle's replaces it rather than doubling it (ADR 0044).
            .partition(|d| matches!(d.code, Code::Unstable | Code::Unsettled | Code::BusConflict));
        let sim = self.sim.as_ref();
        let loaded = Loaded {
            net_count: sim.map_or(0, |sim| sim.nets().len()),
            wire_nets: sim.map_or(&empty.0, Simulator::wire_nets),
            wire_widths: sim.map_or(&empty.0, Simulator::wire_widths),
            port_nets: sim.map_or(&empty.1, Simulator::port_nets),
            net_drivers: sim.map_or_else(Vec::new, Simulator::net_drivers),
            bus_drivers: sim.map_or_else(BTreeMap::new, Simulator::bus_drivers),
            diagnostics: &diagnostics,
            runtime: &runtime,
        };
        Ok(serde_json::to_string(&loaded)?)
    }

    /// Sets a switch or keyboard (ADR 0021) to `value` and settles. Returns runtime diagnostics as a
    /// JSON array. `value` arrives as a JS number, so anything but a whole
    /// number from 0 to `u32::MAX` is refused rather than wrapped or truncated;
    /// the engine then refuses values wider than the switch.
    pub fn set_input(&mut self, component: &str, value: f64) -> Result<String, JsError> {
        let value = whole(value)?;
        let report = self
            .loaded()?
            .set_input(component, value)
            .map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&report)?)
    }

    /// Sets several switches or keyboards, `{ id: value }` as JSON, in one settle, as if they
    /// changed together (ADR 0017); values are checked as `set_input` checks them,
    /// and nothing is set if any is refused.
    pub fn set_inputs(&mut self, values: &str) -> Result<String, JsError> {
        let values: BTreeMap<String, f64> = serde_json::from_str(values)?;
        let values = wholes(&values)?;
        let report = self
            .loaded()?
            .set_inputs(&values)
            .map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&report)?)
    }

    /// Sets switches as `set_inputs` does, but holds their settle (ADR 0048): none of its deltas runs until
    /// `step_delta` or `finish`. A settle already held is finished first; its report is returned.
    pub fn hold_inputs(&mut self, values: &str) -> Result<String, JsError> {
        let values: BTreeMap<String, f64> = serde_json::from_str(values)?;
        let values = wholes(&values)?;
        let report = self
            .loaded()?
            .hold_inputs(&values)
            .map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&report)?)
    }

    /// Runs one delta of the held settle, or, with none held, starts the next tick and runs its first (ADR 0048).
    /// Returns the settle's report once it ends, else an empty array. Without a clock and with nothing held,
    /// changes nothing.
    pub fn step_delta(&mut self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.loaded()?.step_delta())?)
    }

    /// Runs the rest of a held settle at once and returns its report; an empty array when nothing is held.
    pub fn finish(&mut self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.loaded()?.finish())?)
    }

    /// The held settle's next delta as `{ delta, parts }` JSON: its number from 1, and the parts it will
    /// evaluate, by full path. Nothing while no settle is held or nothing is loaded.
    pub fn held(&self) -> Option<String> {
        let held = self.sim.as_ref()?.held()?;
        Some(serde_json::json!({ "delta": held.delta, "parts": held.parts }).to_string())
    }

    /// Advances the clock `count` ticks (half periods), settling after each;
    /// stops at the first that does not settle. Returns runtime diagnostics
    /// as a JSON array (ADR 0017).
    pub fn tick(&mut self, count: u32) -> Result<String, JsError> {
        let sim = self.loaded()?;
        Ok(serde_json::to_string(&sim.tick(u64::from(count)))?)
    }

    /// Ticks like `tick` until LED `led` lights from dark (ADR 0019 item 6), at
    /// most `count` ticks. Returns `{ ticks, rose, diagnostics }` as JSON. Any
    /// part with an `in` port is accepted; the editor offers only LEDs.
    pub fn tick_until(&mut self, count: u32, led: &str) -> Result<String, JsError> {
        let sim = self.loaded()?;
        let net = sim
            .port_nets()
            .get(led)
            .and_then(|ports| ports.get("in"))
            .copied()
            .ok_or_else(|| JsError::new(&format!("{led} has no `in` port on this sheet")))?;
        let run = sim.tick_until(u64::from(count), net);
        let result = serde_json::json!({
            "ticks": run.ticks,
            "rose": run.rose,
            "diagnostics": run.diagnostics,
        });
        Ok(result.to_string())
    }

    /// One clock cycle: until the clock has risen once and is low again.
    pub fn step_cycle(&mut self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.loaded()?.step_cycle())?)
    }

    /// Flip-flops, the clock and time back to 0; switch values are kept. While an edit has errors, drops the
    /// circuit kept for its fix, so the fix starts clean (ADR 0033).
    pub fn reset(&mut self) -> Result<String, JsError> {
        let Some(sim) = self.sim.as_mut() else {
            self.kept = None;
            return Ok("[]".to_string());
        };
        Ok(serde_json::to_string(&sim.reset())?)
    }

    /// Up to `count` words of ROM or RAM `component` (elaborated ID, `instance/ram` inside an instance) from
    /// address `start`, fewer near its end, or nothing if it is not a memory or nothing is loaded (ADRs 0018, 0049).
    pub fn memory(&self, component: &str, start: u32, count: u32) -> Option<Vec<u32>> {
        Some(part(self.sim.as_ref()?.memory(component)?, start, count))
    }

    /// The unknown bits of those words, beside `memory` (ADR 0035): empty while every word is known.
    pub fn memory_unknown(&self, component: &str, start: u32, count: u32) -> Option<Vec<u32>> {
        Some(part(
            self.sim.as_ref()?.memory_unknown(component)?,
            start,
            count,
        ))
    }

    /// Records the nets of `wires`, each once; a net already recorded keeps its record, and a load with `keep`
    /// carries them (ADRs 0026, 0033). Wires not in the circuit record nothing.
    pub fn watch(&mut self, wires: Vec<String>) -> Result<(), JsError> {
        let wires: Vec<&str> = wires.iter().map(String::as_str).collect();
        self.loaded()?.watch_wires(&wires);
        Ok(())
    }

    /// The nets recorded, in the order `wave` indexes them; empty when nothing is loaded.
    pub fn recorded_nets(&self) -> Vec<u32> {
        self.sim
            .as_ref()
            .map_or_else(Vec::new, Simulator::recorded_nets)
    }

    /// The `index`th watched net's changes as `[t0, v0, u0, t1, v1, u1, …]`, oldest first: time, value and
    /// unknown bits (ADR 0035). Times are exact up to 2^53 ticks, the words always. Nothing if no such net is
    /// watched or nothing is loaded.
    pub fn wave(&self, index: u32) -> Option<Vec<f64>> {
        let changes = self.sim.as_ref()?.wave(index as usize)?;
        Some(
            changes
                .flat_map(|(t, v, u)| [t as f64, f64::from(v), f64::from(u)])
                .collect(),
        )
    }

    /// Virtual time in ticks (exact as a JS number up to 2^53): while an edit has errors, the kept circuit's;
    /// 0 when nothing is loaded or kept.
    pub fn time(&self) -> f64 {
        self.sim
            .as_ref()
            .or(self.kept.as_ref())
            .map_or(0.0, |sim| sim.time() as f64)
    }

    fn loaded(&mut self) -> Result<&mut Simulator, JsError> {
        self.sim
            .as_mut()
            .ok_or_else(|| JsError::new("no circuit loaded"))
    }

    /// Current net values, each cut to its width, indexed by net. Empty when
    /// nothing is loaded.
    pub fn nets(&self) -> Vec<u32> {
        self.sim
            .as_ref()
            .map_or_else(Vec::new, |sim| sim.nets().to_vec())
    }

    /// Each net's unknown bits, beside `nets` (ADR 0035): where one is set, the bit is `X` if the value's bit
    /// is 1 and `Z` if it is 0. Empty while no bit is unknown, and when nothing is loaded.
    pub fn unknown(&self) -> Vec<u32> {
        match &self.sim {
            Some(sim) if sim.unknown().iter().any(|&u| u != 0) => sim.unknown().to_vec(),
            _ => Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_table_checks_assembles_and_lists() {
        let table = "NOP = 0000 ----\nLDI n = 0001 nnnn";
        assert_eq!(check_table(table, 8), "[]");
        assert_eq!(
            check_table("NOP = 0", 8),
            r#"[{"line":1,"message":"NOP has 1 bit, not 8"}]"#
        );
        let assembled = |source| assemble_with(source, table, 8, 2).expect("accepted");
        assert_eq!(
            assembled("LDI 5"),
            r#"{"words":[21],"errors":[],"second":0}"#
        );
        assert_eq!(
            assembled("LDI 5\nHLT"),
            r#"{"words":[],"errors":[{"line":2,"message":"unknown instruction HLT"}],"second":0}"#
        );
        let lines = disassemble_with(&[21, 3, 255], table, 8).ok();
        let expected = ["LDI 5", "NOP ; 0x03", "; 0xFF"].map(String::from).to_vec();
        assert_eq!(lines, Some(expected));
    }

    /// A flip-flop `t` that toggles on every rising edge of clock `k`, with an LED on `t` when `led`; with `broken`,
    /// a second driver on that LED's input.
    fn toggle(led: bool, broken: bool) -> String {
        let mut components = vec![
            serde_json::json!({ "id": "k", "kind": "clock" }),
            serde_json::json!({ "id": "n", "kind": "not" }),
            serde_json::json!({ "id": "t", "kind": "dff" }),
        ];
        let port = |c: &str, p: &str| serde_json::json!({ "component": c, "port": p });
        let mut connections = vec![
            serde_json::json!({ "id": "w1", "from": port("t", "q"), "to": port("n", "in") }),
            serde_json::json!({ "id": "w2", "from": port("n", "out"), "to": port("t", "d") }),
            serde_json::json!({ "id": "w3", "from": port("k", "out"), "to": port("t", "clk") }),
        ];
        if led {
            components.push(serde_json::json!({ "id": "l", "kind": "led" }));
            connections.push(
                serde_json::json!({ "id": "w4", "from": port("t", "q"), "to": port("l", "in") }),
            );
        }
        if broken {
            connections.push(
                serde_json::json!({ "id": "w5", "from": port("n", "out"), "to": port("l", "in") }),
            );
        }
        serde_json::json!({ "components": components, "connections": connections }).to_string()
    }

    fn q(engine: &Engine) -> u32 {
        let sim = engine.sim.as_ref().expect("loaded");
        sim.nets()[sim.port_nets()["t"]["q"] as usize]
    }

    #[test]
    fn an_edit_with_errors_keeps_the_last_circuit_and_its_fix_carries_it() {
        let mut engine = Engine::new();
        engine.load(&toggle(false, false), false).unwrap();
        engine.tick(1).unwrap();
        assert_eq!((engine.time(), q(&engine)), (1.0, 1));

        // The edit has errors: nothing is loaded or shown, time stands still.
        engine.load(&toggle(true, true), true).unwrap();
        assert!(engine.sim.is_none());
        assert!(engine.nets().is_empty());
        assert_eq!(engine.time(), 1.0);
        // A second edit with errors still keeps it.
        engine.load(&toggle(true, true), true).unwrap();
        assert_eq!(engine.time(), 1.0);

        // The fix carries the state from before the errors: the flip-flop's 1, not a fresh 0.
        engine.load(&toggle(true, false), true).unwrap();
        assert_eq!((engine.time(), q(&engine)), (1.0, 1));
        engine.tick(2).unwrap();
        assert_eq!(q(&engine), 0);
    }

    #[test]
    fn an_edit_finishes_a_held_settle_and_an_open_drops_it() {
        let mut engine = Engine::new();
        engine.load(&toggle(false, false), false).unwrap();
        // A step with nothing held starts tick 1: the clock rose, and the flip-flop samples in the next delta.
        assert_eq!(engine.step_delta().unwrap(), "[]");
        assert_eq!(
            engine.held().as_deref(),
            Some(r#"{"delta":2,"parts":["t"]}"#)
        );
        assert_eq!((engine.time(), q(&engine)), (1.0, 0));
        // An edit finishes it before carrying the state.
        engine.load(&toggle(true, false), true).unwrap();
        assert_eq!((engine.held(), engine.time(), q(&engine)), (None, 1.0, 1));
        // An open drops it.
        engine.step_delta().unwrap();
        assert!(engine.held().is_some());
        engine.load(&toggle(true, false), false).unwrap();
        assert_eq!((engine.held(), engine.time(), q(&engine)), (None, 0.0, 0));
        // With nothing held, finishing reports nothing.
        assert_eq!(engine.finish().unwrap(), "[]");
    }

    #[test]
    fn an_open_or_a_reset_during_errors_starts_clean() {
        let mut engine = Engine::new();
        engine.load(&toggle(false, false), false).unwrap();
        engine.tick(5).unwrap();
        engine.load(&toggle(true, true), true).unwrap();
        // Reset while the edit has errors drops what was kept.
        assert_eq!(engine.reset().unwrap(), "[]");
        assert_eq!(engine.time(), 0.0);
        engine.load(&toggle(true, false), true).unwrap();
        assert_eq!(engine.time(), 0.0);

        // An open carries nothing, from a loaded circuit or a kept one.
        engine.tick(5).unwrap();
        engine.load(&toggle(true, false), false).unwrap();
        assert_eq!(engine.time(), 0.0);
        engine.tick(5).unwrap();
        engine.load(&toggle(true, true), true).unwrap();
        engine.load(&toggle(true, false), false).unwrap();
        assert_eq!(engine.time(), 0.0);
    }

    #[test]
    fn watched_wires_are_recorded_by_net_and_carried_by_an_edit() {
        let mut engine = Engine::new();
        engine.load(&toggle(false, false), false).unwrap();
        engine
            .watch(vec![
                "w1".to_string(),
                "w3".to_string(),
                "missing".to_string(),
            ])
            .unwrap();
        let nets = engine.recorded_nets();
        assert_eq!(nets.len(), 2);
        engine.tick(4).unwrap();
        let before = engine.wave(0).unwrap();
        engine.load(&toggle(true, false), true).unwrap();
        // The worker watches again after every load; the records stay.
        engine
            .watch(vec!["w1".to_string(), "w3".to_string()])
            .unwrap();
        assert_eq!(engine.wave(0).unwrap(), before);
    }

    #[test]
    fn a_conflict_at_load_is_in_the_runtime_list_which_the_next_settle_replaces() {
        // Two buffers, both enabled through a NOT from a switch at 0, drive 0 and 1 onto one bus (ADR 0044).
        let port = |component: &str, port: &str| serde_json::json!({ "component": component, "port": port });
        let wire = |id: &str, from, to| serde_json::json!({ "id": id, "from": from, "to": to });
        let components: Vec<_> = [
            ("a", "switch"),
            ("s", "switch"),
            ("n", "not"),
            ("ta", "tri"),
            ("tb", "tri"),
            ("l", "led"),
        ]
        .map(|(id, kind)| serde_json::json!({ "id": id, "kind": kind }))
        .into();
        let description = serde_json::json!({
            "components": components,
            "connections": [
                wire("w0", port("a", "out"), port("ta", "in")),
                wire("w1", port("s", "out"), port("n", "in")),
                wire("w2", port("n", "out"), port("tb", "in")),
                wire("w3", port("n", "out"), port("ta", "en")),
                wire("w4", port("n", "out"), port("tb", "en")),
                wire("w5", port("ta", "out"), port("l", "in")),
                wire("w6", port("tb", "out"), port("l", "in")),
            ],
        });
        let mut engine = Engine::new();
        let loaded: serde_json::Value =
            serde_json::from_str(&engine.load(&description.to_string(), false).unwrap()).unwrap();
        let codes = |list: &serde_json::Value| {
            list.as_array()
                .unwrap()
                .iter()
                .map(|d| d["code"].as_str().unwrap().to_string())
                .collect::<Vec<_>>()
        };
        assert_eq!(codes(&loaded["diagnostics"]), Vec::<String>::new());
        assert_eq!(codes(&loaded["runtime"]), ["busConflict"]);
        // Enables off: the next settle reports nothing, which replaces the load's report.
        assert_eq!(engine.set_input("s", 1.0).unwrap(), "[]");
    }
}
