//! Assembler and disassembler for Reference CPU 4 (`docs/reference-cpu-4.md`,
//! ADR 0049): Reference CPU 3's language with `LDH`, another word for `RET`,
//! and advice on numbers that fit a register but not an instruction.

use crate::Error;
use crate::cpu3::{Set, Shape, assemble_in, disassemble_in};

const SET: Set = Set {
    instructions: &INSTRUCTIONS,
    advice,
};

const INSTRUCTIONS: [(&str, u16, Shape); 29] = [
    ("NOP", 0x0000, Shape::None),
    ("RET", 0x0001, Shape::None),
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
    ("LDH", 0xD000, Shape::RN),
    ("OUT", 0xE000, Shape::R),
    ("HLT", 0xF000, Shape::None),
];

fn advice(name: &str) -> &'static str {
    match name {
        "LDI" => ". Load the low byte with LDI, then the high byte with LDH",
        "LD" => ". Put the address in a register and use LDR",
        "ST" => ". Put the address in a register and use STR",
        "ADI" => ". Put the value in a register and use ADD",
        "SBI" => ". Put the value in a register and use SUB",
        "CPI" => ". Put the value in a register and use CMP",
        "ANI" => ". Put the value in a register and use AND",
        _ => "",
    }
}

/// Assembles `source` into ROM words, as [`crate::cpu3::assemble`] does.
pub fn assemble(source: &str) -> Result<Vec<u16>, Vec<Error>> {
    assemble_in(&SET, source)
}

/// One ROM word as assembly, as [`crate::cpu3::disassemble`] writes it.
pub fn disassemble(word: u16) -> String {
    disassemble_in(&SET, word)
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

    /// The code blocks of the page's section `from`, up to the section `to`.
    fn programs(from: &str, to: &str) -> Vec<String> {
        let page = include_str!("../../../docs/reference-cpu-4.md").replace("\r\n", "\n");
        let start = page.find(from).expect("section");
        let end = page[start..].find(to).map_or(page.len(), |at| start + at);
        let blocks = page[start..end].split("```\n").skip(1).step_by(2);
        blocks.map(str::to_string).collect()
    }

    #[test]
    fn the_specification_words_and_programs_assemble() {
        // Every row of the page's "Examples of words": | `instruction` | `0xWORD` | ... |
        let page = include_str!("../../../docs/reference-cpu-4.md");
        let mut rows = 0;
        for line in page.lines() {
            let cells: Vec<&str> = line.split('`').collect();
            if let ["| ", text, " | ", word, ..] = cells[..]
                && let Some(hex) = word.strip_prefix("0x")
                && hex.len() == 4
            {
                let word = u16::from_str_radix(hex, 16).expect("hex");
                assert_eq!(assemble(text), Ok(vec![word]), "{text}");
                rows += 1;
            }
        }
        assert_eq!(rows, 13);
        let [sum, keys] = &programs("## Assembly language", "## Multiply")[..] else {
            panic!("two programs")
        };
        assert_eq!(
            assemble(sum),
            Ok(vec![
                0x1000, 0x1400, 0xD401, 0x1C08, 0x4900, 0x6201, 0x7401, 0x8C01, 0xB204, 0xE000,
                0xF000
            ])
        );
        assert_eq!(
            assemble(keys),
            Ok(vec![0x14FF, 0x18FC, 0x4100, 0x5200, 0xE000, 0xB002])
        );
        assert_eq!(
            assemble(&programs("## Multiply", "\0")[0]),
            Ok(vec![
                0x10C8, 0xD001, 0x147B, 0x1800, 0x1C08, 0x6408, 0xB408, 0x6801, 0x6007, 0x8C01,
                0xB205, 0x38FC, 0xE800, 0xF000
            ])
        );
    }

    #[test]
    fn only_ldh_and_ret_differ_from_reference_cpu_3() {
        assert_eq!(assemble("LDH R2, 171\nRET"), Ok(vec![0xD8AB, 0x0001]));
        assert_eq!(disassemble(0xD8AB), "LDH R2, 171");
        assert_eq!(disassemble(0x0001), "RET");
        for word in 0..=u16::MAX {
            if !matches!(word >> 12, 0x0 | 0xD) {
                assert_eq!(disassemble(word), crate::cpu3::disassemble(word));
            }
        }
        // Mnemonics are not reserved, so a CPU 3 program with a label LDH still assembles.
        assert_eq!(assemble("LDH: JMP LDH"), Ok(vec![0xB000]));
    }

    #[test]
    fn a_number_that_fits_a_register_says_what_to_do_instead() {
        let source = "\
LDI R0, 456
LD R0, 0x100
ST R0, 65535
ADI R0, 256
SBI R0, 256
CPI R0, 0b100000000
ANI R0, 0x1c8
LDH R0, 256
JMP 256
CALL 256
LDI R0, 65536
LDI R0, 99999999999
LDI R0, 0x
LDI R0, nowhere
LDH 5
";
        let range = "is out of range: operands are 0 to 255";
        let put = "Put the value in a register and use";
        assert_eq!(
            errors(source),
            [
                (
                    1,
                    format!("456 {range}. Load the low byte with LDI, then the high byte with LDH")
                ),
                (
                    2,
                    format!("0x100 {range}. Put the address in a register and use LDR")
                ),
                (
                    3,
                    format!("65535 {range}. Put the address in a register and use STR")
                ),
                (4, format!("256 {range}. {put} ADD")),
                (5, format!("256 {range}. {put} SUB")),
                (6, format!("0b100000000 {range}. {put} CMP")),
                (7, format!("0x1c8 {range}. {put} AND")),
                (8, format!("256 {range}")),
                (9, format!("256 {range}")),
                (10, format!("256 {range}")),
                (11, format!("65536 {range}")),
                (12, format!("99999999999 {range}")),
                (13, "0x is not a number".to_string()),
                (14, "unknown label nowhere".to_string()),
                (15, "LDH takes a register and a number or label".to_string()),
            ]
        );
        // A label past a full ROM is address 256, but gets no advice.
        let full = format!("LDI R0, end\n{}end:", "NOP\n".repeat(255));
        assert_eq!(
            errors(&full),
            [(
                1,
                "label end is past the end of the program ROM".to_string()
            )]
        );
    }

    #[test]
    fn disassembly_assembles_back_to_a_word_with_the_same_effect() {
        assert_eq!(disassemble(0x0011), "RET ; 0x0011");
        assert_eq!(disassemble(0x0002), "NOP ; 0x0002");
        assert_eq!(disassemble(0x0010), "NOP ; 0x0010");
        assert_eq!(disassemble(0xD50A), "LDH R1, 10 ; 0xD50A");
        // From the page: the bits each word's instruction uses; a reserved word does nothing.
        for word in 0..=u16::MAX {
            let expected = match (word >> 12, word & 0xF, (word >> 8) & 0xF) {
                (0x0, 1, _) => 1,
                (0x0, ..) | (0x6, 9.., _) | (0xB, _, 5..) => 0,
                (0x1..=0x3 | 0x7..=0xA | 0xD, ..) => word & 0xFCFF,
                (0x4 | 0x5, ..) => word & 0xFF00,
                (0x6, 0..=6, _) => word & 0xFF0F,
                (0x6, ..) => word & 0xFC0F,
                (0xB, ..) => word,
                (0xC, ..) => word & 0xF0FF,
                (0xE, ..) => word & 0xFC00,
                _ => 0xF000,
            };
            assert_eq!(
                assemble(&disassemble(word)),
                Ok(vec![expected]),
                "{word:04X}"
            );
        }
    }
}
