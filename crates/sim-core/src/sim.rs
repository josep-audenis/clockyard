//! Compile a circuit description into a netlist and settle it with
//! synchronous deltas (`docs/simulation-model.md`, ADR 0006).

use std::collections::{BTreeMap, VecDeque};

use crate::catalog::{Kind, Port, mask};
use crate::description::{
    CircuitDescription, Code, ComponentDesc, DefinitionDesc, Diagnostic, Endpoint, Shape,
};
use crate::elaborate::{CUSTOM, elaborate, lift};

/// Net 0 is never driven: unconnected inputs read it as 0.
const GROUND: u32 = 0;

/// Ticks a waveform keeps: changes older than this are dropped, except the
/// value still in force when the window starts (ADR 0026).
pub const WAVE_WINDOW: u64 = 4096;

/// Component ID → port name → net index.
pub type PortNets = BTreeMap<String, BTreeMap<String, u32>>;

/// A net's two words (ADR 0035): where `u` is 0 the bit is `v`; where it is 1 the bit is `Z` if `v` is 0 and `X`
/// if `v` is 1. Always cut to the net's width.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct V {
    v: u32,
    u: u32,
}

impl V {
    /// Every bit `X`, before masking.
    const UNKNOWN: V = V { v: !0, u: !0 };

    fn known(v: u32) -> V {
        V { v, u: 0 }
    }

    /// As a part that computes reads it: a `Z` bit is `X`.
    fn read(self) -> V {
        V {
            v: self.v | self.u,
            u: self.u,
        }
    }

    /// Either of the two: a bit stays only where both are known and equal, and is `X` elsewhere.
    fn join(self, other: V) -> V {
        let u = self.u | other.u | (self.v ^ other.v);
        V {
            v: self.v | other.v | u,
            u,
        }
    }

    fn mask(self, mask: u32) -> V {
        V {
            v: self.v & mask,
            u: self.u & mask,
        }
    }

    /// Every bit `Z`, before masking: what a net with no driver enabled carries.
    const FLOATING: V = V { v: 0, u: !0 };

    /// Two drivers on one net, bit by bit (ADR 0035 item 6): `Z` gives way to the other, equal known bits stay,
    /// and anything else is `X`. Symmetric, and the same in any grouping.
    fn resolve(self, other: V) -> V {
        let (z, other_z) = (self.u & !self.v, other.u & !other.v);
        let x = (self.u & self.v) | (other.u & other.v) | (!self.u & !other.u & (self.v ^ other.v));
        V {
            v: x | (self.v & !self.u) | (other.v & !other.u),
            u: x | (z & other_z),
        }
    }

    /// Bit 0, for a clock, an enable or a write strobe.
    fn level(self) -> Level {
        match (self.u & 1, self.v & 1) {
            (0, 0) => Level::Low,
            (0, _) => Level::High,
            _ => Level::Unknown,
        }
    }
}

/// A one-bit input as a part with state sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Level {
    Low,
    High,
    Unknown,
}

/// What a clock did between two evaluations (ADR 0035 item 4).
enum Edge {
    None,
    /// A known 1 after a known 0.
    Certain,
    /// The clock is unknown, or 1 after unknown: it may have risen, at any time.
    Possible,
}

fn edge(was: Level, now: Level) -> Edge {
    match (was, now) {
        (Level::Low, Level::High) => Edge::Certain,
        (_, Level::Unknown) | (Level::Unknown, Level::High) => Edge::Possible,
        _ => Edge::None,
    }
}

/// A gate's output for inputs already `read`: never more unknown than they force (ADR 0035 item 3).
fn gate(kind: Kind, a: V, b: V) -> V {
    if a.u | b.u == 0 {
        return V::known(kind.gate(a.v, b.v));
    }
    // Per bit: known 0, known 1. A read value has `v` set wherever `u` is.
    let (a0, a1, b0, b1) = (!a.v, a.v & !a.u, !b.v, b.v & !b.u);
    let known = !(a.u | b.u);
    let differ = a.v ^ b.v;
    let (one, zero) = match kind {
        Kind::Not => (a0, a1),
        Kind::And => (a1 & b1, a0 | b0),
        Kind::Nand => (a0 | b0, a1 & b1),
        Kind::Or => (a1 | b1, a0 & b0),
        Kind::Nor => (a0 & b0, a1 | b1),
        Kind::Xor => (differ & known, !differ & known),
        Kind::Xnor => (!differ & known, differ & known),
        _ => unreachable!("{} is not a gate", kind.name()),
    };
    V {
        v: !zero,
        u: !(one | zero),
    }
}

/// A RAM cell with its unknown bits; `unknown` is empty while every cell is known.
fn cell(cells: &[u32], unknown: &[u32], at: usize) -> V {
    V {
        v: cells.get(at).copied().unwrap_or(0),
        u: unknown.get(at).copied().unwrap_or(0),
    }
}

fn store(cells: &mut [u32], unknown: &mut Vec<u32>, at: usize, value: V) {
    if at >= cells.len() {
        return;
    }
    cells[at] = value.v;
    if value.u != 0 && unknown.is_empty() {
        unknown.resize(cells.len(), 0);
    }
    if let Some(u) = unknown.get_mut(at) {
        *u = value.u;
    }
}

/// A write that may have happened: `data` joined into the cell at `address`, or into every cell if it is unknown.
fn smear(cells: &mut [u32], unknown: &mut Vec<u32>, address: V, data: V) {
    let range = if address.u == 0 {
        address.v as usize..address.v as usize + 1
    } else {
        0..cells.len()
    };
    for at in range {
        let joined = cell(cells, unknown, at).join(data);
        store(cells, unknown, at, joined);
    }
}

#[cfg(test)]
thread_local! {
    /// Set by a test to make every simulator on its thread take the two-word path, to compare with the two-state one.
    static FORCE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether a test asked for the two-word path everywhere. Never outside tests.
fn forced() -> bool {
    #[cfg(test)]
    return FORCE.with(std::cell::Cell::get);
    #[cfg(not(test))]
    false
}

/// A compiled circuit and its current signal values.
///
/// Parts are indexed in ascending document ID order, so the same description
/// always compiles to the same indices. Parts compile to primitives (ADR 0014),
/// each with one output: primitive `p` drives net `p + 1`.
#[derive(Debug)]
pub struct Simulator {
    ids: Vec<String>,
    kinds: Vec<Kind>,
    prims: Vec<Prim>,
    /// Net → the primitives reading it, each once.
    fanout: Vec<Vec<u32>>,
    nets: Vec<u32>,
    /// Each net's unknown bits, beside `nets` (ADR 0035).
    unknown: Vec<u32>,
    wire_nets: BTreeMap<String, u32>,
    wire_widths: BTreeMap<String, u32>,
    port_nets: PortNets,
    /// The primitives whose outputs were changing when a settle last hit its delta limit. While any still has an
    /// `X` bit, every settle warns (ADR 0035 item 8).
    looping: Vec<u32>,
    /// The last settle's buses in conflict (ADR 0044), each by its resolver, with its warning; kept so that `tick`
    /// with no clock, which settles nothing, still reports them.
    conflicts: Vec<(u32, Diagnostic)>,
    /// The resolvers, one a bus, in order: what a settle looks at for conflicts.
    resolvers: Vec<u32>,
    /// Virtual time in ticks, one per half clock period: low at even ticks (ADR 0017).
    time: u64,
    /// The clock primitives, set to the clock's level on each tick.
    clocks: Vec<u32>,
    /// Whether any primitive holds state (a flip-flop or RAM), so settles need a snapshot.
    stateful: bool,
    /// Net values as the current settle started: the pre-edge state flip-flops sample.
    snapshot: Vec<u32>,
    snapshot_unknown: Vec<u32>,
    /// Whether any bit may be unknown: on a net, in a flip-flop or RAM, or in the snapshot. While it is false every
    /// evaluation takes the two-state path (ADR 0035 item 11), and `snapshot_unknown` is all zeros.
    murky: bool,
    /// Whether the circuit has a tri-state buffer. The two-state path has no `Z` to give for a buffer that is not
    /// enabled, so such a circuit is always `murky`.
    tristate: bool,
    /// The watched nets and their recorded changes (ADR 0026).
    traces: Vec<Trace>,
    /// The watched wires, as `watch_wires` was given them; a load that keeps state watches them again (ADR 0033).
    watched: Vec<String>,
    /// Whether a rising clock makes flip-flops and RAMs sample; never during a load's settle (ADR 0033).
    sampling: bool,
    /// A settle started and not finished (ADR 0048): its dirty primitives and the deltas it has run.
    held: Option<Held>,
}

/// A held settle (ADR 0048): what its next delta evaluates, and how many deltas it has run.
#[derive(Clone, Debug)]
struct Held {
    dirty: Vec<u32>,
    deltas: usize,
}

/// A held settle as [`Simulator::held`] shows it (ADR 0048).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Holding {
    /// The number of the next delta, counted from 1.
    pub delta: usize,
    /// The parts the next delta evaluates, by full path (ADR 0052), each once, in ID order; a bus as every buffer on it.
    pub parts: Vec<String>,
}

/// A watched net's changes as `(time, value, unknown)`, oldest first: at most
/// one per tick, each differing from the one before, the first in force when
/// the window starts.
#[derive(Debug)]
struct Trace {
    net: u32,
    changes: VecDeque<(u64, u32, u32)>,
}

/// What a primitive computes. A split compiles to one `Field` per field; an
/// LED, which drives nothing, to no primitive.
#[derive(Debug)]
enum Op {
    Switch,
    Gate(Kind),
    Field {
        shift: u32,
    },
    Merge {
        shifts: Vec<u32>,
    },
    /// The global clock's level, set on each tick.
    Clock,
    /// Inputs `in`, `en`: a tri-state buffer (ADR 0035 item 5).
    Tri,
    /// The value of a net with several drivers, all tri-state buffers: its inputs are their own nets (item 7).
    /// It belongs to no part of its own; `part` is the buffer with the lowest ID.
    Resolve,
    /// Inputs `d`, `clk`; outputs its state. `clk_was` is the clock value it last saw.
    Dff {
        clk_was: Level,
    },
    /// Input `addr`; outputs the word there (ADR 0018).
    Rom {
        words: Vec<u32>,
    },
    /// Inputs `addr`, `din`, `we`, `clk`; outputs the cell at `addr`, written on a rising `clk`.
    Ram {
        /// Boxed, so that a primitive stays the size it had with one word a cell.
        memory: Box<Memory>,
        clk_was: Level,
    },
    /// A gate with more than two inputs (ADR 0038), apart from `Gate` so the
    /// two-input case costs what it did.
    Wide(Kind),
}

#[derive(Debug)]
struct Memory {
    cells: Vec<u32>,
    /// The cells' unknown bits; empty while every cell is known.
    unknown: Vec<u32>,
}

#[derive(Debug)]
struct Prim {
    op: Op,
    /// Net read by each input.
    inputs: Vec<u32>,
    /// The output's width, as a mask every result is cut to.
    mask: u32,
    /// The part it came from, named in diagnostics.
    part: u32,
    /// A switch's user-set value, a clock's level, or a flip-flop's stored value.
    state: u32,
    /// A flip-flop's unknown bits.
    unknown: u32,
}

/// A node of the connection graph: a part's port (part, slot) or a junction.
#[derive(Clone, Copy)]
enum End {
    Port(usize, usize),
    /// `true` for a custom component's pin, with that pin's width.
    Junction(bool, Option<u32>),
}

/// What [`Simulator::tick_until`] did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Until {
    /// Ticks it ran.
    pub ticks: u64,
    /// Whether it stopped because the watched net rose.
    pub rose: bool,
    /// The tick that did not settle alone, if it stopped at one (`rose` can
    /// be true as well, if the net rose on that same tick); else the warnings,
    /// which stop nothing: the last tick's that a loop's `X` remains, and each
    /// bus in conflict at any of its ticks (ADR 0044).
    pub diagnostics: Vec<Diagnostic>,
}

/// Union-find root of `node`, halving paths on the way.
pub(crate) fn find(parent: &mut [usize], mut node: usize) -> usize {
    while parent[node] != node {
        parent[node] = parent[parent[node]];
        node = parent[node];
    }
    node
}

/// "wire w0 connects" or "wires w0, w1 connect".
pub(crate) fn wires_verb(wires: &[String], verb: &str) -> String {
    let (s, verb_s) = if wires.len() == 1 {
        ("", "s")
    } else {
        ("s", "")
    };
    format!("wire{s} {} {verb}{verb_s}", wires.join(", "))
}

/// A value as the readout writes it (ADR 0044 item 2): hex in upper case, a digit `Z` where all its bits are `Z`
/// and `X` where any is unknown.
fn hex(value: V, width: u32) -> String {
    let digits = width.div_ceil(4);
    let text: String = (0..digits)
        .rev()
        .map(|d| {
            let mask = (1u32 << (width - 4 * d).min(4)) - 1;
            let (v, u) = ((value.v >> (4 * d)) & mask, (value.u >> (4 * d)) & mask);
            match (u, v) {
                (0, v) => char::from_digit(v, 16)
                    .expect("a digit")
                    .to_ascii_uppercase(),
                (u, 0) if u == mask => 'Z',
                _ => 'X',
            }
        })
        .collect();
    format!("0x{text}")
}

/// "a", "a and b", or "a, b and c".
fn and_list(items: &[String]) -> String {
    match items.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => items.join(""),
    }
}

/// "1 bit" or "8 bits".
pub(crate) fn bits(width: u32) -> String {
    format!("{width} bit{}", if width == 1 { "" } else { "s" })
}

/// "wires w1, w2 connect ports of different widths: `a.out` is 8 bits, `l.in` is 1 bit",
/// naming one port for each width found.
pub(crate) fn width_mismatch(wires: &[String], ports: &[(String, u32)]) -> String {
    let found: Vec<String> = ports
        .iter()
        .map(|(port, width)| format!("`{port}` is {}", bits(*width)))
        .collect();
    format!(
        "{} ports of different widths: {}",
        wires_verb(wires, "connect"),
        found.join(", ")
    )
}

