//! Instruction sets the user describes as a table (`docs/instruction-sets.md`,
//! ADR 0053): one instruction a line, with its bits written out. Reads a
//! table, and assembles and lists with it. A table may come from someone
//! else's file, so any text must be answered without failing.

use crate::{Error, Labels, any_number, finish, read, valid_label};

/// The longest table, in UTF-16 units: what the editor and its files count in.
pub const MAX_TEXT: usize = 16_384;
/// The most instructions in a table.
pub const MAX_INSTRUCTIONS: usize = 256;
/// The widest word, which is the widest ROM.
pub const MAX_WIDTH: u32 = 32;
const MAX_MNEMONIC: usize = 16;
/// The most errors listed for a table, or for a program written with one.
const MAX_ERRORS: usize = 100;

/// A table that was accepted: no two of its instructions share a word.
#[derive(Clone, Debug)]
pub struct Table {
    width: u32,
    instructions: Vec<Instruction>,
}

#[derive(Clone, Debug)]
struct Instruction {
    /// In upper case.
    name: String,
    line: usize,
    operands: Vec<Operand>,
    /// The bits that are `0` or `1` in the table, and their values.
    fixed: u32,
    base: u32,
}

#[derive(Clone, Debug)]
struct Operand {
    kind: Kind,
    letter: char,
    /// The places of its bits in the word, its highest first.
    bits: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Kind {
    register: bool,
    bracketed: bool,
}

impl Kind {
    fn says(self) -> &'static str {
        match (self.register, self.bracketed) {
            (true, false) => "a register",
            (true, true) => "a register in brackets",
            (false, false) => "a number or label",
            (false, true) => "a number or label in brackets",
        }
    }
}

impl Operand {
    fn max(&self) -> u64 {
        (1 << self.bits.len()) - 1
    }

    /// `value` in this operand's bits of a word.
    fn place(&self, value: u32) -> u32 {
        let bits = self.bits.iter().rev().enumerate();
        bits.fold(0, |word, (i, &bit)| word | (value >> i & 1) << bit)
    }

    /// This operand's value in `word`.
    fn value(&self, word: u32) -> u32 {
        self.bits
            .iter()
            .fold(0, |value, &bit| value << 1 | (word >> bit & 1))
    }
}

/// The text between brackets, or all of it, and whether it was in brackets.
fn unbracket(text: &str) -> (&str, bool) {
    match text.strip_prefix('[').and_then(|t| t.strip_suffix(']')) {
        Some(inner) => (inner.trim(), true),
        None => (text, false),
    }
}

/// `R` or `r` and digits: the digits.
fn register(text: &str) -> Option<&str> {
    let digits = text.strip_prefix(['R', 'r'])?;
    (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())).then_some(digits)
}

/// At most `MAX_ERRORS` of them, then how many more, on line 0.
fn capped(mut errors: Vec<Error>) -> Vec<Error> {
    if errors.len() > MAX_ERRORS {
        let more = errors.len() - MAX_ERRORS;
        errors.truncate(MAX_ERRORS);
        errors.push(Error {
            line: 0,
            message: format!("and {more} more"),
        });
    }
    errors
}

impl Table {
    /// Reads a table of words `width` bits wide, or says why it is refused. An
    /// error of the table as a whole has line 0.
    pub fn read(text: &str, width: u32) -> Result<Table, Vec<Error>> {
        let whole = |message: String| vec![Error { line: 0, message }];
        if !(1..=MAX_WIDTH).contains(&width) {
            return Err(whole(format!("a word has 1 to {MAX_WIDTH} bits")));
        }
        if text.encode_utf16().count() > MAX_TEXT {
            return Err(whole(format!(
                "the table is longer than {MAX_TEXT} characters"
            )));
        }
        let mut table = Table {
            width,
            instructions: Vec::new(),
        };
        // Refused lines hold their mnemonic too, so that one mistake is not reported as two.
        let mut names: Vec<(String, usize)> = Vec::new();
        let mut errors = Vec::new();
        for (index, line) in text.lines().enumerate() {
            let line = line.split(';').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let number = index + 1;
            let error = |message| Error {
                line: number,
                message,
            };
            if table.instructions.len() == MAX_INSTRUCTIONS {
                errors.push(error(format!("more than {MAX_INSTRUCTIONS} instructions")));
                break;
            }
            match table.instruction(line, number, &mut names) {
                Ok(instruction) => table.instructions.push(instruction),
                Err(message) => errors.push(error(message)),
            }
        }
        if !errors.is_empty() {
            Err(capped(errors))
        } else if table.instructions.is_empty() {
            Err(whole("the table has no instruction".to_string()))
        } else {
            Ok(table)
        }
    }

