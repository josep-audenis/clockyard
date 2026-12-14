//! Reference CPU 3's model, written from `docs/reference-cpu-3.md` and the pages it keeps from
//! (`docs/reference-cpu.md` for the I/O and timing, `docs/reference-cpu-2.md` for the stack), apart
//! from the first two CPUs' models: `cpu3.rs` holds results worked out by hand to it, and (ADR 0045
//! step 3) the circuit.

/// The machine state the page defines.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct State {
    pub pc: u8,
    pub ir: u16,
    /// `R0` to `R3`.
    pub r: [u8; 4],
    pub out: u8,
    pub z: bool,
    pub c: bool,
    pub t: bool,
    pub h: bool,
    /// The stack pointer, 4 bits.
    pub sp: u8,
    pub stack: [u8; 16],
    pub ram: Vec<u8>,
    pub sptr: u8,
    pub hex: u8,
    pub screen: Vec<u8>,
}

impl State {
    /// `RAM[x]` as a load sees it: RAM up to 0xEF, devices above.
    fn data(&self, x: u8, key: u8) -> u8 {
        match x {
            0xFF => key,
            0xFE => self.sptr,
            0xFD => self.screen[usize::from(self.sptr)],
            0xFC => self.hex,
            0xF0..=0xFB => 0,
            _ => self.ram[usize::from(x)],
        }
    }

    /// `RAM[x] ← value` as a store does it.
    fn store(&mut self, x: u8, value: u8) {
        match x {
            0xFE => self.sptr = value,
            0xFD => self.screen[usize::from(self.sptr)] = value,
            0xFC => self.hex = value,
            0xF0..=0xFF => {}
            _ => self.ram[usize::from(x)] = value,
        }
    }

    /// `r ← value`, and "set": `Z` from the value written.
    fn write(&mut self, r: usize, value: u8) {
        self.r[r] = value;
        self.z = value == 0;
    }
}

/// The specification as code: one call to `cycle` is one clock cycle.
pub struct Model {
    rom: Vec<u16>,
    pub state: State,
    /// The key held during the next cycle.
    pub key: u8,
}

impl Model {
    pub fn new(program: &[u16]) -> Model {
        Model {
            rom: program.to_vec(),
            state: State {
                pc: 0,
                ir: 0,
                r: [0; 4],
                out: 0,
                z: false,
                c: false,
                t: false,
                h: false,
                sp: 0,
                stack: [0; 16],
                ram: vec![0; 256],
                sptr: 0,
                hex: 0,
                screen: vec![0; 256],
            },
            key: 0,
        }
    }

    pub fn cycle(&mut self) {
        let s = &mut self.state;
        if s.h {
            return;
        }
        if !s.t {
            // Fetch.
            s.ir = self.rom.get(usize::from(s.pc)).copied().unwrap_or(0);
            s.pc = s.pc.wrapping_add(1);
            s.t = true;
            return;
        }
        // Execute: every field read from IR as the page lays it out.
        s.t = false;
        let ir = s.ir;
        let r = usize::from((ir >> 10) & 3);
        let rs = usize::from((ir >> 8) & 3);
        let n = (ir & 0xFF) as u8;
        // Both operands as they were before the instruction, even when r = s.
        let (a, b) = (s.r[r], s.r[rs]);
        let key = self.key;
        let add = |s: &mut State, x: u8, y: u8| {
            let sum = u16::from(x) + u16::from(y);
            s.c = sum > 0xFF;
            sum as u8
        };
        // "No borrow": C if x >= y, unsigned.
        let sub = |s: &mut State, x: u8, y: u8| {
            s.c = x >= y;
            x.wrapping_sub(y)
        };
        match ir >> 12 {
            0x1 => s.write(r, n),
            0x2 => {
                let value = s.data(n, key);
                s.write(r, value);
            }
            0x3 => s.store(n, a),
            0x4 => {
                let value = s.data(b, key);
                s.write(r, value);
            }
            0x5 => s.store(b, a),
            0x6 => match ir & 0xF {
                0 => s.write(r, b),
                1 => {
                    let value = add(s, a, b);
                    s.write(r, value);
                }
                2 => {
                    let value = sub(s, a, b);
                    s.write(r, value);
                }
                3 => s.write(r, a & b),
                4 => s.write(r, a | b),
                5 => s.write(r, a ^ b),
                6 => {
                    let value = sub(s, a, b);
                    s.z = value == 0;
                }
                7 => {
                    s.c = a & 0x80 != 0;
                    s.write(r, a << 1);
                }
                8 => {
                    s.c = a & 1 != 0;
                    s.write(r, a >> 1);
                }
                // Reserved: nothing.
                _ => {}
            },
            0x7 => {
                let value = add(s, a, n);
                s.write(r, value);
            }
            0x8 => {
                let value = sub(s, a, n);
                s.write(r, value);
            }
            0x9 => {
                let value = sub(s, a, n);
                s.z = value == 0;
            }
            0xA => s.write(r, a & n),
            0xB => {
                let taken = match (ir >> 8) & 0xF {
                    0 => true,
                    1 => s.z,
                    2 => !s.z,
                    3 => s.c,
                    4 => !s.c,
                    // Reserved: never taken.
                    _ => false,
                };
                if taken {
                    s.pc = n;
                }
            }
            0xC => {
                // The PC is already the address after the CALL; SP as it was.
                s.stack[usize::from(s.sp)] = s.pc;
                s.sp = (s.sp + 1) & 0xF;
                s.pc = n;
            }
            0xD => {
                s.sp = s.sp.wrapping_sub(1) & 0xF;
                s.pc = s.stack[usize::from(s.sp)];
            }
            0xE => s.out = a,
            0xF => s.h = true,
            // NOP.
            _ => {}
        }
    }

    /// Cycles until halted or `limit` cycles have run; the cycles run.
    pub fn run(&mut self, limit: usize) -> usize {
        let mut cycles = 0;
        while !self.state.h && cycles < limit {
            self.cycle();
            cycles += 1;
        }
        cycles
    }
}