/// What an error about several drivers adds when one of them is a tri-state buffer.
fn only_tri(mixed: bool) -> &'static str {
    if mixed {
        ": only tri-state outputs may share a wire"
    } else {
        ""
    }
}

/// One net as joined by wires: its output and input ports (part, slot), wires,
/// and the first port of each width it joins.
#[derive(Default)]
struct Group<'a> {
    outputs: Vec<(usize, usize)>,
    inputs: Vec<(usize, usize)>,
    widths: Vec<(u32, usize, usize)>,
    wires: Vec<&'a str>,
    /// Reaches a custom component's pin: with no output, a pin left unconnected.
    pin: bool,
    /// The width of a pin it reaches, for a net with no port to take one from.
    pin_width: Option<u32>,
}

impl Simulator {
    /// Validates and compiles `description`, then settles it from all-zero
    /// nets. Returns the simulator with warnings (unconnected inputs, an
    /// unstable initial settle), or the validation errors.
    pub fn load(
        description: &CircuitDescription,
    ) -> Result<(Simulator, Vec<Diagnostic>), Vec<Diagnostic>> {
        Self::load_from(description, None)
    }

    /// Loads `description` as [`Simulator::load`] does, carrying state from
    /// `previous`, the circuit simulated before an edit (ADR 0033): time, and
    /// each switch, keyboard, flip-flop, RAM and screen whose elaborated ID
    /// names a part of the same kind and size in both, and the record of
    /// every watched wire still in the circuit. Everything else starts at 0.
    pub fn load_keeping(
        description: &CircuitDescription,
        previous: &Simulator,
    ) -> Result<(Simulator, Vec<Diagnostic>), Vec<Diagnostic>> {
        Self::load_from(description, Some(previous))
    }

    fn load_from(
        description: &CircuitDescription,
        previous: Option<&Simulator>,
    ) -> Result<(Simulator, Vec<Diagnostic>), Vec<Diagnostic>> {
        // The caller finishes a held settle first (ADR 0048): `previous` is only read here.
        debug_assert!(
            previous.is_none_or(|p| p.held.is_none()),
            "a held settle is finished before a reload"
        );
        // Custom components are flattened first (ADR 0012). A circuit that loads names parts by their full path
        // (ADR 0052); an error refusing one names the top-level ID, as there is nothing to look into.
        let flat = elaborate(description)?;
        match Self::compile(&flat, previous) {
            Ok((mut sim, warnings)) => {
                sim.report_pins(description, &flat);
                Ok((sim, warnings))
            }
            Err(errors) => Err(lift(errors)),
        }
    }

    /// Lists every instance's output pins as its ports (ADR 0033), so they can be read like a part's, and every pin
    /// inside it by the port it has on its definition's own sheet (ADR 0052). An instance's inputs are left out, so a
    /// net it drives is named by its output even when wired back to its own input. Elaboration makes pin `p` of
    /// instance `i` a junction `i/<p's part>`, whose net is that of any wire on it.
    fn report_pins(&mut self, description: &CircuitDescription, flat: &CircuitDescription) {
        let mut junctions = BTreeMap::new();
        for wire in &flat.connections {
            let Some(&net) = self.wire_nets.get(&wire.id) else {
                continue;
            };
            for end in [&wire.from, &wire.to] {
                if let Endpoint::Junction { junction } = end {
                    junctions.entry(junction.as_str()).or_insert(net);
                }
            }
        }
        let definitions = description
            .definitions
            .iter()
            .map(|d| (d.id.as_str(), d))
            .collect();
        self.report_level("", &description.components, &definitions, &junctions);
    }

    /// `report_pins` for the instances among `components`, whose IDs start with `prefix`, and those inside them. The
    /// circuit has been elaborated, so no definition holds itself.
    fn report_level(
        &mut self,
        prefix: &str,
        components: &[ComponentDesc],
        definitions: &BTreeMap<&str, &DefinitionDesc>,
        junctions: &BTreeMap<&str, u32>,
    ) {
        for instance in components.iter().filter(|c| c.kind == CUSTOM) {
            let name = instance.definition.as_deref().unwrap_or("");
            let Some(definition) = definitions.get(name) else {
                continue;
            };
            let id = format!("{prefix}{}", instance.id);
            let mut outputs = BTreeMap::new();
            let ins = definition.inputs.iter().map(|pin| (pin, "out"));
            let outs = definition.outputs.iter().map(|pin| (pin, "in"));
            for (pin, port) in ins.chain(outs) {
                let part = format!("{id}/{}", pin.component);
                let Some(&net) = junctions.get(part.as_str()) else {
                    continue;
                };
                if port == "in" {
                    outputs.insert(pin.name.clone(), net);
                }
                self.port_nets
                    .insert(part, BTreeMap::from([(port.to_string(), net)]));
            }
            self.report_level(
                &format!("{id}/"),
                &definition.components,
                definitions,
                junctions,
            );
            self.port_nets.insert(id, outputs);
        }
    }

    fn compile(
        description: &CircuitDescription,
        previous: Option<&Simulator>,
    ) -> Result<(Simulator, Vec<Diagnostic>), Vec<Diagnostic>> {
        let mut errors = Vec::new();

        let mut sorted: Vec<_> = description.components.iter().collect();
        sorted.sort_by(|a, b| a.id.cmp(&b.id));
        let mut ids = Vec::new();
        let mut kinds = Vec::new();
        let mut ports: Vec<Vec<Port>> = Vec::new();
        let mut shapes: Vec<Shape> = Vec::new();
        for (i, component) in sorted.iter().enumerate() {
            if i > 0 && sorted[i - 1].id == component.id {
                let message = format!("component ID {} is used more than once", component.id);
                errors.push(Diagnostic::error(
                    Code::DuplicateId,
                    message,
                    vec![component.id.clone()],
                ));
            } else if let Some(kind) = Kind::from_name(&component.kind) {
                let shape = component
                    .shape()
                    .expect("shapes are checked level by level before compiling");
                ids.push(component.id.clone());
                kinds.push(kind);
                ports.push(kind.ports(&shape));
                shapes.push(shape);
            } else {
                let message = format!("{} has unknown kind '{}'", component.id, component.kind);
                errors.push(Diagnostic::error(
                    Code::UnknownKind,
                    message,
                    vec![component.id.clone()],
                ));
            }
        }
        // Graph nodes: every port of every part, then every junction.
        let mut ends = Vec::new();
        let mut base = Vec::new();
        for (c, part_ports) in ports.iter().enumerate() {
            base.push(ends.len());
            ends.extend((0..part_ports.len()).map(|slot| End::Port(c, slot)));
        }
        let mut junctions = BTreeMap::new();
        for junction in &description.junctions {
            let id = junction.id.as_str();
            if junctions.contains_key(id) || ids.binary_search(&junction.id).is_ok() {
                let message = format!("junction ID {id} is used more than once");
                errors.push(Diagnostic::error(
                    Code::DuplicateId,
                    message,
                    vec![id.into()],
                ));
            } else {
                junctions.insert(id, ends.len());
                ends.push(End::Junction(junction.pin, junction.width));
            }
        }
        // Wire errors against unknown components would only repeat these.
        if !errors.is_empty() {
            return Err(errors);
        }

        let resolve = |wire: &str, end: &Endpoint| -> Result<usize, Diagnostic> {
            let port = match end {
                Endpoint::Port(port) => port,
                Endpoint::Junction { junction } => {
                    return junctions.get(junction.as_str()).copied().ok_or_else(|| {
                        let message = format!("wire {wire} references unknown junction {junction}");
                        Diagnostic::error(Code::UnknownJunction, message, vec![wire.into()])
                    });
                }
            };
            let Ok(c) = ids.binary_search(&port.component) else {
                let message = format!(
                    "wire {wire} references unknown component {}",
                    port.component
                );
                return Err(Diagnostic::error(
                    Code::UnknownComponent,
                    message,
                    vec![wire.into()],
                ));
            };
            match ports[c].iter().position(|p| p.name == port.port) {
                Some(slot) => Ok(base[c] + slot),
                None => {
                    let message = format!(
                        "wire {wire}: {} {} has no port '{}'",
                        kinds[c].name(),
                        port.component,
                        port.port
                    );
                    Err(Diagnostic::error(
                        Code::UnknownPort,
                        message,
                        vec![wire.into(), port.component.clone()],
                    ))
                }
            }
        };

        // Join every port and junction that a wire connects (ADR 0010).
        let mut parent: Vec<usize> = (0..ends.len()).collect();
        let mut joined = Vec::new();
        let mut wire_ids = std::collections::BTreeSet::new();
        for wire in &description.connections {
            if !wire_ids.insert(wire.id.as_str()) {
                let message = format!("wire ID {} is used more than once", wire.id);
                errors.push(Diagnostic::error(
                    Code::DuplicateId,
                    message,
                    vec![wire.id.clone()],
                ));
                continue;
            }
            match (resolve(&wire.id, &wire.from), resolve(&wire.id, &wire.to)) {
                (Ok(a), Ok(b)) => {
                    let (ra, rb) = (find(&mut parent, a), find(&mut parent, b));
                    parent[ra] = rb;
                    joined.push((wire.id.as_str(), a));
                }
                (from, to) => errors.extend([from.err(), to.err()].into_iter().flatten()),
            }
        }
        if !errors.is_empty() {
            return Err(errors);
        }
        // Same-named junctions on one sheet are one net (ADR 0015). A flattened junction's sheet is
        // its instance path; keyed as a pair, a main-sheet "i1/x" never meets instance i1's "x".
        let mut labels: BTreeMap<(&str, &str), Vec<&str>> = BTreeMap::new();
        for junction in &description.junctions {
            if let Some(name) = junction.name.as_deref().filter(|n| !n.is_empty()) {
                let sheet = junction.id.rsplit_once('/').map_or("", |(path, _)| path);
                labels.entry((sheet, name)).or_default().push(&junction.id);
            }
        }
        for same in labels.values() {
            for id in &same[1..] {
                let (ra, rb) = (
                    find(&mut parent, junctions[same[0]]),
                    find(&mut parent, junctions[id]),
                );
                parent[ra] = rb;
            }
        }

        let mut groups: BTreeMap<usize, Group> = BTreeMap::new();
        for (wire, node) in &joined {
            let root = find(&mut parent, *node);
            groups.entry(root).or_default().wires.push(wire);
        }
        // Nets are checked in order of their first port or junction, never of
        // which way a wire was drawn, so diagnostics come out in a stable order.
        let mut order = Vec::new();
        let mut seen = std::collections::BTreeSet::new();
        for (node, end) in ends.iter().enumerate() {
            let root = find(&mut parent, node);
            // Ports no wire touches stay alone: an output drives nothing, an input reads 0.
            let Some(group) = groups.get_mut(&root) else {
                continue;
            };
            if seen.insert(root) {
                order.push(root);
            }
            match *end {
                End::Port(c, slot) => {
                    let port = &ports[c][slot];
                    if group.widths.iter().all(|w| w.0 != port.width) {
                        group.widths.push((port.width, c, slot));
                    }
                    if port.output {
                        group.outputs.push((c, slot));
                    } else {
                        group.inputs.push((c, slot));
                    }
                }
                End::Junction(pin, width) => {
                    group.pin |= pin;
                    group.pin_width = group.pin_width.or(width);
                }
            }
        }

        // Every output port drives a net of its own, in part and slot order;
        // inputs read ground until a group gives them their driver's net.
        let mut net_count = 1;
        let mut port_net: Vec<Vec<u32>> = Vec::new();
        for part_ports in &ports {
            let mut nets = Vec::new();
            for port in part_ports {
                if port.output {
                    nets.push(net_count);
                    net_count += 1;
                } else {
                    nets.push(GROUND);
                }
            }
            port_net.push(nets);
        }

        let mut wire_nets = BTreeMap::new();
        let mut wire_widths = BTreeMap::new();
        // Nets with several drivers, all tri-state buffers: the bus's net, numbered after every part's, and the
        // output ports that drive it (ADR 0035 item 7).
        let mut buses: Vec<(u32, Vec<(usize, usize)>)> = Vec::new();
        for root in order {
            let group = &groups[&root];
            let mut wires: Vec<String> = group.wires.iter().map(|w| (*w).to_string()).collect();
            wires.sort();
            if group.widths.len() > 1 {
                let named: Vec<(String, u32)> = group
                    .widths
                    .iter()
                    .map(|&(width, c, slot)| (format!("{}.{}", ids[c], ports[c][slot].name), width))
                    .collect();
                let message = width_mismatch(&wires, &named);
                let mut culprits = wires;
                culprits.extend(group.widths.iter().map(|&(_, c, _)| ids[c].clone()));
                errors.push(Diagnostic::error(Code::WidthMismatch, message, culprits));
                continue;
            }
            let net = match (group.outputs.as_slice(), group.inputs.as_slice()) {
                ([(driver, slot)], _) => port_net[*driver][*slot],
                // A dangling branch: its input (if any) stays unconnected and reads 0.
                ([], []) | ([], [_]) => GROUND,
                // A pin left unconnected (an instance input outside, an output inside): its readers
                // read 0. Inputs joined with nothing driving them were caught level by level already.
                ([], _) if group.pin => GROUND,
                ([], _) => {
                    let message = format!(
                        "{} inputs and nothing drives them",
                        wires_verb(&wires, "connect")
                    );
                    errors.push(Diagnostic::error(Code::InputToInput, message, wires));
                    continue;
                }
                (drivers, _) if drivers.iter().all(|&(c, _)| kinds[c] == Kind::Tri) => {
                    net_count += 1;
                    buses.push((net_count - 1, drivers.to_vec()));
                    net_count - 1
                }
                (drivers, []) => {
                    let count = match drivers.len() {
                        2 => "two".to_string(),
                        n => n.to_string(),
                    };
                    let message = format!(
                        "{} {count} outputs{}",
                        wires_verb(&wires, "connect"),
                        only_tri(drivers.iter().any(|&(c, _)| kinds[c] == Kind::Tri))
                    );
                    errors.push(Diagnostic::error(Code::OutputToOutput, message, wires));
                    continue;
                }
                (drivers, [(reader, slot), ..]) => {
                    let message = format!(
                        "input {}.{} has more than one driver{}",
                        ids[*reader],
                        ports[*reader][*slot].name,
                        only_tri(drivers.iter().any(|&(c, _)| kinds[c] == Kind::Tri))
                    );
                    let mut culprits: Vec<String> =
                        group.inputs.iter().map(|(c, _)| ids[*c].clone()).collect();
                    culprits.dedup();
                    culprits.extend(wires);
                    errors.push(Diagnostic::error(Code::MultipleDrivers, message, culprits));
                    continue;
                }
            };
            for &(reader, slot) in &group.inputs {
                port_net[reader][slot] = net;
            }
            // A net with no port takes a pin's width, or is 1 bit if it reaches only plain junctions.
            let width = group
                .widths
                .first()
                .map(|w| w.0)
                .or(group.pin_width)
                .unwrap_or(1);
            wire_widths.extend(wires.iter().map(|w| (w.clone(), width)));
            wire_nets.extend(wires.into_iter().map(|w| (w, net)));
        }
        if !errors.is_empty() {
            return Err(errors);
        }

        let bus_of: BTreeMap<(usize, usize), u32> = buses
            .iter()
            .flat_map(|(bus, drivers)| drivers.iter().map(move |&driver| (driver, *bus)))
            .collect();
        // Warnings are per part port, so a split's `in` warns once, not once per field.
        let mut warnings = Vec::new();
        let mut port_nets = PortNets::new();
        for (c, part_ports) in ports.iter().enumerate() {
            let mut named = BTreeMap::new();
            for (slot, (port, &net)) in part_ports.iter().zip(&port_net[c]).enumerate() {
                // A buffer on a bus reports the bus: a port and its wire always agree. Its own net is internal.
                let net = bus_of.get(&(c, slot)).copied().unwrap_or(net);
                if !port.output && net == GROUND {
                    let message =
                        format!("input {}.{} is unconnected and reads 0", ids[c], port.name);
                    warnings.push(Diagnostic::warning(
                        Code::UnconnectedInput,
                        message,
                        vec![ids[c].clone()],
                    ));
                }
                named.insert(port.name.to_string(), net);
            }
            port_nets.insert(ids[c].clone(), named);
        }

        // A name no other junction on its sheet carries: probably a typo that leaves a net cut.
        for ((_, name), same) in &labels {
            if let [id] = same.as_slice() {
                let message = format!("label `{name}` joins nothing else on this sheet");
                warnings.push(Diagnostic::warning(
                    Code::UnmatchedLabel,
                    message,
                    vec![(*id).to_string()],
                ));
            }
        }

        // Primitives in the order their output nets were numbered above.
        let mut prims = Vec::new();
        for (c, &kind) in kinds.iter().enumerate() {
            let nets = &port_net[c];
            let mut add = |op, inputs: &[u32], slot: usize| {
                debug_assert_eq!(nets[slot] as usize, prims.len() + 1);
                prims.push(Prim {
                    op,
                    inputs: inputs.to_vec(),
                    mask: mask(ports[c][slot].width),
                    part: c as u32,
                    state: 0,
                    unknown: 0,
                });
            };
            match kind {
                Kind::Led | Kind::Seg7 => {}
                // ADR 0021: a keyboard is a switch the editor sets from the key held.
                // ADR 0038: so is a push button, held at 1 while pressed.
                Kind::Switch | Kind::Keyboard | Kind::Button => add(Op::Switch, &[], 0),
                Kind::Clock => add(Op::Clock, &[], 0),
                Kind::Tri => add(Op::Tri, &nets[..2], 2),
                Kind::Dff => add(
                    Op::Dff {
                        clk_was: Level::Low,
                    },
                    &nets[..2],
                    2,
                ),
                // ADR 0018: a ROM's words padded to its size; a RAM's cells start at 0.
                Kind::Rom => {
                    let mut words = shapes[c].data.clone();
                    words.resize(1 << shapes[c].address, 0);
                    add(Op::Rom { words }, &nets[..1], 1);
                }
                Kind::Ram | Kind::Screen => {
                    let cells = vec![0; 1 << shapes[c].address];
                    add(
                        Op::Ram {
                            memory: Box::new(Memory {
                                cells,
                                unknown: Vec::new(),
                            }),
                            clk_was: Level::Low,
                        },
                        &nets[..4],
                        4,
                    );
                }
                Kind::Split => {
                    let mut shift = 0;
                    for (i, width) in shapes[c].fields.iter().enumerate() {
                        add(Op::Field { shift }, &nets[..1], 1 + i);
                        shift += width;
                    }
                }
                Kind::Merge => {
                    let n = shapes[c].fields.len();
                    let shifts = shapes[c]
                        .fields
                        .iter()
                        .scan(0, |shift, width| {
                            *shift += width;
                            Some(*shift - width)
                        })
                        .collect();
                    add(Op::Merge { shifts }, &nets[..n], n);
                }
                // Every input, then `out`.
                gate => {
                    let n = ports[c].len() - 1;
                    let op = if n > 2 {
                        Op::Wide(gate)
                    } else {
                        Op::Gate(gate)
                    };
                    add(op, &nets[..n], n);
                }
            }
        }
        for (bus, drivers) in &buses {
            debug_assert_eq!(*bus as usize, prims.len() + 1);
            let (first, slot) = drivers.iter().copied().min().expect("a bus has drivers");
            prims.push(Prim {
                op: Op::Resolve,
                inputs: drivers.iter().map(|&(c, slot)| port_net[c][slot]).collect(),
                mask: mask(ports[first][slot].width),
                part: first as u32,
                state: 0,
                unknown: 0,
            });
        }
        let mut fanout = vec![Vec::new(); net_count as usize];
        for (p, prim) in prims.iter().enumerate() {
            for &net in &prim.inputs {
                if net != GROUND && fanout[net as usize].last() != Some(&(p as u32)) {
                    fanout[net as usize].push(p as u32);
                }
            }
        }

        let count = prims.len() as u32;
        let clocks = (0..count)
            .filter(|&p| matches!(prims[p as usize].op, Op::Clock))
            .collect();
        let stateful = prims
            .iter()
            .any(|p| matches!(p.op, Op::Dff { .. } | Op::Ram { .. }));
        let tristate = prims.iter().any(|p| matches!(p.op, Op::Tri));
        let resolvers = (0..count)
            .filter(|&p| matches!(prims[p as usize].op, Op::Resolve))
            .collect();
        let mut sim = Simulator {
            ids,
            kinds,
            prims,
            fanout,
            nets: vec![0; net_count as usize],
            unknown: vec![0; net_count as usize],
            wire_nets,
            wire_widths,
            port_nets,
            looping: Vec::new(),
            conflicts: Vec::new(),
            resolvers,
            time: 0,
            clocks,
            stateful,
            snapshot: Vec::new(),
            snapshot_unknown: vec![0; net_count as usize],
            murky: forced() || tristate,
            tristate,
            traces: Vec::new(),
            watched: Vec::new(),
            sampling: false,
            held: None,
        };
        if let Some(previous) = previous {
            sim.carry(previous);
        }
        warnings.extend(sim.settle_fresh());
        Ok((sim, warnings))
    }

