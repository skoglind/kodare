//! The decision fixtures, written by hand: never regenerate them. `chains/<case>/` has answers to the 12 of `valid/`.

use std::path::{Path, PathBuf};

use kodare_core::decisions::model::Decision;
use kodare_core::decisions::validate::validate_decision;
use kodare_core::fs::beneath::{self, Resolver};
use kodare_core::hex::sha256_hex;

pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/decisions")
}

/// The names in a folder, sorted.
pub fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// A file of `valid/`.
pub fn valid(name: &str) -> Vec<u8> {
    std::fs::read(root().join("valid").join(name)).unwrap()
}

/// With the SHA-256 of its file.
pub fn decision(id: &str) -> (Decision, String) {
    let name = format!("{id}.decision.yaml");
    let bytes = valid(&name);
    let decision = validate_decision(&name, &bytes).unwrap();
    (decision, sha256_hex(&bytes))
}

/// Once with each way paths are followed beneath a folder.
pub fn both(f: impl Fn()) {
    let detected = beneath::resolver();
    for r in [Resolver::Openat2, Resolver::Walk] {
        if r == Resolver::Openat2 && detected != Resolver::Openat2 {
            // Only Linux has `openat2`; there it must work (a container may forbid it).
            kodare_testkit::need_that(!cfg!(target_os = "linux"), "openat2");
            continue;
        }
        beneath::with_resolver(r, &f);
    }
}

/// xorshift64*: a failing case is the same at the next run.
pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    pub fn of<'a>(&mut self, list: &[&'a str]) -> &'a str {
        list[self.below(list.len())]
    }
}