    /// One line of the table, or the first thing wrong with it.
    fn instruction(
        &self,
        text: &str,
        line: usize,
        names: &mut Vec<(String, usize)>,
    ) -> Result<Instruction, String> {
        let Some((written, word)) = text.split_once('=') else {
            return Err("there is no =: write the instruction, =, then its bits".to_string());
        };
        let written = written.trim();
        let mnemonic = written.split_whitespace().next().unwrap_or("");
        if mnemonic.is_empty() {
            return Err("there is no instruction before =".to_string());
        }
        if !mnemonic.starts_with(|c: char| c.is_ascii_alphabetic())
            || !valid_label(mnemonic)
            || mnemonic.len() > MAX_MNEMONIC
        {
            return Err(format!(
                "{mnemonic} is not a mnemonic: write a letter, then letters, digits or _, at most {MAX_MNEMONIC} in all"
            ));
        }
        let name = mnemonic.to_ascii_uppercase();
        if let Some((_, first)) = names.iter().find(|(n, _)| *n == name) {
            return Err(format!("{name} is already on line {first}"));
        }
        names.push((name.clone(), line));

        let bits: Vec<char> = word.chars().filter(|c| !c.is_whitespace()).collect();
        if let Some(c) = bits
            .iter()
            .find(|c| !matches!(c, '0' | '1' | '-' | 'a'..='z'))
        {
            return Err(format!(
                "{c} is not a bit: write 0, 1, - for one the CPU ignores, or an operand's lowercase letter"
            ));
        }
        if bits.len() != self.width as usize {
            let count = bits.len();
            let s = if count == 1 { "" } else { "s" };
            return Err(format!("{name} has {count} bit{s}, not {}", self.width));
        }

        let rest = written[mnemonic.len()..].trim();
        let mut operands: Vec<Operand> = Vec::new();
        for text in rest.split(',').map(str::trim) {
            if rest.is_empty() {
                break;
            }
            let (inner, bracketed) = unbracket(text);
            let letter = inner.strip_prefix('R').unwrap_or(inner);
            let &[letter @ b'a'..=b'z'] = letter.as_bytes() else {
                return Err(if text.is_empty() {
                    "an operand is empty: write one between each two commas".to_string()
                } else {
                    format!(
                        "{text} is not an operand: write n, [n], Ra or [Ra], with any lowercase letter"
                    )
                });
            };
            let letter = char::from(letter);
            if operands.iter().any(|o| o.letter == letter) {
                return Err(format!("two operands use the letter {letter}"));
            }
            let kind = Kind {
                register: inner.starts_with('R'),
                bracketed,
            };
            let places = (0..self.width).rev().zip(&bits);
            let bits: Vec<u32> = places
                .filter(|&(_, &c)| c == letter)
                .map(|(place, _)| place)
                .collect();
            if bits.is_empty() {
                return Err(format!(
                    "the operand {text} has no bit {letter} in the word"
                ));
            }
            operands.push(Operand { kind, letter, bits });
        }
        let (mut fixed, mut base) = (0, 0);
        for (place, &c) in (0..self.width).rev().zip(&bits) {
            match c {
                '-' => {}
                '0' => fixed |= 1 << place,
                '1' => {
                    fixed |= 1 << place;
                    base |= 1 << place;
                }
                c if operands.iter().any(|o| o.letter == c) => {}
                c => return Err(format!("the bit {c} has no operand {c}")),
            }
        }
        // Two patterns meet unless a bit fixed in both differs.
        let shared = |other: &&Instruction| (other.base ^ base) & other.fixed & fixed == 0;
        if let Some(other) = self.instructions.iter().find(shared) {
            let word = self.hex(other.base | base);
            return Err(format!(
                "{name} shares words with {} on line {}: {word} would be both",
                other.name, other.line
            ));
        }
        Ok(Instruction {
            name,
            line,
            operands,
            fixed,
            base,
        })
    }

    fn hex(&self, word: u32) -> String {
        format!(
            "0x{word:0digits$X}",
            digits = self.width.div_ceil(4) as usize
        )
    }

    /// Assembles `source` into words, one per instruction from address 0, for a
    /// ROM of `room` addresses. Errors are as Reference CPU 3's.
    pub fn assemble(&self, source: &str, room: usize) -> Result<Vec<u32>, Vec<Error>> {
        let registers = self
            .instructions
            .iter()
            .any(|i| i.operands.iter().any(|o| o.kind.register));
        let (labels, lines, mut errors) =
            read(source, room, |name| registers && register(name).is_some());
        let program = Program {
            labels,
            room,
            registers,
        };
        let mut words = Vec::with_capacity(lines.len());
        for line in &lines {
            match self.word(line.mnemonic, line.rest, &program) {
                Ok(word) => words.push(word),
                Err(message) => errors.push(Error {
                    line: line.number,
                    message,
                }),
            }
        }
        finish(words, errors).map_err(capped)
    }

