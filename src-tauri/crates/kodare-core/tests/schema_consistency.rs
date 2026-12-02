//! AC-M6-01 (T-M6-01): the published JSON Schemas (`src-tauri/templates/decisions/schema/`) and the Rust validator
//! agree on the fixture corpus. Every valid fixture passes both; every invalid fixture fails Rust with the code it is
//! named after, and fails the schema — unless that code is one of the rules a schema cannot express
//! ([`RUST_ONLY`]), in which case the schema must accept the file (so the table stays exact: a rule moved into the
//! schema has to leave the table). Files the safe YAML parser rejects never reach a schema.

mod common;

use std::collections::BTreeSet;
use std::path::Path;

use kodare_core::decisions::validate::{Code, ALL, RUST_ONLY};
use kodare_core::decisions::yaml::{parse_node, Node, Value};
use serde_json::{Map, Number, Value as Json};

use common::{dirs, files, kind, read, root, Kind};

/// The codes without an `invalid/` fixture, and where they are tested instead.
const ELSEWHERE: &[(Code, &str)] = &[
    (
        Code::TooLarge,
        "a 256 KiB file: validate.rs and tests/yaml_bounds.rs",
    ),
    (Code::NotUtf8, "validate.rs and tests/yaml.rs"),
    (Code::YamlDepth, "tests/yaml.rs"),
    (Code::YamlMultipleDocuments, "tests/yaml.rs"),
    (
        Code::MergeConflict,
        "validate.rs and kodare-decision tests/commands.rs",
    ),
    (
        Code::ProposalMismatch,
        "a rule between two files: validate.rs",
    ),
    (Code::Gap, "chains/gap, chains/no-version-1"),
    (
        Code::ChainBroken,
        "chains/broken-chain, chains/invalid-version-1",
    ),
    (Code::ReplacesMismatch, "chains/replaces-mismatch"),
];

fn to_json(node: &Node) -> Json {
    match &node.value {
        Value::Null => Json::Null,
        Value::Bool(b) => Json::Bool(*b),
        Value::Int(n) => Json::Number((*n).into()),
        Value::Float(f) => Number::from_f64(*f).map_or(Json::Null, Json::Number),
        Value::Str(s) => Json::String(s.clone()),
        Value::Seq(items) => Json::Array(items.iter().map(to_json).collect()),
        Value::Map(entries) => Json::Object(
            entries
                .iter()
                .map(|e| (e.key.clone(), to_json(&e.value)))
                .collect::<Map<_, _>>(),
        ),
    }
}

struct Schemas {
    decision: jsonschema::Validator,
    answer: jsonschema::Validator,
    closed: jsonschema::Validator,
    proposed: jsonschema::Validator,
    used: jsonschema::Validator,
}

fn schema(name: &str) -> jsonschema::Validator {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../templates/decisions/schema")
        .join(format!("{name}.schema.json"));
    let json: Json = serde_json::from_slice(&read(&path)).unwrap();
    assert_eq!(
        json["$schema"],
        "https://json-schema.org/draft/2020-12/schema"
    );
    assert_eq!(json["$id"], format!("https://kodare.app/schema/{name}/v1"));
    jsonschema::draft202012::new(&json).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn schemas() -> Schemas {
    Schemas {
        decision: schema("decision"),
        answer: schema("answer"),
        closed: schema("closed"),
        proposed: schema("proposed"),
        used: schema("used"),
    }
}

impl Schemas {
    /// The schema's errors for the file `name` (None: the YAML parser rejects it first).
    fn errors(&self, name: &str, bytes: &[u8]) -> Option<Vec<String>> {
        let json = to_json(&parse_node(bytes).ok()?);
        let v = match kind(name) {
            Kind::Decision => &self.decision,
            Kind::Answer => &self.answer,
            Kind::Closed => &self.closed,
            Kind::Proposed => &self.proposed,
            Kind::Used => &self.used,
        };
        Some(
            v.iter_errors(&json)
                .map(|e| format!("{}: {e}", e.instance_path()))
                .collect(),
        )
    }
}

fn code_of(case: &str) -> Code {
    let name = case.split("--").next().unwrap();
    Code::parse(name).unwrap_or_else(|| panic!("invalid/{case}: {name} is not a code"))
}

#[test]
fn valid_fixtures_pass_rust_and_the_schemas() {
    let s = schemas();
    let dir = root().join("valid");
    let names = files(&dir);
    assert!(names.len() >= 11, "{names:?}");
    for name in names {
        let bytes = read(&dir.join(&name));
        if let Err(p) = common::check(&name, &bytes) {
            panic!("valid/{name}: Rust: {p:#?}");
        }
        let errors = s.errors(&name, &bytes).expect("parses");
        assert!(errors.is_empty(), "valid/{name}: schema: {errors:#?}");
    }
}

#[test]
fn invalid_fixtures_fail_rust_with_their_code_and_the_schema_unless_rust_only() {
    let s = schemas();
    let rust_only: BTreeSet<Code> = RUST_ONLY.iter().map(|&(c, _)| c).collect();
    for case in dirs(&root().join("invalid")) {
        let dir = root().join("invalid").join(&case);
        let names = files(&dir);
        assert_eq!(names.len(), 1, "invalid/{case}: one file per case");
        let name = &names[0];
        let bytes = read(&dir.join(name));
        let code = code_of(&case);
        let problems =
            common::check(name, &bytes).expect_err(&format!("invalid/{case}: Rust accepts it"));
        assert!(
            problems.iter().any(|p| p.code == code),
            "invalid/{case}: Rust reports {problems:#?}, not {code}"
        );
        match s.errors(name, &bytes) {
            None => assert!(
                code.as_str().starts_with("yaml_"),
                "invalid/{case}: does not parse"
            ),
            Some(errors) if rust_only.contains(&code) => assert!(
                errors.is_empty(),
                "invalid/{case}: {code} is rust_only, yet the schema rejects it: {errors:#?}"
            ),
            Some(errors) => assert!(!errors.is_empty(), "invalid/{case}: the schema accepts it"),
        }
    }
}

#[test]
fn every_code_has_a_fixture_or_a_named_test() {
    let covered: BTreeSet<Code> = dirs(&root().join("invalid"))
        .iter()
        .map(|c| code_of(c))
        .collect();
    for &code in ALL {
        let elsewhere = ELSEWHERE.iter().any(|&(c, _)| c == code);
        assert!(
            covered.contains(&code) != elsewhere,
            "{code}: needs exactly one of an invalid/ fixture or an ELSEWHERE entry"
        );
    }
}

#[test]
fn the_schemas_carry_their_template_stamp_first() {
    for name in ["decision", "answer", "closed", "proposed", "used"] {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../templates/decisions/schema")
            .join(format!("{name}.schema.json"));
        let text = String::from_utf8(read(&path)).unwrap();
        let first = text.lines().next().unwrap();
        assert!(
            first.starts_with(&format!(
                "{{\"$comment\": \"Kodare template {name}-schema v1."
            )),
            "{first}"
        );
    }
}
