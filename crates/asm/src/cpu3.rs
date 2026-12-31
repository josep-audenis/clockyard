//! Assembler and disassembler for Reference CPU 3 (`docs/reference-cpu-3.md`,
//! ADR 0045): four registers, operands separated by commas. Labels, comments,
//! numbers and the ROM's size are the reference CPU's, read by the same first
//! pass. Reference CPU 4's language is this one with another [`Set`].

use crate::{Error, Labels, MAX_WORDS, any_number, finish, read, value};

/// What tells Reference CPU 3's language from Reference CPU 4's.
pub(crate) struct Set {
    /// Each instruction's mnemonic, its word with every field 0 but the opcode and the
    /// operation or jump condition, and what it takes, in word order.
    pub instructions: &'static [(&'static str, u16, Shape)],
    /// What a mnemonic's error adds for a number over 255 that would fit 16 bits.
    pub advice: fn(&str) -> &'static str,
}

const SET: Set = Set {
    instructions: &INSTRUCTIONS,
    advice: |_| "",
};

/// What an instruction takes, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shape {
    /// Nothing.
    None,
    /// A register, `r`.
    R,
    /// Two registers, `r` and `s`.
    RR,
    /// A register, `r`, and a number or label, `n`.
    RN,
    /// A register, `r`, and a register in brackets, `s`.
    RB,
    /// A number or label, `n`.
    N,
}

impl Shape {
    fn kinds(self) -> &'static [Kind] {
        match self {
            Shape::None => &[],
            Shape::R => &[Kind::Register],
            Shape::RR => &[Kind::Register, Kind::Register],
            Shape::RN => &[Kind::Register, Kind::Value],
            Shape::RB => &[Kind::Register, Kind::Bracket],
            Shape::N => &[Kind::Value],
        }
    }

    fn says(self) -> &'static str {
        match self {
            Shape::None => "no operand",
            Shape::R => "a register",
            Shape::RR => "two registers",
            Shape::RN => "a register and a number or label",
            Shape::RB => "a register and a register in brackets",
            Shape::N => "a number or label",
        }
    }
}

const INSTRUCTIONS: [(&str, u16, Shape); 28] = [
    ("NOP", 0x0000, Shape::None),
    ("LDI", 0x1000, Shape::RN),
    ("LD", 0x2000, Shape::RN),
    ("ST", 0x3000, Shape::RN),
    ("LDR", 0x4000, Shape::RB),
    ("STR", 0x5000, Shape::RB),
    ("MOV", 0x6000, Shape::RR),
    ("ADD", 0x6001, Shape::RR),
    ("SUB", 0x6002, Shape::RR),
    ("AND", 0x6003, Shape::RR),
    ("OR", 0x6004, Shape::RR),
    ("XOR", 0x6005, Shape::RR),
    ("CMP", 0x6006, Shape::RR),
    ("SHL", 0x6007, Shape::R),
    ("SHR", 0x6008, Shape::R),
    ("ADI", 0x7000, Shape::RN),
    ("SBI", 0x8000, Shape::RN),
    ("CPI", 0x9000, Shape::RN),
    ("ANI", 0xA000, Shape::RN),
    ("JMP", 0xB000, Shape::N),
    ("JZ", 0xB100, Shape::N),
    ("JNZ", 0xB200, Shape::N),
    ("JC", 0xB300, Shape::N),
    ("JNC", 0xB400, Shape::N),
    ("CALL", 0xC000, Shape::N),
    ("RET", 0xD000, Shape::None),
    ("OUT", 0xE000, Shape::R),
    ("HLT", 0xF000, Shape::None),
];

/// The kind of an operand, decided by its text alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Register,
    Bracket,
    Value,
}

impl Kind {
    fn says(self) -> &'static str {
        match self {
            Kind::Register => "a register",
            Kind::Bracket => "a register in brackets",
            Kind::Value => "a number or label",
        }
    }
}

/// `R0` to `R3`, in any case: the register's number.
fn register(text: &str) -> Option<u16> {
    match text.as_bytes() {
        [b'R' | b'r', digit @ b'0'..=b'3'] => Some(u16::from(digit - b'0')),
        _ => None,
    }
}