    fn word(&self, mnemonic: &str, rest: &str, program: &Program) -> Result<u32, String> {
        let name = mnemonic.to_ascii_uppercase();
        let Some(instruction) = self.instructions.iter().find(|i| i.name == name) else {
            return Err(format!("unknown instruction {mnemonic}"));
        };
        let texts: Vec<&str> = if rest.is_empty() {
            vec![]
        } else {
            rest.split(',').map(str::trim).collect()
        };
        let operands = &instruction.operands;
        if texts.len() != operands.len() {
            let says: Vec<&str> = operands.iter().map(|o| o.kind.says()).collect();
            return Err(match says[..] {
                [] => format!("{name} takes no operand"),
                [one] => format!("{name} takes one operand: {one}"),
                _ => format!("{name} takes {} operands: {}", says.len(), says.join(", ")),
            });
        }
        let kinds = texts
            .iter()
            .map(|text| program.kind(text))
            .collect::<Result<Vec<_>, _>>()?;
        for (index, (kind, operand)) in kinds.iter().zip(operands).enumerate() {
            if *kind != operand.kind {
                let place = if operands.len() == 1 {
                    "its operand".to_string()
                } else {
                    format!("operand {}", index + 1)
                };
                return Err(format!(
                    "{name} takes {} as {place}, not {}",
                    operand.kind.says(),
                    texts[index]
                ));
            }
        }
        let mut word = instruction.base;
        for (operand, text) in operands.iter().zip(texts) {
            word |= operand.place(program.value(unbracket(text).0, operand)?);
        }
        Ok(word)
    }

    /// One ROM word as assembly: its instruction, with the raw word in a comment
    /// when bits the CPU ignores are set, or only the comment when it is none.
    pub fn disassemble(&self, word: u32) -> String {
        let Some(found) = self.instructions.iter().find(|i| word & i.fixed == i.base) else {
            return format!("; {}", self.hex(word));
        };
        let mut text = found.name.clone();
        let mut written = found.base;
        for (index, operand) in found.operands.iter().enumerate() {
            let value = operand.value(word);
            written |= operand.place(value);
            let r = if operand.kind.register { "R" } else { "" };
            text += if index == 0 { " " } else { ", " };
            text += &if operand.kind.bracketed {
                format!("[{r}{value}]")
            } else {
                format!("{r}{value}")
            };
        }
        if written == word {
            text
        } else {
            format!("{text} ; {}", self.hex(word))
        }
    }
}

/// What an operand's text is read against.
struct Program<'a> {
    labels: Labels<'a>,
    /// The ROM's addresses.
    room: usize,
    /// Whether the table has registers: only then is `R2` one.
    registers: bool,
}