    /// Takes time, the state of every part matched in `previous`, and the
    /// watched wires' records, before the first settle (ADR 0033).
    fn carry(&mut self, previous: &Simulator) {
        self.time = previous.time;
        let level = (self.time % 2) as u32;
        // A part's first primitive; a part that holds state compiles to exactly one.
        let mut first = vec![usize::MAX; previous.ids.len()];
        for (p, prim) in previous.prims.iter().enumerate().rev() {
            first[prim.part as usize] = p;
        }
        for p in 0..self.prims.len() {
            let c = self.prims[p].part as usize;
            if matches!(self.prims[p].op, Op::Clock) {
                self.prims[p].state = level;
                continue;
            }
            let Ok(was) = previous.ids.binary_search(&self.ids[c]) else {
                continue;
            };
            let Some(old) = previous.prims.get(first[was]) else {
                continue;
            };
            if previous.kinds[was] != self.kinds[c] {
                continue;
            }
            let prim = &mut self.prims[p];
            match (&mut prim.op, &old.op) {
                // A switch whose width changed keeps the bits that still fit, as the editor does (ADR 0014).
                (Op::Switch, Op::Switch) => prim.state = old.state & prim.mask,
                (Op::Dff { .. }, Op::Dff { .. }) if old.mask == prim.mask => {
                    prim.state = old.state;
                    prim.unknown = old.unknown;
                    self.murky |= old.unknown != 0;
                }
                (
                    Op::Ram { memory, .. },
                    Op::Ram {
                        memory: old_memory, ..
                    },
                ) if old.mask == prim.mask && memory.cells.len() == old_memory.cells.len() => {
                    memory.cells.clone_from(&old_memory.cells);
                    memory.unknown.clone_from(&old_memory.unknown);
                    self.murky |= !old_memory.unknown.is_empty();
                }
                _ => {}
            }
        }
        // Each net takes the record of the first watched wire on it that was recorded before: the halves of a split
        // net share its history, and joined wires show the first one's.
        self.watched.clone_from(&previous.watched);
        let recorded = |wire: &String| {
            let net = previous.wire_nets.get(wire)?;
            previous.traces.iter().find(|t| t.net == *net)
        };
        self.traces = self
            .watched_nets()
            .into_iter()
            .map(|net| Trace {
                net,
                changes: self
                    .watched
                    .iter()
                    .filter(|w| self.wire_nets.get(*w) == Some(&net))
                    .find_map(recorded)
                    .map(|t| t.changes.clone())
                    .unwrap_or_default(),
            })
            .collect();
    }

    /// Before the first settle, gives every primitive that cannot reach a
    /// feedback loop its settled value, in topological order. Otherwise the
    /// all-zero start sends a wave down each chain, one delta per gate: on a
    /// chain of n gates that is n²/2 evaluations.
    ///
    /// Results are unchanged, whatever values these primitives start with:
    /// no loop (nor anything feeding one) reads them, so loops see exactly
    /// the same deltas; and loop-free logic forgets its starting values after
    /// at most one delta per primitive, well inside the delta limit, so from
    /// then on every net matches the plain all-zero settle delta by delta.
    /// This needs `eval` to be pure while settling: a primitive whose state
    /// changes during a settle (a future flip-flop) must count as a loop here.
    /// Any settle from all-zero nets (a future reset too) should call it first.
    fn presettle(&mut self) {
        // Peel primitives whose readers are all peeled, from the sinks back:
        // what remains can reach a loop.
        let mut readers: Vec<usize> = (0..self.prims.len())
            .map(|p| self.fanout[p + 1].len())
            .collect();
        // A flip-flop's value changes while settling, so it counts as part of a loop (ADR 0017).
        let pure = |p: usize| !matches!(self.prims[p].op, Op::Dff { .. } | Op::Ram { .. });
        let mut peeled: Vec<usize> = (0..readers.len())
            .filter(|&p| readers[p] == 0 && pure(p))
            .collect();
        let mut next = 0;
        while let Some(&p) = peeled.get(next) {
            next += 1;
            let inputs = &self.prims[p].inputs;
            for (slot, &net) in inputs.iter().enumerate() {
                // `fanout` lists a primitive once per net, however many inputs read it.
                if net == GROUND || inputs[..slot].contains(&net) {
                    continue;
                }
                // Every net but ground is the output of primitive `net - 1`.
                let d = net as usize - 1;
                readers[d] -= 1;
                if readers[d] == 0 && pure(d) {
                    peeled.push(d);
                }
            }
        }
        for &p in peeled.iter().rev() {
            let value = self.eval(p);
            self.put(p + 1, value);
        }
    }

    /// Settles from all-zero nets, for a load or a reset. That settle is never a clock edge, certain or possible
    /// (ADRs 0033, 0035): each flip-flop and RAM takes its clock's settled value as the one it last saw. A clock that
    /// settles unknown may be toggling, though, so such a part then takes one possible edge against the settled
    /// data, in an ordinary settle.
    /// Reports the first settle's error alone if it has one, else the last settle's warnings (ADR 0044).
    fn settle_fresh(&mut self) -> Vec<Diagnostic> {
        let count = self.prims.len() as u32;
        self.sampling = false;
        // All nets are 0 here, every enable with them: so a buffer drives nothing, and a bus floats. Starting
        // them at 0 instead would hand a loop through a bus a known value to oscillate on, at a load or a Reset
        // only.
        for p in 0..self.prims.len() {
            if matches!(self.prims[p].op, Op::Tri | Op::Resolve) {
                let floating = V::FLOATING.mask(self.prims[p].mask);
                self.put(p + 1, floating);
            }
        }
        self.presettle();
        let first = self.settle((0..count).collect());
        let first = self.report(first);
        self.sampling = true;
        let adrift: Vec<u32> = (0..count)
            .filter(|&p| {
                let prim = &self.prims[p as usize];
                let clk = match prim.op {
                    Op::Dff { .. } => prim.inputs[1],
                    Op::Ram { .. } => prim.inputs[3],
                    _ => return false,
                };
                self.get(clk as usize).level() == Level::Unknown
            })
            .collect();
        if adrift.is_empty() {
            return first;
        }
        let second = self.settle(adrift);
        if first.iter().any(Diagnostic::is_error) {
            return first;
        }
        self.report(second)
    }