/// An operand as written: its kind and, for a register, its number. `Err` when its text is no operand at all.
fn operand(text: &str) -> Result<(Kind, u16), String> {
    if text.is_empty() {
        return Err("an operand is empty: write one between each two commas".to_string());
    }
    if let Some(r) = register(text) {
        return Ok((Kind::Register, r));
    }
    if text.contains(['[', ']']) {
        let inner = text.strip_prefix('[').and_then(|t| t.strip_suffix(']'));
        return match inner.map(str::trim).and_then(register) {
            Some(r) => Ok((Kind::Bracket, r)),
            None => Err(format!("{text} is not a register in brackets")),
        };
    }
    Ok((Kind::Value, 0))
}

fn ordinal(index: usize, count: usize) -> &'static str {
    match (count, index) {
        (1, _) => "operand",
        (_, 0) => "first operand",
        _ => "second operand",
    }
}

/// Assembles `source` into ROM words, one per instruction from address 0.
/// Every error is reported, each with its line, and for each instruction the
/// first of: the number of operands, an operand's text, its kind, its value.
pub fn assemble(source: &str) -> Result<Vec<u16>, Vec<Error>> {
    assemble_in(&SET, source)
}

pub(crate) fn assemble_in(set: &Set, source: &str) -> Result<Vec<u16>, Vec<Error>> {
    let (labels, lines, mut errors) = read(source, MAX_WORDS, |name| register(name).is_some());
    let mut words = Vec::with_capacity(lines.len());
    for line in &lines {
        match word(set, line.mnemonic, line.rest, &labels) {
            Ok(word) => words.push(word),
            Err(message) => errors.push(Error {
                line: line.number,
                message,
            }),
        }
    }
    finish(words, errors)
}

fn word(set: &Set, mnemonic: &str, rest: &str, labels: &Labels) -> Result<u16, String> {
    let name = mnemonic.to_ascii_uppercase();
    let Some(&(name, base, shape)) = set.instructions.iter().find(|(n, _, _)| *n == name) else {
        return Err(format!("unknown instruction {mnemonic}"));
    };
    let texts: Vec<&str> = if rest.is_empty() {
        vec![]
    } else {
        rest.split(',').map(str::trim).collect()
    };
    let kinds = shape.kinds();
    if texts.len() != kinds.len() {
        return Err(format!("{name} takes {}", shape.says()));
    }
    let operands = texts
        .iter()
        .map(|t| operand(t))
        .collect::<Result<Vec<_>, _>>()?;
    for (index, (&(kind, _), &wanted)) in operands.iter().zip(kinds).enumerate() {
        if kind != wanted {
            return Err(format!(
                "{name} takes {} as its {}, not {}",
                wanted.says(),
                ordinal(index, kinds.len()),
                texts[index]
            ));
        }
    }
    let mut word = base;
    for (index, (&(kind, r), &text)) in operands.iter().zip(&texts).enumerate() {
        word |= match (kind, index) {
            (Kind::Value, _) => value(text, labels).map_err(|message| {
                let wide = matches!(any_number(text), Some(Ok(256..=0xFFFF)));
                message + if wide { (set.advice)(name) } else { "" }
            })?,
            // The first register is `r`, except for a jump or call, which has none.
            (_, 0) => r << 10,
            _ => r << 8,
        };
    }
    Ok(word)
}

/// One ROM word as assembly. A word the assembler would not write (bits its
/// instruction ignores set, or a reserved encoding) has the raw word in a
/// comment; a reserved word reads as `NOP`. The text assembles to a word with
/// the same effect.
pub fn disassemble(word: u16) -> String {
    disassemble_in(&SET, word)
}