impl Program<'_> {
    /// The kind of an operand, decided by its text alone.
    fn kind(&self, text: &str) -> Result<Kind, String> {
        if text.is_empty() {
            return Err("an operand is empty: write one between each two commas".to_string());
        }
        let (inner, bracketed) = unbracket(text);
        if inner.is_empty() || inner.contains(['[', ']']) {
            return Err(format!("{text} is not an operand in brackets"));
        }
        Ok(Kind {
            register: self.registers && register(inner).is_some(),
            bracketed,
        })
    }

    /// The value of an operand's text, without its brackets, if it fits.
    fn value(&self, text: &str, operand: &Operand) -> Result<u32, String> {
        let max = operand.max();
        if operand.kind.register {
            let digits = register(text).unwrap_or("");
            if digits.len() > 1 && digits.starts_with('0') {
                return Err(format!(
                    "{text} is not a register: write its number without a 0 before it"
                ));
            }
            // Only digits, so only a number too big fails.
            return match digits.parse::<u64>() {
                Ok(n) if n <= max => Ok(n as u32),
                _ => Err(format!(
                    "{text} is out of range: this register is R0 to R{max}"
                )),
            };
        }
        if let Some(number) = any_number(text) {
            return match number? {
                n if n <= max => Ok(n as u32),
                _ => Err(format!(
                    "{text} is out of range: this operand is 0 to {max}"
                )),
            };
        }
        if !valid_label(text) {
            return Err(format!("{text} is not a number or a label"));
        }
        match self.labels.get(text) {
            None => Err(format!("unknown label {text}")),
            Some(&(address, _)) if address >= self.room => {
                Err(format!("label {text} is past the end of the program ROM"))
            }
            Some(&(address, _)) if address as u64 > max => Err(format!(
                "label {text} is at address {address}, out of range: this operand is 0 to {max}"
            )),
            Some(&(address, _)) => Ok(address as u32),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// The page's example, 8 bits wide.
    const SMALL: &str = "; an 8-bit machine
NOP          = 0000 ----
LDI n        = 0001 nnnn
ADD Ra       = 0010 aa--
LDR Ra, [Rb] = 0011 aabb
JMP n        = 01nn nnnn";

    const SECOND: &str = "JNZ n = 1101---- nnnnnnnn\nAND n = 11110000 nnnnnnnn\nOR n = 11110001 nnnnnnnn
XOR n = 11110010 nnnnnnnn\nANI n = 11110011 nnnnnnnn\nORI n = 11110100 nnnnnnnn\nXRI n = 11110101 nnnnnnnn
SHL = 11110110 --------\nSHR = 11110111 --------\nCALL n = 11111000 nnnnnnnn\nRET = 11111001 --------\n";

    /// What Reference CPUs 3 and 4 share.
    const REGISTERS: &str = "LDI Ra, n = 0001aa-- nnnnnnnn\nLD Ra, n = 0010aa-- nnnnnnnn\nST Ra, n = 0011aa-- nnnnnnnn
LDR Ra, [Rb] = 0100aabb --------\nSTR Ra, [Rb] = 0101aabb --------\nMOV Ra, Rb = 0110aabb ----0000
ADD Ra, Rb = 0110aabb ----0001\nSUB Ra, Rb = 0110aabb ----0010\nAND Ra, Rb = 0110aabb ----0011
OR Ra, Rb = 0110aabb ----0100\nXOR Ra, Rb = 0110aabb ----0101\nCMP Ra, Rb = 0110aabb ----0110
SHL Ra = 0110aa-- ----0111\nSHR Ra = 0110aa-- ----1000\nADI Ra, n = 0111aa-- nnnnnnnn
SBI Ra, n = 1000aa-- nnnnnnnn\nCPI Ra, n = 1001aa-- nnnnnnnn\nANI Ra, n = 1010aa-- nnnnnnnn
JMP n = 10110000 nnnnnnnn\nJZ n = 10110001 nnnnnnnn\nJNZ n = 10110010 nnnnnnnn\nJC n = 10110011 nnnnnnnn
JNC n = 10110100 nnnnnnnn\nCALL n = 1100---- nnnnnnnn\nOUT Ra = 1110aa-- --------\nHLT = 1111---- --------\n";

    fn page() -> String {
        include_str!("../../../docs/instruction-sets.md").replace("\r\n", "\n")
    }

    /// The code blocks of the page.
    fn blocks() -> Vec<String> {
        let page = page();
        let blocks = page.split("```\n").skip(1).step_by(2);
        blocks.map(str::to_string).collect()
    }

    fn first() -> String {
        blocks()[1].clone()
    }

    fn table(text: &str, width: u32) -> Table {
        Table::read(text, width).expect("a good table")
    }

    fn pairs(errors: Vec<Error>) -> Vec<(usize, String)> {
        errors.into_iter().map(|e| (e.line, e.message)).collect()
    }

    fn refused(text: &str, width: u32) -> Vec<(usize, String)> {
        pairs(Table::read(text, width).expect_err("refused"))
    }

    fn errors(table: &Table, source: &str, room: usize) -> Vec<(usize, String)> {
        pairs(table.assemble(source, room).expect_err("errors"))
    }

    fn one(line: usize, message: &str) -> Vec<(usize, String)> {
        vec![(line, message.to_string())]
    }

    #[test]
    fn the_pages_example_assembles_and_lists() {
        assert_eq!(blocks()[0].trim_end(), SMALL);
        let set = table(SMALL, 8);
        let source = "start: ldi 0xF ; all\n add r2\n LDR R1,[ R3 ]\nend:JMP end\nJMP start\nNOP";
        let words = vec![0x1F, 0x28, 0x37, 0x43, 0x40, 0x00];
        assert_eq!(set.assemble(source, 256), Ok(words));
        assert_eq!(set.disassemble(0x37), "LDR R1, [R3]");
        assert_eq!(set.disassemble(0x05), "NOP ; 0x05");
        assert_eq!(set.disassemble(0x2B), "ADD R2 ; 0x2B");
        assert_eq!(set.disassemble(0xE1), "; 0xE1");
        // Bits apart, as the page says; a number in brackets.
        let apart = table("BR n = 1n00 nnnn\nLD [n] = 0000 nnnn", 8);
        assert_eq!(
            apart.assemble("BR 0b10011\nx: LD [x]", 4),
            Ok(vec![0b1100_0011, 1])
        );
        assert_eq!(apart.disassemble(0b1100_0011), "BR 19");
        assert_eq!(apart.disassemble(3), "LD [3]");
    }

    #[test]
    fn the_reference_cpus_sets_as_tables_give_the_built_in_words() {
        type Set = (
            String,
            fn(u16) -> String,
            fn(&str) -> Result<Vec<u16>, Vec<Error>>,
        );
        let third = format!("NOP = 0000---- --------\nRET = 1101---- --------\n{REGISTERS}");
        let fourth = format!(
            "NOP = 0000---- ----0000\nRET = 0000---- ----0001\nLDH Ra, n = 1101aa-- nnnnnnnn\n{REGISTERS}"
        );
        let sets: [(Set, usize, usize); 4] = [
            ((first(), crate::disassemble, crate::assemble), 13, 53_248),
            (
                (first() + SECOND, crate::disassemble, crate::assemble),
                24,
                59_904,
            ),
            (
                (third, crate::cpu3::disassemble, crate::cpu3::assemble),
                28,
                60_928,
            ),
            (
                (fourth, crate::cpu4::disassemble, crate::cpu4::assemble),
                29,
                57_344,
            ),
        ];
        for ((text, disassemble, assemble), count, listed) in sets {
            let set = table(&text, 16);
            assert_eq!(set.instructions.len(), count);
            let mut same = 0;
            for word in 0..=u16::MAX {
                let (ours, theirs) = (set.disassemble(word.into()), disassemble(word));
                if ours.starts_with(';') {
                    // No instruction: reserved in the built-in set too, or one only Reference CPU 2 has.
                    let reserved = theirs.starts_with("NOP ;");
                    assert!(
                        reserved || count == 13 && crate::needs_cpu_2(word),
                        "{word:04X}"
                    );
                    continue;
                }
                assert_eq!(ours, theirs, "{word:04X}");
                let words = assemble(&ours).expect("a program");
                assert_eq!(
                    set.assemble(&ours, 256),
                    Ok(words.into_iter().map(u32::from).collect())
                );
                same += 1;
            }
            assert_eq!(same, listed);
        }
    }

    #[test]
    fn the_first_cpus_programs_assemble_to_the_words_in_their_examples() {
        let set = table(&first(), 16);
        for file in [
            include_str!("../../../examples/reference-cpu.clockyard.json"),
            include_str!("../../../examples/catch.clockyard.json"),
        ] {
            let document: serde_json::Value = serde_json::from_str(file).expect("JSON");
            let definitions = document["definitions"].as_array().expect("definitions");
            let circuits = definitions.iter().map(|d| &d["circuit"]);
            let programs: Vec<_> = circuits
                .chain([&document["circuit"]])
                .flat_map(|c| c["components"].as_array().expect("components"))
                .filter(|c| c["props"]["source"].is_string())
                .collect();
            assert_eq!(programs.len(), 1);
            let props = &programs[0]["props"];
            let source = props["source"].as_str().expect("source");
            let words = set.assemble(source, 256).expect("a program");
            assert_eq!(serde_json::json!(words), props["data"]);
            assert_eq!(
                crate::assemble(source),
                Ok(words.iter().map(|&w| w as u16).collect())
            );
        }
    }

    #[test]
    fn the_first_computers_page_example_and_program_agree() {
        let page = include_str!("../../../docs/first-computer.md").replace("\r\n", "\n");
        let blocks: Vec<&str> = page.split("```\n").skip(1).step_by(2).collect();
        let document: serde_json::Value = serde_json::from_str(include_str!(
            "../../../examples/first-computer.clockyard.json"
        ))
        .expect("JSON");
        let set = &document["instructionSets"][0];
        assert_eq!(set["width"], 8);
        assert_eq!(set["text"], blocks[0], "the page's table");
        let parts = document["circuit"]["components"].as_array().expect("parts");
        let rom = parts.iter().find(|c| c["id"] == "rom").expect("the ROM");
        assert_eq!(rom["props"]["source"], blocks[1], "the page's program");
        let words = table(blocks[0], 8).assemble(blocks[1], 16);
        assert_eq!(serde_json::json!(words.unwrap()), rom["props"]["data"]);
        // The page's exercise, in a table with the line it adds.
        let more = format!("{}{}", blocks[0], blocks[2]);
        let countdown = table(&more, 8).assemble(blocks[3], 16);
        assert_eq!(countdown, Ok(vec![0x19, 0x50, 0x71, 0x41, 0x50, 0x60]));
    }

    #[test]
    fn each_mistake_in_a_table_is_refused_with_its_line() {
        for (text, line, message) in [
            (
                "NOP 0000 0000",
                1,
                "there is no =: write the instruction, =, then its bits",
            ),
            ("\n = 0000 0000", 2, "there is no instruction before ="),
            (
                "ADD[Ra] = 0000 00aa",
                1,
                "ADD[Ra] is not a mnemonic: write a letter, then letters, digits or _, at most 16 in all",
            ),
            (
                "_A = 0000 0000",
                1,
                "_A is not a mnemonic: write a letter, then letters, digits or _, at most 16 in all",
            ),
            (
                "ABCDEFGHIJKLMNOPQ = 0000 0000",
                1,
                "ABCDEFGHIJKLMNOPQ is not a mnemonic: write a letter, then letters, digits or _, at most 16 in all",
            ),
            (
                "NOP = 0000 0000 ; x\n\nnop = 1111 1111",
                3,
                "NOP is already on line 1",
            ),
            (
                "NOP = 0000 0002",
                1,
                "2 is not a bit: write 0, 1, - for one the CPU ignores, or an operand's lowercase letter",
            ),
            (
                "NOP = 0000 = 0000",
                1,
                "= is not a bit: write 0, 1, - for one the CPU ignores, or an operand's lowercase letter",
            ),
            ("NOP = 0000 000", 1, "NOP has 7 bits, not 8"),
            ("NOP = 1", 1, "NOP has 1 bit, not 8"),
            ("NOP =", 1, "NOP has 0 bits, not 8"),
            (
                "LDI N = 0000 nnnn",
                1,
                "N is not an operand: write n, [n], Ra or [Ra], with any lowercase letter",
            ),
            (
                "LDI ra = 0000 aaaa",
                1,
                "ra is not an operand: write n, [n], Ra or [Ra], with any lowercase letter",
            ),
            (
                "LDI [n = 0000 nnnn",
                1,
                "[n is not an operand: write n, [n], Ra or [Ra], with any lowercase letter",
            ),
            (
                "LDI a b = 0000 aabb",
                1,
                "a b is not an operand: write n, [n], Ra or [Ra], with any lowercase letter",
            ),
            (
                "LDI a, = 0000 aaaa",
                1,
                "an operand is empty: write one between each two commas",
            ),
            ("CLR Ra, a = 0000 aaaa", 1, "two operands use the letter a"),
            (
                "LDI n = 0000 0000",
                1,
                "the operand n has no bit n in the word",
            ),
            ("LDI n = 0000 nnnm", 1, "the bit m has no operand m"),
            (
                "ADD n = 0010 nnnn\nSUB n = 0nn0 0001",
                2,
                "SUB shares words with ADD on line 1: 0x21 would be both",
            ),
            (
                "A = 0000 ----\nB = 0000 0101",
                2,
                "B shares words with A on line 1: 0x05 would be both",
            ),
            ("", 0, "the table has no instruction"),
            ("; nothing", 0, "the table has no instruction"),
        ] {
            assert_eq!(refused(text, 8), one(line, message), "{text}");
        }
        // Every line gives its own; a refused one is not compared with later ones, but keeps its mnemonic.
        assert_eq!(
            refused(
                "A = 0000 000\nB = 0000 0000\nA = 1111 1111\nC = 0000 0000\nD = 0000 0000",
                8
            ),
            [
                (1, "A has 7 bits, not 8".to_string()),
                (3, "A is already on line 1".to_string()),
                (
                    4,
                    "C shares words with B on line 2: 0x00 would be both".to_string()
                ),
                (
                    5,
                    "D shares words with B on line 2: 0x00 would be both".to_string()
                ),
            ]
        );
    }

    #[test]
    fn a_table_has_limits() {
        for width in [0, 33, u32::MAX] {
            assert_eq!(refused("A = 0", width), one(0, "a word has 1 to 32 bits"));
        }
        let lines =
            |count: usize| -> String { (0..count).map(|i| format!("I{i} = {i:016b}\n")).collect() };
        assert_eq!(table(&lines(256), 16).instructions.len(), 256);
        assert_eq!(
            refused(&(lines(258) + "?"), 16),
            one(257, "more than 256 instructions")
        );
        // Counted as the editor counts: an emoji is two.
        let long = |emoji: usize| format!("A = 0;{}", "😀".repeat(emoji));
        assert!(Table::read(&long(8_189), 1).is_ok());
        assert_eq!(
            refused(&long(8_190), 1),
            one(0, "the table is longer than 16384 characters")
        );
        // The first hundred errors, then how many more; for a program too.
        let many = refused(&"?\n".repeat(130), 8);
        assert_eq!(
            (many.len(), &many[100]),
            (101, &(0, "and 30 more".to_string()))
        );
        let many = errors(&table(SMALL, 8), &"?\n".repeat(130), 256);
        assert_eq!(
            (many.len(), &many[100]),
            (101, &(0, "and 30 more".to_string()))
        );
        assert_eq!(refused(&"?\n".repeat(100), 8).len(), 100);
    }

    #[test]
    fn each_mistake_in_a_program_is_reported_with_its_line() {
        let set = table(SMALL, 8);
        for (text, message) in [
            ("LDX 1", "unknown instruction LDX"),
            ("NOP 1", "NOP takes no operand"),
            ("LDI", "LDI takes one operand: a number or label"),
            (
                "LDR R1 [R2]",
                "LDR takes 2 operands: a register, a register in brackets",
            ),
            (
                "LDR R1, ",
                "an operand is empty: write one between each two commas",
            ),
            ("LDI [5", "[5 is not an operand in brackets"),
            ("LDI [ ]", "[ ] is not an operand in brackets"),
            ("LDI [[5]]", "[[5]] is not an operand in brackets"),
            (
                "LDI [5]",
                "LDI takes a number or label as its operand, not [5]",
            ),
            (
                "LDI R1",
                "LDI takes a number or label as its operand, not R1",
            ),
            ("ADD 1", "ADD takes a register as its operand, not 1"),
            (
                "LDR R1, R2",
                "LDR takes a register in brackets as operand 2, not R2",
            ),
            ("ADD R4", "R4 is out of range: this register is R0 to R3"),
            (
                "LDR R1, [R9]",
                "R9 is out of range: this register is R0 to R3",
            ),
            (
                "ADD R99999999999999999999",
                "R99999999999999999999 is out of range: this register is R0 to R3",
            ),
            (
                "ADD R02",
                "R02 is not a register: write its number without a 0 before it",
            ),
            ("LDI 16", "16 is out of range: this operand is 0 to 15"),
            ("LDI 0x", "0x is not a number"),
            ("LDI -1", "-1 is not a number or a label"),
            ("LDI there", "unknown label there"),
            ("R9: NOP", "R9 is a register, not a label"),
        ] {
            assert_eq!(errors(&set, text, 256), one(1, message), "{text}");
        }
        assert_eq!(
            set.assemble("LDI 15\nLDI 0\nADD R3\nADD R0\nJMP 63", 256),
            Ok(vec![0x1F, 0x10, 0x2C, 0x20, 0x7F])
        );
        // Without a register in the table, R2 is a label like any other.
        assert_eq!(
            table("JMP n = nnnn", 4).assemble("R2: JMP R2", 16),
            Ok(vec![0])
        );
    }

    #[test]
    fn a_program_fits_its_rom() {
        let set = table("JMP n = nnnn nnnn", 8);
        let program = |count: usize| format!("{}end:", "JMP 0\n".repeat(count));
        assert_eq!(set.assemble(&program(16), 16).map(|w| w.len()), Ok(16));
        assert_eq!(
            errors(&set, &program(17), 16),
            one(17, "more than 16 instructions: the program ROM holds 16")
        );
        // Address 16 fits the operand, but not the ROM.
        assert_eq!(
            errors(&set, &format!("JMP end\n{}", program(15)), 16),
            one(1, "label end is past the end of the program ROM")
        );
        // An address the ROM has, but the operand cannot hold.
        let far = format!("JMP end\n{}JMP 1", program(299));
        assert_eq!(
            errors(&set, &far, 65_536),
            one(
                1,
                "label end is at address 300, out of range: this operand is 0 to 255"
            )
        );
        assert_eq!(
            set.assemble(&"JMP 1\n".repeat(10_000), 65_536)
                .map(|w| w.len()),
            Ok(10_000)
        );
    }

    #[test]
    fn a_field_may_be_the_whole_word() {
        let set = table(&format!("W n = {}", "n".repeat(32)), 32);
        assert_eq!(
            set.assemble("W 0\nW 0xFFFFFFFF\nW 4294967295", 256),
            Ok(vec![0, u32::MAX, u32::MAX])
        );
        for text in ["4294967296", "99999999999", "0x1FFFFFFFFFFFFFFFFFF"] {
            let message = format!("{text} is out of range: this operand is 0 to 4294967295");
            assert_eq!(errors(&set, &format!("W {text}"), 256), one(1, &message));
        }
        assert_eq!(set.disassemble(u32::MAX), "W 4294967295");
        let register = table(&format!("W Ra = {}", "a".repeat(32)), 32);
        assert_eq!(register.assemble("W R4294967295", 1), Ok(vec![u32::MAX]));
        assert_eq!(
            errors(&register, "W R4294967296", 1),
            one(
                1,
                "R4294967296 is out of range: this register is R0 to R4294967295"
            )
        );
        let bracketed = table("LD [n] = 0000 nnnn", 8);
        assert_eq!(bracketed.assemble("LD [15]\nLD [0]", 2), Ok(vec![15, 0]));
        assert_eq!(
            errors(&bracketed, "LD [16]", 1),
            one(1, "16 is out of range: this operand is 0 to 15")
        );
        let bit = table("OFF = 0\nON = 1", 1);
        assert_eq!(bit.assemble("ON\nOFF", 2), Ok(vec![1, 0]));
    }

    struct Rng(u64);

    impl Rng {
        fn below(&mut self, n: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (self.0 >> 33) as usize % n
        }

        fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
            from[self.below(from.len())]
        }
    }

    /// A line of a table: well formed, but it may meet another.
    fn line(rng: &mut Rng, index: usize, width: usize) -> String {
        let forms = ["", "n", "[n]", "Ra", "[Ra]", "Ra, n", "n, [Rb]"];
        let form = rng.pick(&forms);
        let letters: Vec<char> = form.chars().filter(char::is_ascii_lowercase).collect();
        let mut bits: Vec<char> = (0..width)
            .map(|_| ['0', '1', '0', '1', '-'][rng.below(5)])
            .collect();
        if width < 2 {
            return format!("I{index} = {}", bits[0]);
        }
        for (i, &letter) in letters.iter().enumerate() {
            for _ in 0..=rng.below(width / 2) {
                bits[rng.below(width / 2) * 2 + i] = letter;
            }
        }
        format!("I{index} {form} = {}", bits.iter().collect::<String>())
    }

    /// Every word of an instruction, from its line alone: each letter and ignored bit both ways.
    fn words(line: &str) -> Vec<u32> {
        let (_, bits) = line.split_once('=').expect("=");
        bits.trim().chars().fold(vec![0], |words, c| {
            let ends: &[u32] = match c {
                '0' => &[0],
                '1' => &[1],
                _ => &[0, 1],
            };
            words
                .iter()
                .flat_map(|w| ends.iter().map(move |e| w << 1 | e))
                .collect()
        })
    }

    #[test]
    fn generated_tables_never_panic_and_no_word_is_two_instructions() {
        let mut rng = Rng(53);
        let (mut accepted, mut shared) = (0, 0);
        for _ in 0..4_000 {
            let width = [1, 2, 5, 8, 8, 16, 24, 32][rng.below(8)];
            let count = 1 + rng.below(4);
            let lines: Vec<String> = (0..count).map(|i| line(&mut rng, i, width)).collect();
            let result = Table::read(&lines.join("\n"), width as u32);
            if width <= 8 {
                // The words written out decide, not the bits compared.
                let mut owner = BTreeMap::new();
                let pairs = lines
                    .iter()
                    .enumerate()
                    .flat_map(|(i, l)| words(l).into_iter().map(move |w| (w, i)));
                let two = pairs
                    .filter(|&(w, i)| owner.insert(w, i).is_some_and(|j| j != i))
                    .count()
                    > 0;
                assert_eq!(result.is_err(), two, "{lines:?}");
                shared += usize::from(two);
            }
            let Ok(set) = result else { continue };
            accepted += 1;
            // Every word of a narrow set (the reference CPUs' cover 16 bits); of a wide one, each instruction's lowest, highest and a sample of its own.
            let mut sample: Vec<u32> = if width <= 16 {
                let step = if width == 16 { 251 } else { 1 };
                (0..1 << width).step_by(step).collect()
            } else {
                Vec::new()
            };
            for i in &set.instructions {
                sample.extend([i.base, i.base | !i.fixed]);
                for _ in 0..20 {
                    let any = (rng.below(1 << 16) << 16 | rng.below(1 << 16)) as u32;
                    sample.push(i.base | any & !i.fixed);
                }
            }
            for word in sample {
                let word = if width == 32 {
                    word
                } else {
                    word & ((1 << width) - 1)
                };
                let text = set.disassemble(word);
                if text.starts_with(';') {
                    continue;
                }
                let back = set.assemble(&text, 1).expect("a listed instruction");
                // The same instruction and operands; as listed, unless ignored bits were set.
                assert_eq!(back[0] == word, !text.contains(';'), "{lines:?}: {text}");
                assert_eq!(
                    set.disassemble(back[0]),
                    text.split(" ;").next().expect("text")
                );
            }
        }
        assert!(
            accepted > 1_000 && shared > 300,
            "{accepted} accepted, {shared} shared"
        );
    }

    #[test]
    fn damaged_text_never_panics() {
        let mut rng = Rng(54);
        let bits = [
            "0",
            "1",
            "-",
            "n",
            "a",
            "R",
            "Ra",
            "[",
            "]",
            "[Ra]",
            ",",
            "=",
            ";",
            ":",
            " ",
            "\n",
            "\r",
            "\t",
            "ADD",
            "x:",
            "R2",
            "0x",
            "0b2",
            "999999999999999999999",
            "é",
            "😀",
            "\u{a0}",
            "\u{202e}",
            "\0",
        ];
        let mut read = 0;
        for _ in 0..20_000 {
            let junk: String = (0..rng.below(20)).map(|_| rng.pick(&bits)).collect();
            let mut text = SMALL.to_string();
            let at = rng.below(SMALL.len());
            text.replace_range(at..(at + rng.below(3)).min(SMALL.len()), &junk);
            for text in [&text, &junk] {
                if let Ok(set) = Table::read(text, 8) {
                    read += 1;
                    let _ = set.assemble(&junk, 1 + rng.below(4));
                    let _ = set.disassemble(rng.below(1 << 31) as u32);
                }
            }
        }
        assert!(read > 1_000, "{read}");
    }
}