    /// Sets a switch to `value` and settles. Refuses a value wider than the
    /// switch. Returns the settle's report: an `Unstable` error alone if the
    /// circuit did not settle, else its warnings.
    pub fn set_input(&mut self, component: &str, value: u32) -> Result<Vec<Diagnostic>, String> {
        self.set_inputs(&[(component, value)])
    }

    /// Sets several switches and settles once, as if they changed together:
    /// a flip-flop clocked by one of them samples the others' old values, in
    /// whatever order they are given (ADR 0017). Nothing is set if any value
    /// is refused.
    ///
    /// A held settle is finished first, and its report comes first (ADR 0048).
    pub fn set_inputs(&mut self, values: &[(&str, u32)]) -> Result<Vec<Diagnostic>, String> {
        let targets = self.input_targets(values)?;
        let mut report = self.finish();
        let dirty = self.apply_inputs(&targets);
        let settled = self.settle(dirty);
        report.extend(self.report(settled));
        Ok(report)
    }

    /// Sets switches as [`Simulator::set_inputs`] does, and holds their settle before its first delta (ADR 0048):
    /// [`Simulator::step_delta`] runs it. A settle already held is finished first; its report is returned.
    pub fn hold_inputs(&mut self, values: &[(&str, u32)]) -> Result<Vec<Diagnostic>, String> {
        let targets = self.input_targets(values)?;
        // The held settle ends on the values it started with (ADR 0048): finished before the new ones are set.
        let report = self.finish();
        let dirty = self.apply_inputs(&targets);
        self.start_settle();
        self.held = Some(Held { dirty, deltas: 0 });
        Ok(report)
    }

    /// Each switch's primitive and its new value, if every value fits; else the first refusal, and nothing changes.
    fn input_targets(&self, values: &[(&str, u32)]) -> Result<Vec<(usize, u32)>, String> {
        values
            .iter()
            .map(|&(component, value)| Ok((self.switch_prim(component, value)?, value)))
            .collect()
    }

    /// Sets the switches; the primitives to settle from.
    fn apply_inputs(&mut self, targets: &[(usize, u32)]) -> Vec<u32> {
        for &(p, value) in targets {
            self.prims[p].state = value;
        }
        targets.iter().map(|&(p, _)| p as u32).collect()
    }

    /// Runs the next delta of the held settle (ADR 0048). With none held, holds the next tick first, or does
    /// nothing at all if there is no clock. Returns the settle's report once a delta ends it, as the input change or
    /// tick would have reported it settled whole; else nothing.
    pub fn step_delta(&mut self) -> Vec<Diagnostic> {
        let mut held = match self.held.take() {
            Some(held) => held,
            None if self.clocks.is_empty() => return Vec::new(),
            None => {
                self.time = self.time.saturating_add(1);
                let level = (self.time % 2) as u32;
                for &p in &self.clocks {
                    self.prims[p as usize].state = level;
                }
                self.start_settle();
                Held {
                    dirty: self.clocks.clone(),
                    deltas: 0,
                }
            }
        };
        let mut changed = Vec::new();
        self.delta(&mut held.dirty, &mut changed, false);
        held.deltas += 1;
        let report = if held.dirty.is_empty() {
            self.standing()
        } else if held.deltas >= self.limit() {
            Some(self.give_up(held.dirty, &changed))
        } else {
            self.held = Some(held);
            return Vec::new();
        };
        let settled = self.settled(report);
        self.report(settled)
    }

    /// Runs the rest of a held settle at once (ADR 0048), and returns its report as the input change or tick would
    /// have reported it settled whole. Nothing if none is held.
    pub fn finish(&mut self) -> Vec<Diagnostic> {
        let Some(held) = self.held.take() else {
            return Vec::new();
        };
        let report = self.run_deltas(held.dirty, self.limit() - held.deltas);
        let settled = self.settled(report);
        self.report(settled)
    }

    /// The held settle's next delta and the parts it evaluates, if one is held (ADR 0048).
    pub fn held(&self) -> Option<Holding> {
        let held = self.held.as_ref()?;
        let mut parts: Vec<String> = self
            .parts_of(&held.dirty)
            .iter()
            .map(|id| id.to_string())
            .collect();
        parts.sort_unstable();
        parts.dedup();
        Some(Holding {
            delta: held.deltas + 1,
            parts,
        })
    }

    /// The primitive of switch `component`, if `value` fits it.
    fn switch_prim(&self, component: &str, value: u32) -> Result<usize, String> {
        let c = self
            .ids
            .binary_search_by(|id| id.as_str().cmp(component))
            .map_err(|_| format!("unknown component {component}"))?;
        if !matches!(self.kinds[c], Kind::Switch | Kind::Keyboard | Kind::Button) {
            return Err(format!(
                "{component} is a {}, not a switch, keyboard or button",
                self.kinds[c].name()
            ));
        }
        let p = self.port_nets[component]["out"] as usize - 1;
        let mask = self.prims[p].mask;
        if value > mask {
            let width = bits(mask.count_ones());
            return Err(format!(
                "{component} is {width} wide, so {value} does not fit"
            ));
        }
        Ok(p)
    }

    /// Current value of every net, cut to its width. Net 0 is ground. A bit
    /// set in `unknown` is not that value: see there.
    pub fn nets(&self) -> &[u32] {
        &self.nets
    }

    /// Every net's unknown bits, beside `nets` (ADR 0035): where a bit is
    /// set, the net's bit is `X` if its value bit is 1 and `Z` if it is 0.
    pub fn unknown(&self) -> &[u32] {
        &self.unknown
    }

    fn get(&self, net: usize) -> V {
        V {
            v: self.nets[net],
            u: self.unknown[net],
        }
    }

    fn put(&mut self, net: usize, value: V) {
        self.nets[net] = value.v;
        self.unknown[net] = value.u;
        self.murky |= value.u != 0;
    }

    /// Wire ID → net index, for coloring wires.
    pub fn wire_nets(&self) -> &BTreeMap<String, u32> {
        &self.wire_nets
    }

    /// Wire ID → width of its net. Undriven wires share ground (net 0), so a
    /// wire's width cannot be read from its net index.
    pub fn wire_widths(&self) -> &BTreeMap<String, u32> {
        &self.wire_widths
    }

    /// Part ID → port name → net, for every part, every instance by its output pins' names, and every pin inside an
    /// instance by its own port (a pin no wire reaches is left out). IDs are full paths (ADR 0052).
    pub fn port_nets(&self) -> &PortNets {
        &self.port_nets
    }

    /// Each bus (a net resolved from several tri-state buffers, ADR 0035) →
    /// the parts that own its buffers, by full path (ADR 0052), each once, in
    /// ID order. An instance whose output only follows the bus through its
    /// pins owns no buffer, so none of its parts is named (ADR 0040).
    pub fn bus_drivers(&self) -> BTreeMap<u32, Vec<&str>> {
        let owner = |net: &u32| {
            let buffer = &self.prims[*net as usize - 1];
            debug_assert!(
                matches!(buffer.op, Op::Tri),
                "a bus is resolved from buffers"
            );
            self.ids[buffer.part as usize].as_str()
        };
        let bus = |(p, prim): (usize, &Prim)| {
            matches!(prim.op, Op::Resolve).then(|| {
                // Each input is a buffer's output net, and primitive `p` drives net `p + 1`.
                let mut parts: Vec<&str> = prim.inputs.iter().map(owner).collect();
                parts.sort_unstable();
                parts.dedup();
                (p as u32 + 1, parts)
            })
        };
        self.prims.iter().enumerate().filter_map(bus).collect()
    }

    /// Net index → the part that drives it, by full path (ADR 0052), `None`
    /// for ground. Primitive `p` drives net `p + 1`; a bus is reported as its
    /// buffer with the lowest ID (ADR 0035).
    pub fn net_drivers(&self) -> Vec<Option<&str>> {
        let driver = |p: &Prim| Some(self.ids[p.part as usize].as_str());
        std::iter::once(None)
            .chain(self.prims.iter().map(driver))
            .collect()
    }

    /// `eval` while nothing is unknown: one word, as before ADR 0035.
    #[inline]
    fn eval_known(&self, p: usize) -> u32 {
        let prim = &self.prims[p];
        let input = |i: usize| prim.inputs.get(i).map_or(0, |&net| self.nets[net as usize]);
        let value = match &prim.op {
            Op::Switch | Op::Clock | Op::Dff { .. } => prim.state,
            Op::Tri | Op::Resolve => {
                unreachable!("a circuit with a tri-state buffer is never two-state")
            }
            Op::Rom { words } => words.get(input(0) as usize).copied().unwrap_or(0),
            Op::Ram { memory, .. } => memory.cells.get(input(0) as usize).copied().unwrap_or(0),
            Op::Gate(kind) => kind.gate(input(0), input(1)),
            Op::Wide(kind) => kind.gate_all(prim.inputs.iter().map(|&net| self.nets[net as usize])),
            Op::Field { shift } => input(0) >> shift,
            Op::Merge { shifts } => shifts
                .iter()
                .enumerate()
                .fold(0, |value, (i, shift)| value | input(i) << shift),
        };
        value & prim.mask
    }

    fn eval(&self, p: usize) -> V {
        if !self.murky {
            return V::known(self.eval_known(p));
        }
        let prim = &self.prims[p];
        let input = |i: usize| {
            prim.inputs
                .get(i)
                .map_or(V::default(), |&net| self.get(net as usize).read())
        };
        let value = match &prim.op {
            Op::Switch | Op::Clock => V::known(prim.state),
            Op::Tri => match input(1).level() {
                Level::High => input(0),
                Level::Low => V::FLOATING,
                Level::Unknown => V::UNKNOWN,
            },
            // The drivers' nets as they are: here `Z` is not read as `X`, it gives way.
            Op::Resolve => prim
                .inputs
                .iter()
                .fold(V::FLOATING, |bus, &net| bus.resolve(self.get(net as usize))),
            Op::Dff { .. } => V {
                v: prim.state,
                u: prim.unknown,
            },
            // An address with an unknown bit could be any word.
            Op::Rom { words } => match input(0) {
                V { v, u: 0 } => V::known(words.get(v as usize).copied().unwrap_or(0)),
                _ => V::UNKNOWN,
            },
            Op::Ram { memory, .. } => match input(0) {
                V { v, u: 0 } => cell(&memory.cells, &memory.unknown, v as usize),
                _ => V::UNKNOWN,
            },
            Op::Wide(kind) => {
                let (base, invert) = kind.base();
                let value =
                    (1..prim.inputs.len()).fold(input(0), |acc, i| gate(base, acc, input(i)));
                if invert {
                    gate(Kind::Not, value, V::default())
                } else {
                    value
                }
            }
            Op::Gate(kind) => gate(*kind, input(0), input(1)),
            Op::Field { shift } => {
                let whole = input(0);
                V {
                    v: whole.v >> shift,
                    u: whole.u >> shift,
                }
            }
            Op::Merge { shifts } => {
                shifts
                    .iter()
                    .enumerate()
                    .fold(V::default(), |value, (i, shift)| {
                        let field = input(i);
                        V {
                            v: value.v | field.v << shift,
                            u: value.u | field.u << shift,
                        }
                    })
            }
        };
        value.mask(prim.mask)
    }

    /// A flip-flop that sees `clk` at 1 after a 0 takes `d` from the net values
    /// the settle started from, never from this edge's new data (ADR 0017). With
    /// an unknown clock it cannot tell whether it sampled, or when: its bits
    /// that differ from `d`, as the settle started or now, become `X`; a RAM
    /// does the same to the cells that may have been written (ADR 0035 item 4).
    /// While `marking`, a certain edge too only makes bits unknown (item 8).
    fn clock_edge(&mut self, p: usize, marking: bool) {
        // From here a bit may become unknown: a part that last saw its clock unknown takes a possible edge.
        self.murky = true;
        let prim = &self.prims[p];
        let clk = match prim.op {
            Op::Dff { .. } => 1,
            Op::Ram { .. } => 3,
            _ => return,
        };
        let before = |slot: usize| {
            let net = prim.inputs[slot] as usize;
            V {
                v: self.snapshot[net],
                u: self.snapshot_unknown[net],
            }
            .read()
        };
        let now = |slot: usize| self.get(prim.inputs[slot] as usize).read();
        let level = now(clk).level();
        // What the part reads, as the settle started and now: `d`; or `addr`, `din`, `we`.
        let (first, second) = (before(0), now(0));
        let ram = matches!(prim.op, Op::Ram { .. }).then(|| (before(1), now(1), before(2), now(2)));
        let sampling = self.sampling;
        let prim = &mut self.prims[p];
        let mask = prim.mask;
        match &mut prim.op {
            Op::Dff { clk_was } => {
                let state = V {
                    v: prim.state,
                    u: prim.unknown,
                };
                let next = match edge(*clk_was, level) {
                    _ if !sampling => state,
                    Edge::None => state,
                    Edge::Certain if marking => state.join(first),
                    Edge::Certain => first,
                    Edge::Possible => state.join(first).join(second),
                }
                .mask(mask);
                (prim.state, prim.unknown) = (next.v, next.u);
                *clk_was = level;
            }
            // A RAM writes `din` at `addr` when `we` was set, all three as the settle started (ADR 0018). At a load
            // `we` reads 0 anyway (nothing feeding a RAM is pre-settled); `sampling` keeps that true if presettle changes.
            Op::Ram { memory, clk_was } => {
                let Memory { cells, unknown } = &mut **memory;
                let (din, din_now, we, we_now) = ram.expect("a RAM's inputs");
                let (din, din_now) = (din.mask(mask), din_now.mask(mask));
                match edge(*clk_was, level) {
                    _ if !sampling => {}
                    Edge::None => {}
                    Edge::Certain => match we.level() {
                        Level::Low => {}
                        Level::High if first.u == 0 && !marking => {
                            store(cells, unknown, first.v as usize, din)
                        }
                        _ => smear(cells, unknown, first, din),
                    },
                    Edge::Possible => {
                        if (we.level(), we_now.level()) != (Level::Low, Level::Low) {
                            for address in [first, second] {
                                for data in [din, din_now] {
                                    smear(cells, unknown, address, data);
                                }
                            }
                        }
                    }
                }
                *clk_was = level;
            }
            _ => {}
        }
    }

