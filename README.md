<div align="center">

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/clockyard-mark-light.svg">
  <img src="docs/assets/clockyard-mark.svg" alt="Clockyard logo" width="88" height="88">
</picture>

# Clockyard

**Build computers from their very first pulse.**

Wire gates into adders, adders into a CPU, then write a program
and watch your own hardware run it, one clock edge at a time.

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#license)
[![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-orange)](docs/roadmap.md)
[![Engine: Rust → WASM](https://img.shields.io/badge/engine-Rust%20%E2%86%92%20WASM-b7410e?logo=rust)](crates/sim-core)
[![UI: React + PixiJS](https://img.shields.io/badge/UI-React%20%2B%20PixiJS-61dafb?logo=react&logoColor=white)](apps/web)
[![No backend](https://img.shields.io/badge/backend-none-2ea44f)](#how-it-works)

[Getting started](#getting-started) ·
[Features](#features) ·
[How it works](#how-it-works) ·
[Roadmap](docs/roadmap.md) ·
[Contributing](CONTRIBUTING.md)

<br>

<img src="docs/assets/demo-catch-2.gif" alt="Catch 2 running on the bundled Reference CPU 2: a block falls on the simulated screen, the keyboard moves the paddle under it, and the two hex digits count the score" width="900">

<sub><i>Catch 2, a small game running on Reference CPU 2. Every pixel, register and instruction
goes through simulated gates and wires; there is no software CPU behind it.</i></sub>

</div>

---

## What is it?

Clockyard is an open-source digital logic and computer-building sandbox that
runs entirely in your browser. Computers are usually black boxes. Here every
layer is something you build, inspect and change:

| | Layer | What you do |
|---|---|---|
| 🔌 | **Digital playground** | Place switches, gates and LEDs, and watch signals propagate. |
| ⚙️ | **Hardware workshop** | Build clocks, flip-flops, registers, counters, ALUs, RAM and ROM, with correct sequential semantics. |
| 🖥️ | **Computer lab** | Build a CPU from those parts, assemble a program into its ROM, and step through it while you inspect the program counter, registers, buses and control signals. |

No accounts, no servers, no cloud. Your projects stay in your browser.

<div align="center">
<img src="docs/assets/demo-4-bit-adder.gif" alt="The 4-bit adder example: switches turn on one by one and the sum LEDs light as the carry ripples through four full adders" width="640">
<br>
<sub><i>A 4-bit adder built from four full-adder components. Flip a switch and the carry ripples through.</i></sub>
</div>

## Features

> **Status: pre-alpha.** Phases 0–10 are done.
> See the [roadmap](docs/roadmap.md) for what is in.

- **Gates to buses.** AND, OR, XOR, NAND, NOR, XNOR, NOT, tri-state buffers,
  splitters, mergers and named net labels, with multi-bit wires up to 32 bits.
- **Sequential logic.** Clocks, D flip-flops, registers, ROM and RAM, with
  run, step, reset, speeds up to 10,000 Hz and "run until an LED lights".
- **Custom components.** Select part of a circuit and make it a component, then
  reuse it anywhere, open it on its own sheet, or look inside one while the
  circuit around it runs.
- **Devices.** A keyboard, push buttons, seven-segment displays and a pixel
  screen, mapped into a CPU's memory.
- **A first computer.** Five chips and a program ROM, seven instructions, one a
  clock cycle: look inside each chip as it runs, then add an instruction.
- **Four reference CPUs.** Three 8-bit machines and a 16-bit one, built from
  Clockyard parts and programmed in assembly in the ROM inspector; the last two
  have four registers on two tri-state buses.
- **Games on real hardware.** Catch and Catch 2 run on the reference CPUs,
  through the simulated components.
- **Waveforms.** Record signals over time and read any tick with a cursor.
- **Twenty challenges.** From an inverter to a CPU of your own, a program
  that draws on the screen, a register file on one bus, a 16-bit ALU and
  programs that write through a pointer, each checked by behavioural tests.
- **Honest simulation.** Four-state signals, bounded settling, and a
  diagnostic instead of a hang when a loop oscillates.
- **Share without a server.** Export a project file, or copy a link that
  carries the whole circuit in its URL fragment.

<div align="center">
<img src="docs/assets/reference-cpu.png" alt="The Reference CPU example open in the editor: sheets for devices, clock, fetch, memory and I/O, control, jumps, registers and the ALU" width="900">
<br>
<sub><i>The bundled Reference CPU, laid out on one sheet you can read: fetch, control, registers, ALU, memory and I/O.</i></sub>
</div>

## Getting started

**Prerequisites:** Node.js 22.18+ or 24.2+, pnpm 10, a stable Rust toolchain
with the `wasm32-unknown-unknown` target, and the `wasm-bindgen` CLI matching
the crate pin.

```bash
rustup target add wasm32-unknown-unknown
```

```bash
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

Then install and run:

```bash
pnpm install
```

```bash
pnpm dev
```

`pnpm dev` builds the WASM engine and starts Vite: the editor is at <http://localhost:5173/simulator/>.
Open **Learn → Examples** and pick anything from an AND gate to a 16-bit multiplication.

| Command | What it does |
|---|---|
| `pnpm dev` | Build the engine and start the dev server |
| `pnpm wasm` | Rebuild the engine after changing Rust code (the page reloads) |
| `pnpm build` | Produce a static site in `apps/web/dist` |
| `pnpm test` | Rust and web unit tests |
| `pnpm test:e2e` | Browser tests with Playwright |
| `pnpm verify` | Every check, as the pre-push hook runs it |

[CONTRIBUTING.md](CONTRIBUTING.md) has the full setup and every check `pnpm verify` runs.

## How it works

```
┌──────────────────────── Browser main thread ────────────────────────┐
│  React shell (panels, toolbar, inspector)                           │
│  PixiJS canvas (components, wires, signal colors, pan/zoom)         │
│  Circuit document (editable design, undo/redo, save/load)           │
└───────────────┬─────────────────────────────────────▲───────────────┘
                │ circuit description, commands       │ signal values,
                ▼                                     │ diagnostics
┌──────────────────────────── Web Worker ─────────────┴───────────────┐
│  sim-wasm  — thin wasm-bindgen adapter                              │
│  sim-core  — Rust engine: validate, elaborate, simulate             │
└─────────────────────────────────────────────────────────────────────┘
```

Two representations are kept strictly apart:

- **Circuit document**: what you design. Component instances, positions,
  orientations, wires, labels and custom component definitions, as versioned
  JSON that is portable across machines.
- **Compiled netlist**: what the engine runs. A flat graph of primitive
  components and nets, produced by validating and elaborating the document,
  with no coordinates and no visuals.

The Rust engine is the single source of truth for simulation behaviour; the UI
only renders what the engine reports. A user-built CPU runs through the actual
simulated components and wires, and Clockyard never swaps in a hidden software
emulator. Details: [architecture](docs/architecture.md) and
[simulation model](docs/simulation-model.md).

### Tech stack

| Area | Choice |
|------|--------|
| App | React, TypeScript (strict), Vite |
| Canvas | PixiJS |
| State | Zustand (document store) |
| Engine | Rust → WebAssembly via `wasm-bindgen`, hosted in a Web Worker |
| Storage | Projects in the browser's IndexedDB, as JSON project files ([ADR 0029](docs/decisions/0029-local-persistence.md)) |
| Tooling | pnpm, Cargo, Vitest, Playwright, ESLint, rustfmt, Clippy, pre-push hook |

Exact versions are pinned in `package.json` and `Cargo.toml` (see
[ADR 0007](docs/decisions/0007-frontend-stack.md)).

### Repository layout

```
clockyard/
├── apps/web/          Browser app (React + PixiJS + worker)
├── crates/sim-core/   Pure Rust simulation engine
├── crates/sim-wasm/   WASM adapter over sim-core
├── crates/asm/        Assembler for the reference CPUs' programs, and for instruction sets of your own
├── examples/          Example project files (also test fixtures)
├── challenges/        Challenges, their solutions and starters (ADR 0025)
├── benchmarks/        Benchmark circuits (ADR 0030)
├── scripts/           Generators, the WASM build and the license check
├── promo/             Source of the film on the about page, with its own lockfile
└── docs/              Architecture, simulation model, roadmap, ADRs, project brief
```

## Documentation

| | |
|---|---|
| [Project brief](docs/brief.md) | Product vision and engineering instructions |
| [Architecture](docs/architecture.md) | Components, boundaries, data flow |
| [Simulation model](docs/simulation-model.md) | Signals, settling, clocks, determinism |
| [First computer](docs/first-computer.md) · [Reference CPU](docs/reference-cpu.md) · [Reference CPU 2](docs/reference-cpu-2.md) · [Reference CPU 3](docs/reference-cpu-3.md) · [Reference CPU 4](docs/reference-cpu-4.md) · [An instruction set of your own](docs/instruction-sets.md) | The bundled computers and their instruction sets |
| [Roadmap](docs/roadmap.md) | Phases and acceptance criteria |
| [Decisions](docs/decisions/) | Architecture decision records |

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and
please read the [code of conduct](CODE_OF_CONDUCT.md). Report security issues
as described in the [security policy](SECURITY.md).

## Inspirations

Clockyard learns from Sebastian Lague's Digital Logic Sim, Turing Complete,
Nand2Tetris, Logisim Evolution, Ben Eater's breadboard computer, Zachtronics
puzzles and Factorio. It shares no code, artwork or branding with any of them.

## License

Dual-licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option. The packages it ships keep their own licenses, listed with
their texts in `third-party-licenses.txt`, which the build carries; the IBM
Plex fonts are under the SIL Open Font License 1.1.

Unless you explicitly state otherwise, any contribution intentionally submitted
for inclusion in the work by you, as defined in the Apache-2.0 license, shall be
dual licensed as above, without any additional terms or conditions.