pub(crate) fn disassemble_in(set: &Set, word: u16) -> String {
    let (r, s, n) = ((word >> 10) & 3, (word >> 8) & 3, word & 0xFF);
    // Opcode 0 (which only Reference CPU 4 divides) and a register operation are told by bits 3-0, a
    // jump by bits 11-8, the rest by the opcode alone.
    let key = match word >> 12 {
        0x0 | 0x6 => 0xF00F,
        0xB => 0xFF00,
        _ => 0xF000,
    };
    let found = set.instructions.iter().find(|i| i.1 == word & key);
    let Some(&(name, base, shape)) = found else {
        return format!("NOP ; 0x{word:04X}");
    };
    let (text, written) = match shape {
        Shape::None => (name.to_string(), base),
        Shape::R => (format!("{name} R{r}"), base | r << 10),
        Shape::RR => (format!("{name} R{r}, R{s}"), base | r << 10 | s << 8),
        Shape::RN => (format!("{name} R{r}, {n}"), base | r << 10 | n),
        Shape::RB => (format!("{name} R{r}, [R{s}]"), base | r << 10 | s << 8),
        Shape::N => (format!("{name} {n}"), base | n),
    };
    if written == word {
        text
    } else {
        format!("{text} ; 0x{word:04X}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn errors(source: &str) -> Vec<(usize, String)> {
        assemble(source)
            .expect_err("errors")
            .into_iter()
            .map(|e| (e.line, e.message))
            .collect()
    }

    #[test]
    fn the_specification_words_and_examples_assemble() {
        // docs/reference-cpu-3.md, "Examples of words".
        let words = "LDI R3, 8\nST R2, 0xFC\nLDR R1, [R2]\nADD R2, R0\nSHR R1\nCMP R1, R1\nJNC 7\nOUT R2\nHLT";
        assert_eq!(
            assemble(words),
            Ok(vec![
                0x1C08, 0x38FC, 0x4600, 0x6801, 0x6408, 0x6506, 0xB407, 0xE800, 0xF000
            ])
        );
        // Its "Multiply", word for word.
        let multiply = "        LDI R0, 13      ; multiplicand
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
        assert_eq!(
            assemble(multiply),
            Ok(vec![
                0x100D, 0x140B, 0x1800, 0x1C08, 0x6408, 0xB407, 0x6801, 0x6007, 0x8C01, 0xB204,
                0x38FC, 0xE800, 0xF000
            ])
        );
        let sum = "LDI R0, 0\nLDI R1, 0\nloop: LDR R2, [R1]\nADD R0, R2\nADI R1, 1\nCPI R1, 8\nJNZ loop\nOUT R0\nHLT";
        assert_eq!(
            assemble(sum),
            Ok(vec![
                0x1000, 0x1400, 0x4900, 0x6201, 0x7401, 0x9408, 0xB202, 0xE000, 0xF000
            ])
        );
        assert_eq!(
            assemble("loop: LD R0, 0xFF\nST R0, 0xFC\nOUT R0\nJMP loop"),
            Ok(vec![0x20FF, 0x30FC, 0xE000, 0xB000])
        );
    }

    #[test]
    fn every_instruction_puts_each_field_where_the_page_says() {
        // From the page's table, not this module's: opcode, then r, s, n or op as each row uses them.
        let rows: [(&str, &str, u16); 28] = [
            ("NOP", "", 0x0000),
            ("LDI", "R1, 171", 0x14AB),
            ("LD", "R2, 171", 0x28AB),
            ("ST", "R3, 171", 0x3CAB),
            ("LDR", "R1, [R3]", 0x4700),
            ("STR", "R2, [R1]", 0x5900),
            ("MOV", "R3, R2", 0x6E00),
            ("ADD", "R1, R2", 0x6601),
            ("SUB", "R1, R2", 0x6602),
            ("AND", "R1, R2", 0x6603),
            ("OR", "R1, R2", 0x6604),
            ("XOR", "R1, R2", 0x6605),
            ("CMP", "R1, R2", 0x6606),
            ("SHL", "R3", 0x6C07),
            ("SHR", "R3", 0x6C08),
            ("ADI", "R2, 7", 0x7807),
            ("SBI", "R2, 7", 0x8807),
            ("CPI", "R2, 7", 0x9807),
            ("ANI", "R2, 7", 0xA807),
            ("JMP", "200", 0xB0C8),
            ("JZ", "200", 0xB1C8),
            ("JNZ", "200", 0xB2C8),
            ("JC", "200", 0xB3C8),
            ("JNC", "200", 0xB4C8),
            ("CALL", "200", 0xC0C8),
            ("RET", "", 0xD000),
            ("OUT", "R3", 0xEC00),
            ("HLT", "", 0xF000),
        ];
        for (name, operands, word) in rows {
            assert_eq!(
                assemble(&format!("{name} {operands}")),
                Ok(vec![word]),
                "{name}"
            );
            assert_eq!(
                disassemble(word),
                format!("{name} {operands}").trim(),
                "{name}"
            );
        }
    }

    #[test]
    fn registers_and_commas_are_written_freely_and_labels_keep_the_first_cpus_rules() {
        assert_eq!(
            assemble("add r1,r2\nADD R1 ,  R2\nLDR R0,[ r3 ]\nloop:LDR R1,[R2]\nJMP loop"),
            Ok(vec![0x6601, 0x6601, 0x4300, 0x4600, 0xB003])
        );
        // Only R0 to R3 are registers: R4 is a label like any other.
        assert_eq!(assemble("R4: JMP R4\nr5: JMP r5"), Ok(vec![0xB000, 0xB001]));
        assert_eq!(
            errors("R1: NOP\nr2: NOP\nx: NOP\nx: NOP"),
            [
                (1, "R1 is a register, not a label".to_string()),
                (2, "r2 is a register, not a label".to_string()),
                (4, "label x is already defined on line 3".to_string()),
            ]
        );
    }

    #[test]
    fn each_instruction_gives_its_first_error_in_the_pages_order() {
        let source = "\
LDI 5
ADD R1 R2
SHL R1, R2
NOP R1
ADD R1,,R2
ADD ,R1
SHL R1,
LDR R1, [R1
LDR R1, [5]
LDR R1, [[R1]]
LD R0, [R1]
ADD R1, 5
JMP R1
LDR R1, R2
MOV R0, [R1]
LDI R0, 256
JMP nowhere
LDI R0, @
ADD R9, [5]
LDX R1
";
        assert_eq!(
            errors(source),
            [
                (1, "LDI takes a register and a number or label".to_string()),
                (2, "ADD takes two registers".to_string()),
                (3, "SHL takes a register".to_string()),
                (4, "NOP takes no operand".to_string()),
                // Three operands, one empty: the count comes first.
                (5, "ADD takes two registers".to_string()),
                (
                    6,
                    "an operand is empty: write one between each two commas".to_string()
                ),
                (7, "SHL takes a register".to_string()),
                (8, "[R1 is not a register in brackets".to_string()),
                (9, "[5] is not a register in brackets".to_string()),
                (10, "[[R1]] is not a register in brackets".to_string()),
                (
                    11,
                    "LD takes a number or label as its second operand, not [R1]".to_string()
                ),
                (
                    12,
                    "ADD takes a register as its second operand, not 5".to_string()
                ),
                (
                    13,
                    "JMP takes a number or label as its operand, not R1".to_string()
                ),
                (
                    14,
                    "LDR takes a register in brackets as its second operand, not R2".to_string()
                ),
                (
                    15,
                    "MOV takes a register as its second operand, not [R1]".to_string()
                ),
                (16, "256 is out of range: operands are 0 to 255".to_string()),
                (17, "unknown label nowhere".to_string()),
                (18, "@ is not a number or a label".to_string()),
                // The text comes before the kind: R9 is a label's name, but [5] is no operand.
                (19, "[5] is not a register in brackets".to_string()),
                (20, "unknown instruction LDX".to_string()),
            ]
        );
    }

    #[test]
    fn the_first_cpus_programs_do_not_assemble_here() {
        assert_eq!(
            errors("LDA 5\nOUT\nADD 3"),
            [
                (1, "unknown instruction LDA".to_string()),
                (2, "OUT takes a register".to_string()),
                (3, "ADD takes two registers".to_string()),
            ]
        );
    }

    #[test]
    fn disassembly_assembles_back_to_a_word_with_the_same_effect() {
        assert_eq!(disassemble(0x6517), "SHL R1 ; 0x6517");
        assert_eq!(disassemble(0x6409), "NOP ; 0x6409");
        assert_eq!(disassemble(0xB5C8), "NOP ; 0xB5C8");
        assert_eq!(disassemble(0x4612), "LDR R1, [R2] ; 0x4612");
        assert_eq!(disassemble(0x0001), "NOP ; 0x0001");
        // From the page, not this module: the bits each word's instruction uses; a reserved word does nothing.
        for word in 0..=u16::MAX {
            let op = word & 0xF;
            let expected = match word >> 12 {
                0x0 | 0xD | 0xF => word & 0xF000,
                // LDI, LD, ST, ADI, SBI, CPI, ANI: r and n.
                0x1 | 0x2 | 0x3 | 0x7 | 0x8 | 0x9 | 0xA => word & 0xFCFF,
                // LDR, STR: r and s.
                0x4 | 0x5 => word & 0xFF00,
                0x6 => match op {
                    0..=6 => word & 0xFF0F,
                    7 | 8 => word & 0xFC0F,
                    _ => 0,
                },
                0xB => match (word >> 8) & 0xF {
                    0..=4 => word,
                    _ => 0,
                },
                0xC => word & 0xF0FF,
                // OUT: r.
                _ => word & 0xFC00,
            };
            assert_eq!(
                assemble(&disassemble(word)),
                Ok(vec![expected]),
                "{word:04X}"
            );
        }
    }
}