    /// `clock_edge` while nothing is unknown: an edge is certain or is none, as before ADR 0035. Returns false,
    /// doing nothing, for a part that last saw its clock unknown, which is a possible edge.
    #[inline]
    fn clock_edge_known(&mut self, p: usize) -> bool {
        let sampling = self.sampling;
        let prim = &mut self.prims[p];
        let level = |net: u32| match self.nets[net as usize] & 1 {
            0 => Level::Low,
            _ => Level::High,
        };
        let before = |net: u32| self.snapshot[net as usize];
        match &mut prim.op {
            Op::Dff { clk_was } => {
                // Defensive: with every net known, a part has already seen its clock known.
                if *clk_was == Level::Unknown {
                    return false;
                }
                let clk = level(prim.inputs[1]);
                if sampling && clk == Level::High && *clk_was == Level::Low {
                    prim.state = before(prim.inputs[0]) & prim.mask;
                }
                *clk_was = clk;
            }
            Op::Ram { memory, clk_was } => {
                let Memory { cells, unknown } = &mut **memory;
                if *clk_was == Level::Unknown {
                    return false;
                }
                let clk = level(prim.inputs[3]);
                if sampling
                    && clk == Level::High
                    && *clk_was == Level::Low
                    && before(prim.inputs[2]) & 1 == 1
                {
                    let data = V::known(before(prim.inputs[1]) & prim.mask);
                    store(cells, unknown, before(prim.inputs[0]) as usize, data);
                }
                *clk_was = clk;
            }
            _ => {}
        }
        true
    }

    /// The words of ROM or RAM `component`, by elaborated ID (`instance/ram`
    /// inside an instance), or `None` if it is not a memory (ADR 0018).
    pub fn memory(&self, component: &str) -> Option<&[u32]> {
        let c = self
            .ids
            .binary_search_by(|id| id.as_str().cmp(component))
            .ok()?;
        self.prims
            .iter()
            .find(|p| p.part as usize == c)
            .and_then(|p| match &p.op {
                Op::Rom { words } => Some(words.as_slice()),
                Op::Ram { memory, .. } => Some(memory.cells.as_slice()),
                _ => None,
            })
    }

    /// The unknown bits of memory `component`'s words, beside `memory`: empty
    /// while every word is known, as a ROM's always are (ADR 0035).
    pub fn memory_unknown(&self, component: &str) -> Option<&[u32]> {
        let c = self
            .ids
            .binary_search_by(|id| id.as_str().cmp(component))
            .ok()?;
        self.prims
            .iter()
            .find(|p| p.part as usize == c)
            .and_then(|p| match &p.op {
                Op::Rom { .. } => Some(&[][..]),
                Op::Ram { memory, .. } => Some(memory.unknown.as_slice()),
                _ => None,
            })
    }

    /// Advances the clock `count` ticks, settling after each. Stops at the
    /// first tick that does not settle and returns its error alone. Otherwise
    /// returns the last tick's warning, if a loop's `X` remains (ADR 0035),
    /// then each bus in conflict at any tick (ADR 0044): as the last tick
    /// found it if it lasts, else as first seen, with its tick.
    pub fn tick(&mut self, count: u64) -> Vec<Diagnostic> {
        // A held settle is finished first, and its report comes first (ADR 0048). Whether to tick after one that
        // ended unstable is the caller's: it can call `finish` itself.
        let mut finished = self.finish();
        finished.extend(self.ticked(count));
        finished
    }

    fn ticked(&mut self, count: u64) -> Vec<Diagnostic> {
        if self.clocks.is_empty() {
            // Nothing changes: a loop that did not settle is settled at `X` (ADR 0035), and a conflict stands.
            self.time = self.time.saturating_add(count);
            // This only moves the waveform window along.
            self.record();
            let standing = self.standing();
            return self.report(standing);
        }
        let (mut last, mut seen) = (None, Vec::new());
        for _ in 0..count {
            last = self.tick_once();
            if last.as_ref().is_some_and(Diagnostic::is_error) {
                return last.into_iter().collect();
            }
            self.note(&mut seen);
        }
        self.merged(last, seen)
    }

    /// One tick: the clock to its next level, and a settle.
    fn tick_once(&mut self) -> Option<Diagnostic> {
        self.time = self.time.saturating_add(1);
        let level = (self.time % 2) as u32;
        for &p in &self.clocks {
            self.prims[p as usize].state = level;
        }
        self.settle(self.clocks.clone())
    }

    /// Adds the last settle's conflicts to `seen`, each bus once, with the tick it was first seen at.
    fn note(&self, seen: &mut Vec<(u32, Diagnostic, u64)>) {
        for (bus, diagnostic) in &self.conflicts {
            if !seen.iter().any(|(b, ..)| b == bus) {
                seen.push((*bus, diagnostic.clone(), self.time));
            }
        }
    }

    /// The report of a call that settled many times (ADR 0044 item 3): the last settle's warning, then every bus
    /// seen in conflict, in resolver order, as the last settle found it if it lasts, else as first seen with its
    /// tick.
    fn merged(
        &self,
        last: Option<Diagnostic>,
        mut seen: Vec<(u32, Diagnostic, u64)>,
    ) -> Vec<Diagnostic> {
        seen.sort_by_key(|(bus, ..)| *bus);
        let buses = seen.into_iter().map(|(bus, mut first, time)| {
            match self.conflicts.iter().find(|(b, _)| *b == bus) {
                Some((_, now)) => now.clone(),
                None => {
                    first.message = format!("{} at tick {time}", first.message);
                    first
                }
            }
        });
        last.into_iter().chain(buses).collect()
    }

    /// Ticks as `tick` does until net `net` rises: it read a known 0 just before a tick
    /// (after any switch change since) and has a bit at a known 1 after it, so a net lit when
    /// the run starts must go dark and light again (ADR 0019 item 6), and one that passes through `X` does not
    /// count (ADR 0035). Stops there, after `count` ticks, or at a tick
    /// that does not settle, so where it stops never depends on how the caller
    /// splits a long run into calls.
    pub fn tick_until(&mut self, count: u64, net: u32) -> Until {
        let finished = self.finish();
        let mut until = self.ticked_until(count, net);
        until.diagnostics.splice(0..0, finished);
        until
    }

    fn ticked_until(&mut self, count: u64, net: u32) -> Until {
        let start = self.time;
        if self.clocks.is_empty() {
            // Nothing changes without a clock, so nothing can rise.
            let diagnostics = self.ticked(count);
            return Until {
                ticks: self.time - start,
                rose: false,
                diagnostics,
            };
        }
        let level = |sim: &Simulator| {
            if (net as usize) < sim.nets.len() {
                sim.get(net as usize)
            } else {
                V::default()
            }
        };
        let mut was = level(self);
        let (mut last, mut seen) = (None, Vec::new());
        for _ in 0..count {
            last = self.tick_once();
            let now = level(self);
            let rose = was == V::default() && now.v & !now.u != 0;
            if last.as_ref().is_some_and(Diagnostic::is_error) {
                return Until {
                    ticks: self.time - start,
                    rose,
                    diagnostics: last.into_iter().collect(),
                };
            }
            self.note(&mut seen);
            if rose {
                return Until {
                    ticks: self.time - start,
                    rose,
                    diagnostics: self.merged(last, seen),
                };
            }
            was = now;
        }
        Until {
            ticks: self.time - start,
            rose: false,
            diagnostics: self.merged(last, seen),
        }
    }

    /// One clock cycle: ticks until the clock has risen once and is low again
    /// (2 ticks from low, 3 from high).
    pub fn step_cycle(&mut self) -> Vec<Diagnostic> {
        let mut finished = self.finish();
        finished.extend(self.ticked(if self.time.is_multiple_of(2) { 2 } else { 3 }));
        finished
    }

    /// Flip-flops, the clock and time back to 0, switch values kept; then
    /// settles from all-zero nets as a load does.
    pub fn reset(&mut self) -> Vec<Diagnostic> {
        // A held settle is dropped: everything starts again from all-zero nets (ADR 0048).
        self.held = None;
        self.time = 0;
        self.looping.clear();
        self.conflicts.clear();
        self.nets.fill(0);
        self.unknown.fill(0);
        for trace in &mut self.traces {
            trace.changes.clear();
        }
        for prim in &mut self.prims {
            match &mut prim.op {
                Op::Clock => prim.state = 0,
                Op::Dff { clk_was } => {
                    (prim.state, prim.unknown) = (0, 0);
                    *clk_was = Level::Low;
                }
                Op::Ram { memory, clk_was } => {
                    memory.cells.fill(0);
                    memory.unknown.clear();
                    *clk_was = Level::Low;
                }
                _ => {}
            }
        }
        self.settle_fresh()
    }

    /// Records `nets`, in this order: a net already watched keeps its record,
    /// the others start from their current values (ADRs 0026, 0033). Refuses
    /// a net that does not exist. Forgets the wires `watch_wires` was given,
    /// so a later `load_keeping` carries no record.
    pub fn watch(&mut self, nets: &[u32]) -> Result<(), String> {
        if let Some(net) = nets.iter().find(|&&n| n as usize >= self.nets.len()) {
            return Err(format!("there is no net {net}"));
        }
        // The caller takes a held settle's report first (ADR 0048); this only makes sure none is left.
        self.finish();
        self.watched.clear();
        self.retrace(nets);
        Ok(())
    }

    /// Records the nets of `wires`, each net once, in the order of its first
    /// wire, as [`Simulator::watch`] does. A wire not in this circuit records
    /// nothing, but stays watched for the loads that keep state (ADR 0033).
    pub fn watch_wires(&mut self, wires: &[&str]) {
        self.finish();
        self.watched = wires.iter().map(|w| w.to_string()).collect();
        let nets = self.watched_nets();
        self.retrace(&nets);
    }

    /// The nets recorded, in the order `waves` lists them.
    pub fn recorded_nets(&self) -> Vec<u32> {
        self.traces.iter().map(|t| t.net).collect()
    }

    /// The nets of the watched wires in this circuit, each once, in the order of its first wire.
    fn watched_nets(&self) -> Vec<u32> {
        let mut nets = Vec::new();
        for net in self.watched.iter().filter_map(|w| self.wire_nets.get(w)) {
            if !nets.contains(net) {
                nets.push(*net);
            }
        }
        nets
    }

    /// Watches `nets`, keeping the record of each one already watched.
    fn retrace(&mut self, nets: &[u32]) {
        let mut old = std::mem::take(&mut self.traces);
        self.traces = nets
            .iter()
            .map(|&net| Trace {
                net,
                changes: old
                    .iter_mut()
                    .find(|t| t.net == net)
                    .map(|t| std::mem::take(&mut t.changes))
                    .unwrap_or_default(),
            })
            .collect();
        self.record();
    }

    /// Each watched net's changes as `(time, value, unknown)`, oldest first, in the
    /// order `watch` was given. The first is the value in force when the
    /// window of [`WAVE_WINDOW`] ticks starts, or when watching began.
    pub fn waves(&self) -> Vec<Vec<(u64, u32, u32)>> {
        self.traces
            .iter()
            .map(|t| t.changes.iter().copied().collect())
            .collect()
    }

