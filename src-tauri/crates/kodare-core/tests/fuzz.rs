//! A fuzz-style test of the YAML parser and the validator (T-M6-07, AC-M6-02, REQ-DEC-02): 10 000 seeded random
//! inputs of at most 4 KiB — raw bytes, YAML-ish token soup, and mutations of the hand-written valid fixtures — go
//! through the parser and every validator (decision, answer, proposal, closure, against a valid decision) and the
//! answer chain. Nothing may panic, every rejection carries problems, and the whole run and each single input stay
//! within a time budget. The generator is deterministic, so a failure names a reproducible case.

mod common;

use std::time::{Duration, Instant};

use kodare_core::decisions::validate::{
    answer_chain, sha256_hex, validate_answer, validate_closure, validate_decision,
    validate_proposal, ChainEntry,
};
use kodare_core::decisions::yaml::parse_node;

use common::{decision, read, root};

const CASES: usize = 10_000;
const MAX_LEN: usize = 4096;
/// The budget for one input (parse + four validations): generous for a loaded debug build, far below what an
/// exponential case would take.
const ONE: Duration = Duration::from_millis(250);
/// The budget for all inputs (debug build; a release build is about ten times faster).
const ALL: Duration = Duration::from_secs(60);

/// xorshift64*: deterministic, so a failing case reproduces from its index.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

const TOKENS: &[&str] = &[
    "a",
    "DEC-000012",
    "question_id",
    "option_ids",
    "answers",
    "questions",
    "schema_version",
    "1",
    "-1",
    "99999999999999999999",
    " ",
    "  ",
    "\n",
    "\r\n",
    "\t",
    "- ",
    ": ",
    ":",
    "#",
    "? ",
    ",",
    "[",
    "]",
    "{",
    "}",
    "&a ",
    "*a",
    "!!str ",
    "!x ",
    "|",
    "|-",
    ">",
    "'",
    "\"",
    "\\",
    "%YAML 1.2\n",
    "---\n",
    "...\n",
    "<<: ",
    "~",
    "null",
    "yes",
    "no",
    "true",
    ".inf",
    "0x1F",
    "1e5",
    "é",
    "🙂",
    "\u{0}",
    "\u{1b}",
    "\u{85}",
    "\u{2028}",
    "\u{feff}",
    "x_extra: ",
    "id: ",
    "kind: single\n",
    "kind: multiple\n",
    "kind: text\n",
    "options:\n",
];

/// One input: raw bytes, token soup, or a mutated fixture; at most [`MAX_LEN`] bytes.
fn input(rng: &mut Rng, seeds: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = match rng.below(3) {
        0 => (0..rng.below(MAX_LEN + 1))
            .map(|_| rng.next() as u8)
            .collect(),
        1 => {
            let mut s = String::new();
            for _ in 0..rng.below(400) {
                s.push_str(TOKENS[rng.below(TOKENS.len())]);
            }
            s.into_bytes()
        }
        _ => {
            let mut b = seeds[rng.below(seeds.len())].clone();
            for _ in 0..1 + rng.below(8) {
                let at = rng.below(b.len() + 1);
                match rng.below(4) {
                    0 => {
                        let t = TOKENS[rng.below(TOKENS.len())].as_bytes();
                        b.splice(at..at, t.iter().copied());
                    }
                    1 => {
                        let end = (at + rng.below(40)).min(b.len());
                        b.drain(at..end);
                    }
                    2 => {
                        // Duplicate a slice (repeated keys, deeper nesting).
                        let end = (at + rng.below(200)).min(b.len());
                        let copy = b[at..end].to_vec();
                        b.splice(at..at, copy);
                    }
                    _ => {
                        if at < b.len() {
                            b[at] = rng.next() as u8;
                        }
                    }
                }
            }
            b
        }
    };
    bytes.truncate(MAX_LEN);
    bytes
}

#[test]
fn ten_thousand_random_inputs_never_panic_and_stay_within_budget() {
    let valid = root().join("valid");
    let seeds: Vec<Vec<u8>> = [
        "DEC-000012.decision.yaml",
        "DEC-000012.answer.yaml",
        "DEC-000012.answer.2.yaml",
        "DEC-000013.decision.yaml",
        "DEC-000013.proposed.yaml",
        "DEC-000013.closed.yaml",
    ]
    .iter()
    .map(|n| {
        let mut b = read(&valid.join(n));
        b.truncate(MAX_LEN);
        b
    })
    .collect();
    let (d12, sha12) = decision("DEC-000012");
    let (d13, sha13) = decision("DEC-000013");

    let mut rng = Rng(0x6D36_2026_1128_0007);
    let start = Instant::now();
    let mut slowest = (Duration::ZERO, 0);
    let mut accepted = 0usize;
    for case in 0..CASES {
        let bytes = input(&mut rng, &seeds);
        assert!(bytes.len() <= MAX_LEN);
        let one = Instant::now();
        let _ = parse_node(&bytes);
        let results = [
            validate_decision("DEC-000012.decision.yaml", &bytes).map(drop),
            validate_answer("DEC-000012.answer.yaml", &bytes, &d12, &sha12).map(drop),
            validate_answer("DEC-000012.answer.2.yaml", &bytes, &d12, &sha12).map(drop),
            validate_proposal("DEC-000013.proposed.yaml", &bytes, &d13, &sha13).map(drop),
            validate_closure("DEC-000013.closed.yaml", &bytes, &d13, &sha13).map(drop),
        ];
        for r in &results {
            match r {
                Ok(()) => accepted += 1,
                Err(problems) => assert!(!problems.is_empty(), "case {case}: no problem named"),
            }
        }
        // The chain over the input as version 2 next to the valid version 1.
        let a1 = validate_answer("DEC-000012.answer.yaml", &seeds[1], &d12, &sha12).ok();
        let a2 = validate_answer("DEC-000012.answer.2.yaml", &bytes, &d12, &sha12).ok();
        let (s1, s2) = (sha256_hex(&seeds[1]), sha256_hex(&bytes));
        let entries = [
            ChainEntry {
                version: 1,
                sha256: &s1,
                answer: a1.as_ref(),
            },
            ChainEntry {
                version: 2,
                sha256: &s2,
                answer: a2.as_ref(),
            },
        ];
        let _ = answer_chain(&entries);
        let took = one.elapsed();
        if took > slowest.0 {
            slowest = (took, case);
        }
    }
    let all = start.elapsed();
    assert!(
        slowest.0 < ONE,
        "case {} took {:?} (budget {ONE:?})",
        slowest.1,
        slowest.0
    );
    assert!(all < ALL, "{CASES} cases took {all:?} (budget {ALL:?})");
    // The mutations keep some inputs valid, so the accepting paths run too.
    assert!(accepted > 0, "no input was accepted");
}