    /// The changes of the `index`th watched net, as [`Simulator::waves`] lists them.
    pub fn wave(&self, index: usize) -> Option<impl Iterator<Item = (u64, u32, u32)> + '_> {
        Some(self.traces.get(index)?.changes.iter().copied())
    }

    /// Adds the settled values of the watched nets at the current time. A
    /// later settle at the same tick replaces that tick's value.
    fn record(&mut self) {
        let (time, start) = (self.time, self.time.saturating_sub(WAVE_WINDOW));
        for trace in &mut self.traces {
            let net = trace.net as usize;
            let value = (self.nets[net], self.unknown[net]);
            let changes = &mut trace.changes;
            if changes.back().is_some_and(|&(t, ..)| t == time) {
                changes.pop_back();
            }
            if changes.back().is_none_or(|&(_, v, u)| (v, u) != value) {
                changes.push_back((time, value.0, value.1));
            }
            // Keep the change in force at `start`; drop those before it.
            while changes.get(1).is_some_and(|&(t, ..)| t <= start) {
                changes.pop_front();
            }
        }
    }

    /// Virtual time in ticks; the cycle counter is `(time + 1) / 2`.
    pub fn time(&self) -> u64 {
        self.time
    }

    /// Settles as `settle_nets` does, then records the watched nets: every
    /// settle goes through here, so the record holds every tick (ADR 0026).
    /// Then looks for buses in conflict, unless the settle hit its limit
    /// (ADR 0044): they are in `conflicts`, and `report` adds them.
    fn settle(&mut self, dirty: Vec<u32>) -> Option<Diagnostic> {
        let report = self.settle_nets(dirty);
        self.settled(report)
    }

    /// What every settle does once its deltas end, held or not (ADR 0048).
    fn settled(&mut self, report: Option<Diagnostic>) -> Option<Diagnostic> {
        self.record();
        self.conflicts.clear();
        if !self.resolvers.is_empty() && !report.as_ref().is_some_and(Diagnostic::is_error) {
            self.find_conflicts();
        }
        report
    }

    /// A settle's report (ADR 0044 item 3): its error alone, else its warning that a loop's `X` remains, then each
    /// bus in conflict, in resolver order. Not lifted.
    fn report(&self, settled: Option<Diagnostic>) -> Vec<Diagnostic> {
        if settled.as_ref().is_some_and(Diagnostic::is_error) {
            return settled.into_iter().collect();
        }
        settled
            .into_iter()
            .chain(self.conflicts.iter().map(|(_, d)| d.clone()))
            .collect()
    }

    /// Every resolver whose inputs drive a known 0 and a known 1 at one bit: one warning each, naming the buffers
    /// with a known bit another contradicts, and the value each drives (ADR 0044 items 1 and 2).
    fn find_conflicts(&mut self) {
        for &r in &self.resolvers {
            let prim = &self.prims[r as usize];
            let (mut ones, mut zeros) = (0, 0);
            for &net in &prim.inputs {
                let value = self.get(net as usize);
                ones |= value.v & !value.u;
                zeros |= !value.v & !value.u & prim.mask;
            }
            let clash = ones & zeros;
            if clash == 0 {
                continue;
            }
            let width = prim.mask.count_ones();
            let buffers: Vec<(String, String)> = prim
                .inputs
                .iter()
                .filter(|&&net| !self.get(net as usize).u & clash != 0)
                .map(|&net| {
                    let id = self.ids[self.prims[net as usize - 1].part as usize].clone();
                    (id, hex(self.get(net as usize), width))
                })
                .collect();
            let named: Vec<String> = buffers
                .iter()
                .map(|(id, value)| format!("{id} ({value})"))
                .collect();
            let message = format!(
                "tri-state buffers {} drive one bus at once; it reads X where they differ",
                and_list(&named)
            );
            let mut ids: Vec<String> = buffers.into_iter().map(|(id, _)| id).collect();
            ids.sort_unstable();
            ids.dedup();
            let warning = Diagnostic {
                bus: Some(r),
                ..Diagnostic::warning(Code::BusConflict, message, ids)
            };
            self.conflicts.push((r, warning));
        }
    }

    /// Runs deltas until no net changes, bounded so oscillation cannot hang. A
    /// loop still changing at the bound is settled to `X` (ADR 0035 item 8).
    fn settle_nets(&mut self, dirty: Vec<u32>) -> Option<Diagnostic> {
        self.start_settle();
        self.run_deltas(dirty, self.limit())
    }

    /// Deltas a settle may run before its loop is settled to `X`. Acyclic circuits settle in at most
    /// depth + 1 <= primitives + 1.
    fn limit(&self) -> usize {
        self.prims.len() + 64
    }

    /// What a settle fixes before its first delta: the snapshot edges are read against, and whether it starts on the
    /// four-state path.
    fn start_settle(&mut self) {
        if self.stateful {
            self.snapshot.clone_from(&self.nets);
        }
        if self.murky {
            self.snapshot_unknown.clone_from(&self.unknown);
            // Known again once no net, flip-flop or cell holds an unknown bit: the copy just made is then all zeros.
            self.murky = forced()
                || self.tristate
                || self.unknown.iter().any(|&u| u != 0)
                || self.prims.iter().any(|p| match &p.op {
                    Op::Ram { memory, .. } => memory.unknown.iter().any(|&u| u != 0),
                    _ => p.unknown != 0,
                });
        }
    }

    /// Runs up to `rounds` deltas; past them, a loop still changing is settled to `X`.
    fn run_deltas(&mut self, mut dirty: Vec<u32>, rounds: usize) -> Option<Diagnostic> {
        let mut changed = Vec::new();
        for _ in 0..rounds {
            if !self.delta(&mut dirty, &mut changed, false) {
                return self.standing();
            }
        }
        if dirty.is_empty() {
            return self.standing();
        }
        Some(self.give_up(dirty, &changed))
    }

    /// Settles a loop that hit the limit to `X` (ADR 0035 item 8): `changed` holds the nets its last delta wrote.
    fn give_up(&mut self, mut dirty: Vec<u32>, changed: &[usize]) -> Diagnostic {
        let limit = self.limit();
        let mut changed = changed.to_vec();
        let looping: Vec<u32> = changed.iter().map(|&net| net as u32 - 1).collect();
        // Name each part once, however many of its primitives were still changing.
        let culprits = self.parts_of(&looping);
        // An earlier loop may still hold its X: the warning goes on watching it too.
        self.looping.extend(looping);
        self.looping.sort_unstable();
        self.looping.dedup();
        self.murky = true;
        // Marking: what would change becomes `X` where it would change. Bits only become unknown, on nets and in
        // state, each once, so this ends.
        let mut marked = Vec::new();
        loop {
            // Everything evaluated here is evaluated again below, changed or not: an X it held from before may
            // have turned out known.
            marked.extend_from_slice(&dirty);
            if !self.delta(&mut dirty, &mut changed, true) {
                break;
            }
        }
        // Clearing: marking can leave an `X` on a primitive whose inputs turned out known. Evaluated again in the
        // normal way, nets only become more known; a flip-flop or RAM can still lose bits to a possible edge, each
        // bit once. So this ends too. Should it ever outlast the guard, marking finishes the settle, which is
        // certain to end.
        dirty = marked;
        for _ in 0..limit + 33 * self.nets.len() {
            if !self.delta(&mut dirty, &mut changed, false) {
                break;
            }
        }
        while self.delta(&mut dirty, &mut changed, true) {}
        let message = format!(
            "circuit did not settle within {limit} deltas: oscillating loop, now unknown (X)"
        );
        Diagnostic::error(Code::Unstable, message, culprits)
    }

    /// One delta: every dirty primitive reads the same values, and the writes
    /// apply after. `changed` gets the nets written, `dirty` their readers.
    /// While `marking`, a net that would change gets `X` in the bits that
    /// would. Returns false, doing nothing, when nothing is dirty.
    #[inline]
    fn delta(&mut self, dirty: &mut Vec<u32>, changed: &mut Vec<usize>, marking: bool) -> bool {
        dirty.sort_unstable();
        dirty.dedup();
        if dirty.is_empty() {
            return false;
        }
        if self.stateful {
            let known = !self.murky && !marking;
            for &p in dirty.iter() {
                // Nets stay as they are through this loop, so the two-state edge holds for every part in it.
                if !(known && self.clock_edge_known(p as usize)) {
                    self.clock_edge(p as usize, marking);
                }
            }
        }
        if !self.murky && !marking {
            // Nothing is unknown: one word a net, as before ADR 0035 (its item 11 bounds what the second costs).
            let writes: Vec<(usize, u32)> = dirty
                .iter()
                .map(|&p| (p as usize + 1, self.eval_known(p as usize)))
                .collect();
            dirty.clear();
            changed.clear();
            for (net, value) in writes {
                if self.nets[net] != value {
                    self.nets[net] = value;
                    changed.push(net);
                    dirty.extend_from_slice(&self.fanout[net]);
                }
            }
            return true;
        }
        let writes: Vec<(usize, V)> = dirty
            .iter()
            .map(|&p| (p as usize + 1, self.eval(p as usize)))
            .collect();
        dirty.clear();
        changed.clear();
        for (net, mut value) in writes {
            let old = self.get(net);
            if marking && value != old {
                value = old.join(value);
            }
            if old != value {
                self.put(net, value);
                changed.push(net);
                dirty.extend_from_slice(&self.fanout[net]);
            }
        }
        true
    }

    /// The parts of `prims`, each once, in ID order. A resolver stands for every buffer on its bus.
    fn parts_of(&self, prims: &[u32]) -> Vec<String> {
        let mut parts: Vec<u32> = prims
            .iter()
            .flat_map(|&p| {
                let prim = &self.prims[p as usize];
                let drivers = match prim.op {
                    Op::Resolve => prim.inputs.as_slice(),
                    _ => &[],
                };
                let buffers = drivers.iter().map(|&net| self.prims[net as usize - 1].part);
                std::iter::once(prim.part).chain(buffers)
            })
            .collect();
        parts.sort_unstable();
        parts.dedup();
        parts
            .iter()
            .map(|&c| self.ids[c as usize].clone())
            .collect()
    }

    /// The warning that a loop's `X` remains: while any primitive named when
    /// a settle last hit its limit still has an `X` output bit. Forgets them
    /// once none has (ADR 0035 item 8).
    fn standing(&mut self) -> Option<Diagnostic> {
        let still: Vec<u32> = self
            .looping
            .iter()
            .copied()
            .filter(|&p| {
                let net = self.get(p as usize + 1);
                net.v & net.u != 0
            })
            .collect();
        if still.is_empty() {
            self.looping.clear();
            return None;
        }
        let message = "a loop did not settle, and these outputs are still unknown (X)".to_string();
        Some(Diagnostic::warning(
            Code::Unsettled,
            message,
            self.parts_of(&still),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::description::{ComponentDesc, Connection, JunctionDesc, PortRef, Severity};

    #[test]
    #[cfg(target_pointer_width = "64")]
    fn a_primitive_is_no_larger_than_before_unknown_bits() {
        // Ticks per second follow this size (docs/performance.md, ADR 0035).
        assert_eq!(std::mem::size_of::<Prim>(), 72);
    }

    /// "component.port", or a bare junction ID.
    fn end(spec: &str) -> Endpoint {
        match spec.split_once('.') {
            Some((component, port)) => Endpoint::Port(PortRef {
                component: component.into(),
                port: port.into(),
            }),
            None => Endpoint::Junction {
                junction: spec.into(),
            },
        }
    }

    /// Components as (id, kind); wires as ("from.port", "to.port") or junction IDs,
    /// with IDs w0, w1, …. Junctions are declared with `with_junctions`.
    fn circuit(components: &[(&str, &str)], wires: &[(&str, &str)]) -> CircuitDescription {
        CircuitDescription {
            junctions: Vec::new(),
            definitions: Vec::new(),
            components: components
                .iter()
                .map(|(id, kind)| ComponentDesc {
                    id: (*id).into(),
                    kind: (*kind).into(),
                    ..Default::default()
                })
                .collect(),
            connections: wires
                .iter()
                .enumerate()
                .map(|(i, (from, to))| Connection {
                    id: format!("w{i}"),
                    from: end(from),
                    to: end(to),
                })
                .collect(),
        }
    }

    fn load(description: &CircuitDescription) -> Simulator {
        let (sim, warnings) = Simulator::load(description).expect("valid circuit");
        assert_eq!(warnings, vec![]);
        sim
    }

    fn value(sim: &Simulator, component: &str, port: &str) -> u32 {
        sim.nets()[sim.port_nets()[component][port] as usize]
    }

    fn codes(result: Result<(Simulator, Vec<Diagnostic>), Vec<Diagnostic>>) -> Vec<Code> {
        result
            .expect_err("invalid circuit")
            .iter()
            .map(|d| d.code)
            .collect()
    }

    fn and_demo() -> CircuitDescription {
        circuit(
            &[("a", "switch"), ("b", "switch"), ("g", "and"), ("l", "led")],
            &[("a.out", "g.a"), ("b.out", "g.b"), ("g.out", "l.in")],
        )
    }

    #[test]
    fn switches_and_led_follow_all_four_combinations() {
        let mut sim = load(&and_demo());
        for (a, b, led) in [(0, 0, 0), (0, 1, 0), (1, 0, 0), (1, 1, 1), (0, 1, 0)] {
            assert_eq!(sim.set_input("a", a), Ok(vec![]));
            assert_eq!(sim.set_input("b", b), Ok(vec![]));
            assert_eq!(value(&sim, "l", "in"), led, "a={a} b={b}");
            // Every wire carries its driver's value.
            assert_eq!(sim.nets()[sim.wire_nets()["w2"] as usize], led);
        }
    }

    #[test]
    fn cascade_with_fan_out() {
        // y = (a XOR b) AND a = a AND NOT b; `a` fans out to the XOR, the AND and an LED.
        let mut sim = load(&circuit(
            &[
                ("a", "switch"),
                ("b", "switch"),
                ("x", "xor"),
                ("y", "and"),
                ("la", "led"),
                ("ly", "led"),
            ],
            &[
                ("a.out", "x.a"),
                ("b.out", "x.b"),
                ("x.out", "y.a"),
                ("a.out", "y.b"),
                ("a.out", "la.in"),
                ("y.out", "ly.in"),
            ],
        ));
        for (a, b) in [(0, 0), (1, 0), (1, 1), (0, 1), (1, 0)] {
            sim.set_input("a", a).unwrap();
            sim.set_input("b", b).unwrap();
            assert_eq!(value(&sim, "la", "in"), a);
            assert_eq!(value(&sim, "ly", "in"), a & (b ^ 1), "a={a} b={b}");
        }
    }

    #[test]
    fn identities_hold() {
        let mut sim = load(&circuit(
            &[
                ("x", "switch"),
                ("one", "switch"),
                ("n1", "not"),
                ("n2", "not"),
                ("xx", "xor"),
                ("x1", "and"),
            ],
            &[
                ("x.out", "n1.in"),
                ("n1.out", "n2.in"),
                ("x.out", "xx.a"),
                ("x.out", "xx.b"),
                ("x.out", "x1.a"),
                ("one.out", "x1.b"),
            ],
        ));
        sim.set_input("one", 1).unwrap();
        for x in [0, 1, 0] {
            sim.set_input("x", x).unwrap();
            assert_eq!(value(&sim, "n2", "out"), x, "NOT(NOT x) = x");
            assert_eq!(value(&sim, "xx", "out"), 0, "x XOR x = 0");
            assert_eq!(value(&sim, "x1", "out"), x, "x AND 1 = x");
        }
    }

    #[test]
    fn compiled_result_ignores_listing_order_and_wire_direction() {
        let forward = and_demo();
        let mut reversed = and_demo();
        reversed.components.reverse();
        for wire in &mut reversed.connections {
            std::mem::swap(&mut wire.from, &mut wire.to);
        }
        let (mut a, mut b) = (load(&forward), load(&reversed));
        for sim in [&mut a, &mut b] {
            sim.set_input("a", 1).unwrap();
            sim.set_input("b", 1).unwrap();
        }
        assert_eq!(a.nets(), b.nets());
        assert_eq!(a.port_nets(), b.port_nets());
        assert_eq!(a.wire_nets(), b.wire_nets());
    }

    #[test]
    fn lone_not_settles_high_and_warns_about_its_input() {
        let (sim, warnings) = Simulator::load(&circuit(&[("n", "not")], &[])).unwrap();
        assert_eq!(value(&sim, "n", "out"), 1);
        assert_eq!(value(&sim, "n", "in"), 0);
        assert_eq!(warnings.len(), 1);
        assert_eq!(
            (warnings[0].severity, warnings[0].code),
            (Severity::Warning, Code::UnconnectedInput)
        );
    }

    #[test]
    fn oscillator_is_reported_not_hung() {
        let (mut sim, warnings) = Simulator::load(&circuit(
            &[("n", "not"), ("s", "switch")],
            &[("n.out", "n.in")],
        ))
        .unwrap();
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].code, Code::Unstable);
        assert_eq!(warnings[0].ids, vec!["n".to_string()]);
        // The loop is settled at X (ADR 0035), and the engine keeps working: a warning, which stops nothing,
        // says so after every later settle.
        let net = sim.port_nets()["n"]["out"] as usize;
        assert_eq!((sim.nets()[net], sim.unknown()[net]), (1, 1));
        let again = sim
            .set_input("s", 1)
            .unwrap()
            .into_iter()
            .next()
            .expect("still unknown");
        assert_eq!(
            (again.code, again.is_error(), again.ids),
            (Code::Unsettled, false, vec!["n".to_string()])
        );
        assert_eq!(
            sim.tick(3).into_iter().map(|d| d.code).collect::<Vec<_>>(),
            vec!(Code::Unsettled)
        );
        assert_eq!(sim.time(), 3);
        // Reset settles from zero again, and the loop is found again.
        assert_eq!(
            sim.reset().into_iter().map(|d| d.code).collect::<Vec<_>>(),
            vec!(Code::Unstable)
        );
    }

    #[test]
    fn an_unrelated_input_does_not_hide_a_live_loop() {
        // o = NAND(en, o) oscillates while en = 1; t is unrelated.
        let mut sim = load(&circuit(
            &[("en", "switch"), ("o", "nand"), ("t", "switch")],
            &[("en.out", "o.a"), ("o.out", "o.b")],
        ));
        let unstable = |r: Result<Vec<Diagnostic>, String>| {
            r.unwrap().into_iter().map(|d| d.code).collect::<Vec<_>>()
        };
        assert_eq!(unstable(sim.set_input("en", 1)), vec![Code::Unstable]);
        assert_eq!(unstable(sim.set_input("t", 1)), vec![Code::Unsettled]);
        // Disabling the loop settles it consistently: NAND(0, X) = 1, known again, and the warning goes.
        assert_eq!(unstable(sim.set_input("en", 0)), vec![]);
        assert_eq!(value(&sim, "o", "out"), 1);
        assert_eq!(value(&sim, "o", "b"), 1);
        assert_eq!(sim.unknown().iter().sum::<u32>(), 0);
        assert_eq!(unstable(sim.set_input("t", 0)), vec![]);
        // The next settle found nothing unknown, so the engine is back on its two-state path.
        assert!(!sim.murky);
    }

    #[test]
    fn an_input_can_settle_a_loop_left_unstable_by_load() {
        // o = NOR(s, o) oscillates from the all-zero start; s = 1 makes it stable.
        let (mut sim, warnings) = Simulator::load(&circuit(
            &[("s", "switch"), ("o", "nor")],
            &[("s.out", "o.a"), ("o.out", "o.b")],
        ))
        .unwrap();
        assert_eq!(warnings[0].code, Code::Unstable);
        assert_eq!(sim.set_input("s", 1), Ok(vec![]));
        assert_eq!(value(&sim, "o", "out"), 0);
    }

    #[test]
    fn stable_feedback_holds_its_value() {
        // OR with its output fed back: once set, stays set.
        let mut sim = load(&circuit(
            &[("s", "switch"), ("o", "or")],
            &[("s.out", "o.a"), ("o.out", "o.b")],
        ));
        assert_eq!(value(&sim, "o", "out"), 0);
        assert_eq!(sim.set_input("s", 1), Ok(vec![]));
        assert_eq!(value(&sim, "o", "out"), 1);
        assert_eq!(sim.set_input("s", 0), Ok(vec![]));
        assert_eq!(value(&sim, "o", "out"), 1);
    }

    #[test]
    fn a_glitch_into_a_loop_on_load_is_still_latched() {
        // From all-zero, g = n1 AND NOT n1 pulses high for one delta and the OR
        // latch o keeps it. Settled values alone would leave o at 0.
        let (sim, _) = Simulator::load(&circuit(
            &[
                ("n1", "not"),
                ("n2", "not"),
                ("g", "and"),
                ("o", "or"),
                ("l", "led"),
            ],
            &[
                ("n1.out", "n2.in"),
                ("n1.out", "g.a"),
                ("n2.out", "g.b"),
                ("g.out", "o.a"),
                ("o.out", "o.b"),
                ("o.out", "l.in"),
            ],
        ))
        .unwrap();
        assert_eq!(value(&sim, "g", "out"), 0);
        assert_eq!(value(&sim, "l", "in"), 1);
    }

    #[test]
    fn a_long_chain_loads_in_linear_time() {
        // Settling it delta by delta from all-zero took ~48 s (release) at this length.
        let n = 95_000;
        let name = |i: usize| format!("n{i}");
        let port = |i: usize, port: &str| {
            Endpoint::Port(PortRef {
                component: name(i),
                port: port.into(),
            })
        };
        let description = CircuitDescription {
            components: (0..n)
                .map(|i| ComponentDesc {
                    id: name(i),
                    kind: "not".into(),
                    ..Default::default()
                })
                .collect(),
            connections: (1..n)
                .map(|i| Connection {
                    id: format!("w{i}"),
                    from: port(i - 1, "out"),
                    to: port(i, "in"),
                })
                .collect(),
            ..Default::default()
        };
        let start = std::time::Instant::now();
        let (sim, _) = Simulator::load(&description).unwrap();
        let elapsed = start.elapsed();
        assert_eq!(value(&sim, &name(0), "out"), 1);
        assert_eq!(value(&sim, &name(n - 1), "out"), 0);
        // Quadratic loading took ~48 s in release, far longer in debug; linear
        // takes ~1 s in debug, so slow machines keep plenty of room.
        let bound = if cfg!(debug_assertions) { 20 } else { 2 };
        assert!(elapsed.as_secs() < bound, "load took {elapsed:?}");
    }

    #[test]
    fn duplicate_wire_ids_are_rejected() {
        let mut description = circuit(
            &[("a", "switch"), ("b", "switch"), ("g", "and")],
            &[("a.out", "g.a"), ("b.out", "g.b")],
        );
        description.connections[1].id = "w0".into();
        assert_eq!(
            codes(Simulator::load(&description)),
            vec![Code::DuplicateId]
        );
    }

    #[test]
    fn invalid_components_are_rejected() {
        let result = Simulator::load(&circuit(
            &[("a", "switch"), ("a", "led"), ("z", "flux")],
            &[],
        ));
        assert_eq!(codes(result), vec![Code::DuplicateId, Code::UnknownKind]);
    }

    #[test]
    fn invalid_wires_are_rejected() {
        let parts = [("a", "switch"), ("b", "switch"), ("g", "and"), ("l", "led")];
        let cases = [
            (("a.out", "nope.in"), Code::UnknownComponent),
            (("a.out", "g.c"), Code::UnknownPort),
            (("a.out", "b.out"), Code::OutputToOutput),
            (("g.a", "l.in"), Code::InputToInput),
        ];
        for (wire, code) in cases {
            assert_eq!(
                codes(Simulator::load(&circuit(&parts, &[wire]))),
                vec![code],
                "{wire:?}"
            );
        }
        let two_drivers = circuit(&parts, &[("a.out", "g.a"), ("b.out", "g.a")]);
        let errors = Simulator::load(&two_drivers).unwrap_err();
        assert_eq!(errors[0].code, Code::MultipleDrivers);
        assert_eq!(errors[0].ids, vec!["g", "w0", "w1"]);
    }

    #[test]
    fn duplicate_wire_from_same_output_is_allowed() {
        let (sim, _) = Simulator::load(&circuit(
            &[("a", "switch"), ("l", "led")],
            &[("a.out", "l.in"), ("a.out", "l.in")],
        ))
        .expect("redundant wire is valid");
        assert_eq!(sim.wire_nets()["w0"], sim.wire_nets()["w1"]);
    }

    #[test]
    fn set_input_rejects_non_switches() {
        let mut sim = load(&and_demo());
        assert!(sim.set_input("g", 1).is_err());
        assert!(sim.set_input("missing", 1).is_err());
    }

    fn with_junctions(mut description: CircuitDescription, ids: &[&str]) -> CircuitDescription {
        description.junctions = ids
            .iter()
            .map(|id| JunctionDesc {
                id: (*id).into(),
                ..Default::default()
            })
            .collect();
        description
    }

    #[test]
    fn a_junction_fans_one_output_out_and_every_wire_reports_its_net() {
        // a ─ j ─┬─ g.a
        //        └─ g.b   (and the LED reads g)
        let description = with_junctions(
            circuit(
                &[("a", "switch"), ("g", "and"), ("l", "led")],
                &[
                    ("a.out", "j"),
                    ("j", "g.a"),
                    ("g.b", "j"),
                    ("g.out", "l.in"),
                ],
            ),
            &["j"],
        );
        let mut sim = load(&description);
        for a in [0, 1] {
            sim.set_input("a", a).unwrap();
            assert_eq!(value(&sim, "l", "in"), a, "a AND a = a");
            for wire in ["w0", "w1", "w2"] {
                assert_eq!(sim.nets()[sim.wire_nets()[wire] as usize], a, "{wire}");
            }
        }
    }

    #[test]
    fn junctions_chain_and_a_dangling_branch_reads_zero() {
        // a ─ j1 ─ j2 ─ l, plus a stub j2 ─ j3 and an input n.in on its own branch j4.
        let description = with_junctions(
            circuit(
                &[("a", "switch"), ("l", "led"), ("n", "not"), ("m", "led")],
                &[
                    ("a.out", "j1"),
                    ("j1", "j2"),
                    ("j2", "l.in"),
                    ("j2", "j3"),
                    ("n.in", "j4"),
                    ("n.out", "m.in"),
                ],
            ),
            &["j1", "j2", "j3", "j4"],
        );
        let (mut sim, warnings) = Simulator::load(&description).expect("valid circuit");
        assert_eq!(
            warnings
                .iter()
                .map(|d| (d.code, d.ids.clone()))
                .collect::<Vec<_>>(),
            vec![(Code::UnconnectedInput, vec!["n".to_string()])]
        );
        assert_eq!(sim.wire_nets()["w4"], GROUND);
        sim.set_input("a", 1).unwrap();
        assert_eq!(value(&sim, "l", "in"), 1);
        assert_eq!(
            sim.nets()[sim.wire_nets()["w3"] as usize],
            1,
            "the stub is on a's net"
        );
        assert_eq!(value(&sim, "m", "in"), 1, "NOT of an unconnected input");
    }

    #[test]
    fn nets_joined_through_junctions_are_checked_as_a_whole() {
        let parts = [("a", "switch"), ("b", "switch"), ("g", "and"), ("l", "led")];
        let cases = [
            (
                vec![("a.out", "j"), ("j", "b.out")],
                Code::OutputToOutput,
                vec!["w0", "w1"],
            ),
            (
                vec![("g.a", "j"), ("j", "l.in")],
                Code::InputToInput,
                vec!["w0", "w1"],
            ),
            (
                vec![("a.out", "j"), ("b.out", "k"), ("j", "g.a"), ("k", "g.a")],
                Code::MultipleDrivers,
                vec!["g", "w0", "w1", "w2", "w3"],
            ),
            (vec![("a.out", "gone")], Code::UnknownJunction, vec!["w0"]),
        ];
        for (wires, code, ids) in cases {
            let description = with_junctions(circuit(&parts, &wires), &["j", "k"]);
            let errors = Simulator::load(&description).unwrap_err();
            assert_eq!(
                errors
                    .iter()
                    .map(|d| (d.code, d.ids.clone()))
                    .collect::<Vec<_>>(),
                vec![(code, ids.iter().map(|id| id.to_string()).collect())],
                "{wires:?}"
            );
        }
        // Errors come out in the same order whichever way each wire was drawn.
        let forward = circuit(&parts, &[("b.out", "g.out"), ("g.a", "l.in")]);
        let backward = circuit(&parts, &[("g.out", "b.out"), ("l.in", "g.a")]);
        assert_eq!(
            codes(Simulator::load(&forward)),
            codes(Simulator::load(&backward))
        );
        assert_eq!(
            codes(Simulator::load(&forward)),
            vec![Code::OutputToOutput, Code::InputToInput] // b.out is an earlier port than g.a
        );

        let clash = with_junctions(circuit(&parts, &[]), &["j", "j", "g"]);
        assert_eq!(
            codes(Simulator::load(&clash)),
            vec![Code::DuplicateId, Code::DuplicateId]
        );
    }

    #[test]
    fn a_second_loop_does_not_make_the_engine_forget_the_first() {
        let mut sim = load(&circuit(
            &[
                ("e1", "switch"),
                ("x1", "nand"),
                ("e2", "switch"),
                ("x2", "nand"),
            ],
            &[
                ("e1.out", "x1.a"),
                ("x1.out", "x1.b"),
                ("e2.out", "x2.a"),
                ("x2.out", "x2.b"),
            ],
        ));
        let report = |r: Result<Vec<Diagnostic>, String>| {
            r.unwrap()
                .into_iter()
                .map(|d| (d.code, d.ids))
                .collect::<Vec<_>>()
        };
        let named = |code, id: &str| vec![(code, vec![id.to_string()])];
        assert_eq!(report(sim.set_input("e1", 1)), named(Code::Unstable, "x1"));
        assert_eq!(report(sim.set_input("e2", 1)), named(Code::Unstable, "x2"));
        // The second loop broken, the first is still X, and still warned about.
        assert_eq!(report(sim.set_input("e2", 0)), named(Code::Unsettled, "x1"));
        assert_eq!(
            sim.tick(1).into_iter().map(|d| d.ids).collect::<Vec<_>>(),
            vec!(vec!["x1".to_string()])
        );
        assert_eq!(report(sim.set_input("e1", 0)), vec![]);
    }

    #[test]
    fn a_value_is_written_as_the_readout_writes_it() {
        // Upper-case hex; a digit with an unknown bit is X, one whose bits are all Z is Z (ADR 0044 item 2).
        let hex = |v, u, width| hex(V { v, u }, width);
        assert_eq!(hex(0x2c, 0, 8), "0x2C");
        assert_eq!(hex(1, 0, 1), "0x1");
        assert_eq!(hex(0x1f, 0x01, 8), "0x1X");
        assert_eq!(hex(0x10, 0x0f, 8), "0x1Z");
        assert_eq!(hex(0x10, 0x0e, 8), "0x1X", "some bits Z, one known: X");
        assert_eq!(
            hex(0, 0x10, 5),
            "0xZ0",
            "the top digit of 5 bits has one bit"
        );
    }

    /// A small generator, the same on every machine.
    struct Rng(u64);

    impl Rng {
        fn below(&mut self, n: u32) -> u32 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (self.0 >> 33) as u32 % n
        }
    }

    /// A random circuit of every kind of primitive, wired at random, feedback included; its switches and LEDs.
    fn random(rng: &mut Rng) -> (CircuitDescription, Vec<String>, Vec<String>) {
        use serde_json::json;
        let (mut parts, mut wires) = (Vec::new(), Vec::new());
        // Outputs of one bit and of two, and inputs with their widths.
        let (mut one, mut two, mut inputs) = (Vec::new(), Vec::new(), Vec::new());
        let (mut switches, mut leds) = (Vec::new(), Vec::new());
        for i in 0..3 + rng.below(12) {
            let id = format!("p{i:02}");
            let port = |name: &str| format!("{id}.{name}");
            let kind = match rng.below(100) {
                0..=11 => "switch",
                12..=16 => "clock",
                17..=24 => "not",
                25..=32 => "and",
                33..=40 => "nand",
                41..=46 => "or",
                47..=54 => "nor",
                55..=60 => "xor",
                61..=64 => "xnor",
                65..=78 => "dff",
                79..=85 => "ram",
                86..=89 => "rom",
                90..=94 => "merge",
                _ => "split",
            };
            let mut part = json!({ "id": id, "kind": kind });
            match kind {
                "switch" | "clock" => one.push(port("out")),
                "not" => {
                    inputs.push((port("in"), 1));
                    one.push(port("out"));
                }
                "dff" => {
                    inputs.extend([(port("d"), 1), (port("clk"), 1)]);
                    one.push(port("q"));
                }
                "ram" | "rom" => {
                    inputs.push((port("addr"), 2));
                    if kind == "ram" {
                        inputs.extend([(port("din"), 1), (port("we"), 1), (port("clk"), 1)]);
                    } else {
                        part["data"] =
                            json!([rng.below(2), rng.below(2), rng.below(2), rng.below(2)]);
                    }
                    part["width"] = json!(1);
                    part["addressWidth"] = json!(2);
                    one.push(port("out"));
                }
                "merge" => {
                    inputs.extend([(port("f0"), 1), (port("f1"), 1)]);
                    part["fields"] = json!([1, 1]);
                    two.push(port("out"));
                }
                "split" => {
                    inputs.push((port("in"), 2));
                    part["fields"] = json!([1, 1]);
                    one.extend([port("f0"), port("f1")]);
                }
                _ => {
                    inputs.extend([(port("a"), 1), (port("b"), 1)]);
                    one.push(port("out"));
                }
            }
            if kind == "switch" {
                switches.push(id.clone());
            }
            parts.push(part);
        }
        for i in 0..2 {
            let id = format!("z{i}");
            inputs.push((format!("{id}.in"), 1));
            parts.push(json!({ "id": id, "kind": "led" }));
            leds.push(id);
        }
        let end = |spec: &str| {
            let (component, port) = spec.split_once('.').unwrap();
            json!({ "component": component, "port": port })
        };
        for (i, (port, width)) in inputs.iter().enumerate() {
            let pool = if *width == 1 { &one } else { &two };
            // Some inputs stay unconnected.
            if pool.is_empty() || rng.below(12) == 0 {
                continue;
            }
            let from = &pool[rng.below(pool.len() as u32) as usize];
            wires.push(json!({ "id": format!("w{i}"), "from": end(from), "to": end(port) }));
        }
        let description = json!({ "components": parts, "connections": wires });
        (serde_json::from_value(description).unwrap(), switches, leds)
    }

    /// Everything a simulator holds that a later command could show.
    fn dump(sim: &Simulator) -> String {
        let mut text = format!("{:?} {:?} t{} ", sim.nets, sim.unknown, sim.time);
        for prim in &sim.prims {
            match &prim.op {
                Op::Dff { clk_was } => {
                    text += &format!("D{clk_was:?},{},{} ", prim.state, prim.unknown)
                }
                Op::Ram { memory, clk_was } => {
                    let unknown: Vec<u32> = (0..memory.cells.len())
                        .map(|at| memory.unknown.get(at).copied().unwrap_or(0))
                        .collect();
                    text += &format!("R{clk_was:?},{:?},{unknown:?} ", memory.cells)
                }
                _ => {}
            }
        }
        text + &format!("{:?}", sim.waves())
    }

    #[test]
    fn the_two_state_path_and_the_two_word_path_agree_on_random_circuits() {
        // The engine runs two-state code while nothing is unknown (ADR 0035 item 11). Here every command runs on
        // two simulators, one of them forced onto the two-word path throughout: results and state must match, and
        // each net must be what its primitive evaluates to.
        let mut loops = 0;
        for seed in 0..400 {
            let mut rng = Rng(seed * 7919 + 13);
            let (description, switches, leds) = random(&mut rng);
            FORCE.with(|force| force.set(false));
            let Ok((mut fast, _)) = Simulator::load(&description) else {
                continue;
            };
            FORCE.with(|force| force.set(true));
            let mut slow = Simulator::load(&description).expect("it loaded once").0;
            for step in 0..40 {
                let (op, count) = (rng.below(20), 1 + u64::from(rng.below(5)));
                let pick = |rng: &mut Rng| {
                    (
                        rng.below(switches.len().max(1) as u32) as usize,
                        rng.below(2),
                    )
                };
                let (first, second) = (pick(&mut rng), pick(&mut rng));
                let led = fast.port_nets()[&leds[rng.below(2) as usize]]["in"];
                let run = |sim: &mut Simulator, force: bool| -> String {
                    FORCE.with(|f| f.set(force));
                    match op {
                        0..=8 if !switches.is_empty() => {
                            let mut values = vec![(switches[first.0].as_str(), first.1)];
                            if op > 5 && second.0 != first.0 {
                                values.push((switches[second.0].as_str(), second.1));
                            }
                            format!("set {:?}", sim.set_inputs(&values))
                        }
                        9..=14 => format!("tick {:?}", sim.tick(count)),
                        15 => format!("reset {:?}", sim.reset()),
                        16 | 17 => {
                            let (next, warnings) =
                                Simulator::load_keeping(&description, sim).unwrap();
                            *sim = next;
                            format!("keep {warnings:?}")
                        }
                        18 => format!("until {:?}", sim.tick_until(count, led)),
                        _ => format!("step {:?}", sim.step_cycle()),
                    }
                };
                let (a, b) = (run(&mut fast, false), run(&mut slow, true));
                loops += usize::from(a.contains("Unstable"));
                assert_eq!(a, b, "seed {seed}, step {step}: results");
                assert_eq!(dump(&fast), dump(&slow), "seed {seed}, step {step}: state");
                if !fast.murky {
                    assert!(
                        fast.unknown.iter().all(|&u| u == 0),
                        "seed {seed}, step {step}"
                    );
                }
                for p in 0..slow.prims.len() {
                    assert_eq!(
                        slow.eval(p),
                        slow.get(p + 1),
                        "seed {seed}, step {step}: primitive {p}"
                    );
                }
            }
        }
        FORCE.with(|force| force.set(false));
        assert!(
            loops > 100,
            "the circuits hit the delta limit {loops} times: too few to test it"
        );
    }
    /// One command, run whole on `whole` and with its settle held on `held` (ADR 0048): stepped to the end, or
    /// stepped part way and then finished by the next command, which `next` picks. Every report, in order.
    fn both(
        whole: &mut Simulator,
        held: &mut Simulator,
        op: u32,
        values: &[(&str, u32)],
        later: &[(&str, u32)],
        next: u32,
        part: u32,
    ) -> (Vec<Diagnostic>, Vec<Diagnostic>) {
        let mut a = match op {
            0 => whole.set_inputs(values).unwrap(),
            _ => whole.tick(1),
        };
        let mut b = match op {
            0 => {
                assert_eq!(held.hold_inputs(values).unwrap(), vec![]);
                // 4: no delta run at all before the next command.
                if part == 4 {
                    Vec::new()
                } else {
                    stepped_part(held, part)
                }
            }
            _ => stepped_part(held, part % 4),
        };
        match next {
            0 => {
                a.extend(whole.tick(1));
                b.extend(held.tick(1));
            }
            1 => {
                a.extend(whole.step_cycle());
                b.extend(held.step_cycle());
            }
            2 => {
                // A held settle is dropped, its report with it: both start again from all-zero nets.
                if held.held().is_some() {
                    a.clear();
                }
                a.extend(whole.reset());
                b.extend(held.reset());
            }
            3 => {
                let net = whole.traces.first().map_or(0, |t| t.net);
                a.extend(format_until(whole.tick_until(3, net)));
                b.extend(format_until(held.tick_until(3, net)));
            }
            4 => {
                a.extend(whole.set_inputs(later).unwrap());
                b.extend(held.set_inputs(later).unwrap());
            }
            5 => {
                // Another change held while one is: it finishes the first, then holds its own.
                a.extend(whole.set_inputs(later).unwrap());
                b.extend(held.hold_inputs(later).unwrap());
                b.extend(held.finish());
            }
            // Nothing follows: whatever is left of the held settle is finished.
            _ => b.extend(held.finish()),
        }
        (a, b)
    }

    /// `until`'s diagnostics, then a warning carrying what else it says, so a difference in it fails the comparison.
    fn format_until(until: Until) -> Vec<Diagnostic> {
        let note = Diagnostic::warning(
            Code::Unsettled,
            format!("{} ticks, rose {}", until.ticks, until.rose),
            vec![],
        );
        until
            .diagnostics
            .into_iter()
            .chain(std::iter::once(note))
            .collect()
    }

    /// Up to `part` deltas of a held settle (all of it if `part` is 0); the report if one ended it. The first step
    /// starts a tick when nothing is held.
    fn stepped_part(sim: &mut Simulator, part: u32) -> Vec<Diagnostic> {
        let mut report = sim.step_delta();
        for _ in 1..if part == 0 { u32::MAX } else { part } {
            if sim.held().is_none() {
                break;
            }
            report = sim.step_delta();
        }
        report
    }

    #[test]
    fn a_settle_run_one_delta_at_a_time_ends_where_a_whole_one_does() {
        // ADR 0048 item 5: on both paths, every command run whole on one simulator and held and stepped on another,
        // part way or to the end, leaves the same state, records and report.
        let mut loops = 0;
        for force in [false, true] {
            for seed in 0..300 {
                let mut rng = Rng(seed * 104_729 + 7);
                let (description, switches, _) = random(&mut rng);
                FORCE.with(|f| f.set(force));
                let Ok((mut whole, _)) = Simulator::load(&description) else {
                    continue;
                };
                let mut held = Simulator::load(&description).expect("it loaded once").0;
                let nets: Vec<u32> = (1..whole.nets.len() as u32).take(3).collect();
                whole.watch(&nets).unwrap();
                held.watch(&nets).unwrap();
                for step in 0..30 {
                    // 0 sets a switch, 1 ticks.
                    let op = if switches.is_empty() { 1 } else { rng.below(2) };
                    let pick = rng.below(switches.len().max(1) as u32) as usize;
                    let value = rng.below(2);
                    let values: Vec<(&str, u32)> = switches
                        .get(pick)
                        .map(|s| (s.as_str(), value))
                        .into_iter()
                        .collect();
                    let (next, part) = (rng.below(8), rng.below(5));
                    if op == 1 && held.clocks.is_empty() {
                        // No clock: a step with nothing held changes nothing, time included.
                        let before = dump(&held);
                        assert_eq!(held.step_delta(), vec![]);
                        assert_eq!(dump(&held), before, "seed {seed}, step {step}");
                        continue;
                    }
                    let later: Vec<(&str, u32)> = values
                        .iter()
                        .map(|&(id, v)| (id, v ^ rng.below(2)))
                        .collect();
                    let (a, b) = both(&mut whole, &mut held, op, &values, &later, next, part);
                    loops += usize::from(a.iter().any(Diagnostic::is_error));
                    assert_eq!(
                        a, b,
                        "seed {seed}, step {step}, force {force}, op {op}, next {next}, part {part}: reports"
                    );
                    assert_eq!(
                        dump(&whole),
                        dump(&held),
                        "seed {seed}, step {step}, force {force}: state"
                    );
                }
            }
        }
        FORCE.with(|f| f.set(false));
        assert!(
            loops > 20,
            "the delta limit was reached {loops} times: too few to test it"
        );
    }
}
