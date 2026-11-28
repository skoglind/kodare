//! The safe YAML parser and the answer writer (T-DEC-03, AC-M6-02): the worked example of the decision protocol (§9)
//! byte for byte, every error code, hostile inputs, and randomised round trips.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use kodare_core::decisions::answer::{Answer, AnsweredBy, QuestionAnswer};
use kodare_core::decisions::yaml::{
    emit_answer, parse, parse_node, Value, YamlError, YamlErrorCode, MAX_BYTES, MAX_DEPTH,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};

const DEC12: &str = include_str!("fixtures/yaml/DEC-000012.decision.yaml");
const DEC12_V1: &str = include_str!("fixtures/yaml/DEC-000012.answer.yaml");
const DEC12_V2: &str = include_str!("fixtures/yaml/DEC-000012.answer.2.yaml");
const DEC13: &str = include_str!("fixtures/yaml/DEC-000013.decision.yaml");
const DEC13_V1: &str = include_str!("fixtures/yaml/DEC-000013.answer.yaml");

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn err(yaml: &[u8]) -> YamlError {
    parse_node(yaml).expect_err(&format!(
        "{:?} should be rejected",
        String::from_utf8_lossy(yaml)
    ))
}

fn code(yaml: &str) -> YamlErrorCode {
    err(yaml.as_bytes()).code
}

// ---- §9: the worked example --------------------------------------------------------------------------------------

#[test]
fn section9_hashes_are_the_ones_in_the_spec() {
    assert_eq!(
        sha256(DEC12.as_bytes()),
        "d3dee04cb91c89907505423185d21efc37ebab782aa6c76b82e6b98adb1ca8a1"
    );
    assert_eq!(
        sha256(DEC12_V1.as_bytes()),
        "f85e5bfa29975e72ec3f0ff3c311242b17b60ffd911d0f3a6e41a5b1d05888ca"
    );
}

#[test]
fn section9_answers_round_trip_byte_for_byte() {
    for text in [DEC12_V1, DEC12_V2, DEC13_V1] {
        let answer: Answer = parse(text.as_bytes()).unwrap();
        let emitted = emit_answer(&answer);
        assert_eq!(emitted, text);
        assert_eq!(sha256(emitted.as_bytes()), sha256(text.as_bytes()));
        assert_eq!(parse::<Answer>(emitted.as_bytes()).unwrap(), answer);
    }
}

#[test]
fn section9_answer_fields_are_read_as_written() {
    let v1: Answer = parse(DEC12_V1.as_bytes()).unwrap();
    assert_eq!(v1.schema_version, 1);
    assert_eq!(v1.decision_id, "DEC-000012");
    assert_eq!(v1.decision_sha256, sha256(DEC12.as_bytes()));
    assert_eq!(v1.answered_at, "2026-11-28T15:20:41+01:00");
    assert_eq!(v1.answered_by, AnsweredBy::User);
    assert_eq!(v1.replaces_sha256, None);
    assert_eq!(v1.answers.len(), 3);
    assert_eq!(
        v1.answers[1],
        QuestionAnswer {
            question_id: "targets".into(),
            option_ids: Some(vec!["disk".into(), "clipboard".into()]),
            comment: Some("Clipboard only for small reports.".into()),
            ..Default::default()
        }
    );
    assert_eq!(v1.answers[2].text.as_deref(), Some("report-{title}-{date}"));

    let v2: Answer = parse(DEC12_V2.as_bytes()).unwrap();
    assert_eq!(v2.answer_version, 2);
    assert_eq!(v2.replaces_sha256, Some(sha256(DEC12_V1.as_bytes())));
    assert_eq!(v2.answers[2].option_ids, Some(vec!["yes".to_string()]));
    assert!(v2.note.is_some());

    let auto: Answer = parse(DEC13_V1.as_bytes()).unwrap();
    assert_eq!(auto.answered_by, AnsweredBy::ClaudeAuto);
    assert_eq!(auto.countdown_seconds, Some(10));
    assert_eq!(
        auto.answers[0].other_text.as_deref(),
        Some("Nothing to show yet.")
    );
}

#[test]
fn section9_decisions_parse() {
    for text in [DEC12, DEC13] {
        let node = parse_node(text.as_bytes()).unwrap();
        let Value::Map(entries) = node.value else {
            panic!("a mapping")
        };
        assert_eq!(entries[0].key, "schema_version");
        assert_eq!(entries[0].value.value, Value::Int(1));
    }
    // Block scalars keep their text, code fence included; the timestamp stays a string.
    #[derive(Deserialize)]
    struct Ctx {
        description: String,
    }
    #[derive(Deserialize)]
    struct Dec {
        created_at: String,
        blocking: Vec<String>,
        context: Ctx,
    }
    let d: Dec = parse(DEC12.as_bytes()).unwrap();
    assert_eq!(d.created_at, "2026-11-28T14:05:00+01:00");
    assert_eq!(d.blocking, ["T-42", "T-43"]);
    assert!(d.context.description.ends_with(
        "```rust\npub fn export(report: &Report) -> Result<Vec<u8>, ExportError>\n```\n"
    ));
}

#[test]
fn every_optional_answer_field_is_written_in_spec_order() {
    let a = Answer {
        schema_version: 1,
        decision_id: "DEC-000001".into(),
        decision_sha256: "a".repeat(64),
        answered_at: "2026-11-28T16:30:00Z".into(),
        answer_version: 2,
        replaces_sha256: Some("1".repeat(64)),
        answered_by: AnsweredBy::ClaudeAuto,
        proposal_sha256: Some("0e12".to_string() + &"0".repeat(60)),
        countdown_seconds: Some(3),
        answers: vec![QuestionAnswer {
            question_id: "q".into(),
            option_ids: Some(vec![]),
            other_text: Some("o".into()),
            text: Some("t".into()),
            comment: Some("c".into()),
        }],
        note: Some("Line one.\nLine two: \"quoted\".\n".into()),
    };
    let text = emit_answer(&a);
    assert_eq!(
        text,
        format!(
            "schema_version: 1\ndecision_id: DEC-000001\ndecision_sha256: {}\nanswered_at: 2026-11-28T16:30:00Z\n\
             answer_version: 2\nreplaces_sha256: \"{}\"\nanswered_by: claude_auto\nproposal_sha256: \"0e12{}\"\n\
             countdown_seconds: 3\nanswers:\n  - question_id: q\n    option_ids: []\n    other_text: o\n    text: t\n\
             \x20   comment: c\nnote: \"Line one.\\nLine two: \\\"quoted\\\".\\n\"\n",
            "a".repeat(64),
            "1".repeat(64),
            "0".repeat(60)
        )
    );
    assert_eq!(parse::<Answer>(text.as_bytes()).unwrap(), a);
    let empty = Answer {
        answers: vec![],
        note: None,
        ..a
    };
    assert!(emit_answer(&empty).ends_with("countdown_seconds: 3\nanswers: []\n"));
    assert_eq!(
        parse::<Answer>(emit_answer(&empty).as_bytes()).unwrap(),
        empty
    );
}

// ---- The error codes ---------------------------------------------------------------------------------------------

#[test]
fn too_large_is_rejected_before_parsing() {
    // Exactly the cap: fine (comment lines, then one key).
    let mut ok = String::from("a: 1\n");
    while ok.len() < MAX_BYTES {
        let room = MAX_BYTES - ok.len();
        ok.push_str(&format!("#{}\n", "x".repeat(room.clamp(2, 80) - 2)));
    }
    assert_eq!(ok.len(), MAX_BYTES);
    parse_node(ok.as_bytes()).unwrap();
    // One byte more: rejected, even though the extra byte would be a syntax error (nothing is parsed).
    let mut big = ok.into_bytes();
    big.push(b'[');
    let e = err(&big);
    assert_eq!(e.code, YamlErrorCode::TooLarge);
    assert_eq!((e.line, e.column), (None, None));
}

#[test]
fn not_utf8_is_rejected_with_its_position() {
    let e = err(b"a: 1\nb: x\xffy\n");
    assert_eq!(e.code, YamlErrorCode::NotUtf8);
    assert_eq!((e.line, e.column), (Some(2), Some(5)));
    // UTF-16 with its BOM.
    let utf16: Vec<u8> = "\u{FEFF}a: 1\n"
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    assert_eq!(err(&utf16).code, YamlErrorCode::NotUtf8);
    // Overlong encodings and lone surrogates are not UTF-8 either.
    assert_eq!(err(b"a: \xc0\xaf\n").code, YamlErrorCode::NotUtf8);
    assert_eq!(err(b"a: \xed\xa0\x80\n").code, YamlErrorCode::NotUtf8);
}

#[test]
fn tags_are_rejected() {
    for yaml in [
        "a: !!python/object:os.system [\"rm -rf /\"]\n",
        "a: !!python/object/apply:os.system [\"id\"]\n",
        "a: !foo bar\n",
        "a: !!str yes\n",
        "a: !!int 1\n",
        "a: ! bar\n",
        "a: !<tag:yaml.org,2002:str> bar\n",
        "--- !!map\na: 1\n",
        "a: !!seq [1]\n",
        "!!str a: 1\n",
        "%TAG !e! tag:example.com,2000:\n--- \na: !e!x 1\n",
        "- !!binary aGk=\n",
    ] {
        assert_eq!(code(yaml), YamlErrorCode::Tag, "{yaml:?}");
    }
    let e = err(b"a: 1\nb: !foo x\n");
    assert_eq!((e.line, e.column), (Some(2), Some(4)));
}

#[test]
fn anchors_and_aliases_are_rejected() {
    for yaml in [
        "a: &x 1\n",
        "a: &x 1\nb: *x\n",
        "a: &x [1]\n",
        "a: &x {b: 1}\n",
        "&x a: 1\n",
        "base: &b {x: 1}\nderived:\n  <<: *b\n",
        "*x : 1\n",
    ] {
        let e = err(yaml.as_bytes());
        assert!(
            matches!(e.code, YamlErrorCode::Alias | YamlErrorCode::Syntax),
            "{yaml:?}: {e}"
        );
        if yaml.starts_with('*') {
            continue; // an alias to an unknown anchor: the parser's own error is fine too
        }
        assert_eq!(e.code, YamlErrorCode::Alias, "{yaml:?}");
    }
}

/// The classic "billion laughs": 9 levels × 9 aliases. Rejected at the first anchor, nothing expanded.
pub fn billion_laughs() -> String {
    let mut s = String::from("lol0: &l0 [\"lol\", \"lol\", \"lol\", \"lol\", \"lol\", \"lol\", \"lol\", \"lol\", \"lol\"]\n");
    for i in 1..=9 {
        let p = i - 1;
        s.push_str(&format!(
            "lol{i}: &l{i} [*l{p}, *l{p}, *l{p}, *l{p}, *l{p}, *l{p}, *l{p}, *l{p}, *l{p}]\n"
        ));
    }
    s
}

#[test]
fn billion_laughs_is_rejected_quickly() {
    let doc = billion_laughs();
    let start = Instant::now();
    let e = err(doc.as_bytes());
    assert!(
        start.elapsed() < Duration::from_millis(50),
        "{:?}",
        start.elapsed()
    );
    assert_eq!(e.code, YamlErrorCode::Alias);
    assert_eq!((e.line, e.column), (Some(1), Some(7)));
}

#[test]
fn nesting_is_bounded() {
    let flow = |n: usize| format!("{}{}\n", "[".repeat(n), "]".repeat(n));
    parse_node(flow(MAX_DEPTH).as_bytes()).unwrap();
    assert_eq!(code(&flow(MAX_DEPTH + 1)), YamlErrorCode::Depth);
    let e = err(flow(1000).as_bytes());
    assert_eq!(e.code, YamlErrorCode::Depth, "{e}");
    // As deep as the size cap allows, in flow and block style, and unclosed: no stack overflow.
    assert_eq!(code(&flow(MAX_BYTES / 2 - 1)), YamlErrorCode::Depth);
    assert_eq!(code(&"[".repeat(MAX_BYTES)), YamlErrorCode::Depth);
    assert_eq!(code(&"{a: ".repeat(MAX_BYTES / 4)), YamlErrorCode::Depth);
    let mut block = String::new();
    for i in 0..(MAX_DEPTH + 1) {
        block.push_str(&format!("{}k:\n", " ".repeat(i)));
    }
    block.push_str(&format!("{}v\n", " ".repeat(MAX_DEPTH + 1)));
    assert_eq!(code(&block), YamlErrorCode::Depth);
    let mut dashes = String::new();
    for i in 0..300 {
        dashes.push_str(&format!("{}-\n", " ".repeat(i * 2)));
    }
    assert_eq!(code(&dashes), YamlErrorCode::Depth);
}

#[test]
fn duplicate_keys_are_rejected() {
    for yaml in [
        "a: 1\na: 2\n",
        "a: 1\n\"a\": 2\n",
        "a: 1\n'a': 2\n",
        "x:\n  b: 1\n  c: 2\n  b: 3\n",
        "{a: 1, a: 1}\n",
        "- {k: 1, k: 2}\n",
    ] {
        assert_eq!(code(yaml), YamlErrorCode::DuplicateKey, "{yaml:?}");
    }
    let e = err(b"a: 1\nb: 2\na: 3\n");
    assert_eq!((e.line, e.column), (Some(3), Some(1)));
    assert!(e.message.contains("\"a\""));
}

#[test]
fn syntax_errors_carry_a_position() {
    for yaml in [
        "a: [1, 2\n",
        "a: {b: 1\n",
        "a: \"open\n",
        "a: b: c\n",
        "  a: 1\n b: 2\n",
        "? [a]\n: 1\n",
        "{[a]: 1}\n",
        "? {a: 1}\n: 2\n",
        "a:\n\t- 1\n",
    ] {
        let e = err(yaml.as_bytes());
        assert_eq!(e.code, YamlErrorCode::Syntax, "{yaml:?}: {e}");
        assert!(e.line.is_some() && e.column.is_some(), "{yaml:?}: {e}");
    }
}

#[test]
fn a_second_document_is_rejected() {
    for yaml in [
        "a: 1\n---\nb: 2\n",
        "---\na: 1\n...\n---\nb: 2\n",
        "a: 1\n---\n",
        "--- 1\n--- 2\n",
    ] {
        assert_eq!(code(yaml), YamlErrorCode::MultipleDocuments, "{yaml:?}");
    }
    // One explicit document, with or without its end marker, is fine.
    parse_node(b"---\na: 1\n").unwrap();
    parse_node(b"---\na: 1\n...\n").unwrap();
    parse_node(b"%YAML 1.2\n---\na: 1\n").unwrap();
}

#[test]
fn type_errors_name_the_path_and_position() {
    // A number where a string is expected is never converted.
    let text = DEC12_V1.replace("question_id: naming", "question_id: 12");
    let e = parse::<Answer>(text.as_bytes()).unwrap_err();
    assert_eq!(e.code, YamlErrorCode::Type);
    assert_eq!(e.path.as_deref(), Some("answers[2].question_id"));
    assert_eq!((e.line, e.column), (Some(13), Some(18)));
    // A missing field: the mapping that lacks it.
    let text = DEC12_V1.replace("answered_by: user\n", "");
    let e = parse::<Answer>(text.as_bytes()).unwrap_err();
    assert_eq!(e.code, YamlErrorCode::Type);
    assert!(e.message.contains("answered_by"), "{e}");
    assert_eq!((e.line, e.column), (Some(1), Some(1)));
    // An unknown enum value.
    let text = DEC12_V1.replace("answered_by: user", "answered_by: admin");
    let e = parse::<Answer>(text.as_bytes()).unwrap_err();
    assert_eq!(e.path.as_deref(), Some("answered_by"));
    assert_eq!(e.line, Some(6));
    // A boolean, null or list where a string is expected.
    for (from, to) in [
        ("text: report-{title}-{date}", "text: true"),
        ("text: report-{title}-{date}", "text: [a]"),
        ("option_ids: [csv]", "option_ids: csv"),
        ("option_ids: [csv]", "option_ids: [1]"),
        ("answer_version: 1", "answer_version: \"1\""),
        ("answer_version: 1", "answer_version: -1"),
        ("answer_version: 1", "answer_version: 1.0"),
    ] {
        let text = DEC12_V1.replace(from, to);
        let e = parse::<Answer>(text.as_bytes()).unwrap_err();
        assert_eq!(e.code, YamlErrorCode::Type, "{to}: {e}");
    }
    // A struct is never read from a list (serde's derive would take the fields by position).
    #[derive(Debug, Deserialize)]
    #[allow(dead_code)]
    struct P {
        a: String,
        b: String,
    }
    assert_eq!(
        parse::<P>(b"[x, y]\n").unwrap_err().code,
        YamlErrorCode::Type
    );
    // An empty file is a null document: a type error for a struct.
    assert_eq!(parse::<P>(b"").unwrap_err().code, YamlErrorCode::Type);
    assert_eq!(
        parse::<P>(b"# only a comment\n").unwrap_err().code,
        YamlErrorCode::Type
    );
    // An integer out of range.
    assert_eq!(code("a: 99999999999999999999\n"), YamlErrorCode::Type);
}

#[test]
fn error_codes_serialize_as_stable_strings() {
    let codes = [
        (YamlErrorCode::TooLarge, "tooLarge"),
        (YamlErrorCode::NotUtf8, "notUtf8"),
        (YamlErrorCode::Tag, "tag"),
        (YamlErrorCode::Alias, "alias"),
        (YamlErrorCode::Depth, "depth"),
        (YamlErrorCode::DuplicateKey, "duplicateKey"),
        (YamlErrorCode::Syntax, "syntax"),
        (YamlErrorCode::MultipleDocuments, "multipleDocuments"),
        (YamlErrorCode::Type, "type"),
    ];
    for (c, s) in codes {
        assert_eq!(c.as_str(), s);
        assert_eq!(serde_json::to_value(c).unwrap(), serde_json::json!(s));
    }
    let e = err(b"a: 1\na: 2\n");
    assert_eq!(
        serde_json::to_value(&e).unwrap(),
        serde_json::json!({
            "code": "duplicateKey",
            "message": "the key \"a\" appears twice in this mapping",
            "line": 2,
            "column": 1,
            "path": null
        })
    );
    assert_eq!(
        e.to_string(),
        "the key \"a\" appears twice in this mapping (line 2, column 1)"
    );
}

// ---- Accepted inputs ---------------------------------------------------------------------------------------------

#[test]
fn yaml_1_1_booleans_and_numbers_stay_strings() {
    let m: BTreeMap<String, String> =
        parse(b"a: yes\nb: no\nc: on\nd: off\ne: y\nf: 1:20\ng: 0b101\nh: 1_000\ni: 2001-12-14\n")
            .unwrap();
    assert_eq!(m["a"], "yes");
    assert_eq!(m["b"], "no");
    assert_eq!(m["c"], "on");
    assert_eq!(m["f"], "1:20");
    assert_eq!(m["g"], "0b101");
    assert_eq!(m["h"], "1_000");
    assert_eq!(m["i"], "2001-12-14");
    let node = parse_node(b"- true\n- ~\n- 1\n- 1.5\n- \"1\"\n- '~'\n- |\n  x\n").unwrap();
    let Value::Seq(items) = node.value else {
        panic!("a list")
    };
    let values: Vec<Value> = items.into_iter().map(|n| n.value).collect();
    assert_eq!(
        values,
        [
            Value::Bool(true),
            Value::Null,
            Value::Int(1),
            Value::Float(1.5),
            Value::Str("1".into()),
            Value::Str("~".into()),
            Value::Str("x\n".into()),
        ]
    );
}

#[test]
fn crlf_and_a_leading_bom_are_accepted() {
    let crlf = DEC12_V1.replace('\n', "\r\n");
    assert_eq!(
        parse::<Answer>(crlf.as_bytes()).unwrap(),
        parse::<Answer>(DEC12_V1.as_bytes()).unwrap()
    );
    let bom = format!("\u{FEFF}{DEC12_V1}");
    assert_eq!(
        parse::<Answer>(bom.as_bytes()).unwrap(),
        parse::<Answer>(DEC12_V1.as_bytes()).unwrap()
    );
}

#[test]
fn a_huge_scalar_within_the_cap_is_read() {
    let body = "x".repeat(MAX_BYTES - 20);
    let yaml = format!("note: {body}\n");
    let m: BTreeMap<String, String> = parse(yaml.as_bytes()).unwrap();
    assert_eq!(m["note"].len(), body.len());
    let quoted = format!("note: \"{}\"\n", "\\\"".repeat((MAX_BYTES - 20) / 2));
    let m: BTreeMap<String, String> = parse(quoted.as_bytes()).unwrap();
    assert_eq!(m["note"].len(), (MAX_BYTES - 20) / 2);
}

#[test]
fn pathological_documents_within_the_cap_are_fast() {
    let many_keys: String = (0..20_000).map(|i| format!("k{i}: v\n")).collect();
    let many_items = format!("[{}]\n", "1, ".repeat(MAX_BYTES / 3 - 2));
    let long_key = format!("{}: 1\n", "k".repeat(1000));
    let spaces = format!("a: {}b\n", " ".repeat(MAX_BYTES - 10));
    let flow_keys = format!(
        "{{{}}}\n",
        (0..10_000)
            .map(|i| format!("k{i}: 1, "))
            .collect::<String>()
    );
    for doc in [many_keys, many_items, long_key, spaces, flow_keys] {
        assert!(doc.len() <= MAX_BYTES, "{}", doc.len());
        let start = Instant::now();
        let _ = parse_node(doc.as_bytes());
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "{:?}",
            start.elapsed()
        );
    }
}

// ---- Randomised ----------------------------------------------------------------------------------------------------

/// A small deterministic generator (xorshift64*), so failures reproduce.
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

    fn string(&mut self) -> String {
        const PIECES: &[&str] = &[
            "a", "Z", "0", "1", " ", "  ", "-", "- ", ":", ": ", "#", " #", "?", ",", "[", "]",
            "{", "}", "&", "*", "!", "|", ">", "'", "\"", "%", "@", "`", "\\", "\n", "\r", "\t",
            "\r\n", "yes", "no", "null", "~", "true", "1e5", "0x1F", ".inf", "---", "...", "<<",
            "=", "é", "日本", "🙂", "\u{0}", "\u{7}", "\u{1b}", "\u{7f}", "\u{85}", "\u{a0}",
            "\u{2028}", "\u{2029}", "\u{feff}", "\u{fffd}", "1_000", "1:20", ".", "e", "+", "_",
        ];
        let n = self.below(8);
        (0..n).map(|_| PIECES[self.below(PIECES.len())]).collect()
    }

    fn opt(&mut self) -> Option<String> {
        (self.below(3) > 0).then(|| self.string())
    }
}

#[test]
fn random_answers_round_trip() {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for _ in 0..3000 {
        let answers = (0..rng.below(4))
            .map(|_| QuestionAnswer {
                question_id: rng.string(),
                option_ids: (rng.below(2) == 0)
                    .then(|| (0..rng.below(4)).map(|_| rng.string()).collect()),
                other_text: rng.opt(),
                text: rng.opt(),
                comment: rng.opt(),
            })
            .collect();
        let a = Answer {
            schema_version: rng.next() as u32,
            decision_id: rng.string(),
            decision_sha256: rng.string(),
            answered_at: rng.string(),
            answer_version: rng.next() as u32,
            replaces_sha256: rng.opt(),
            answered_by: if rng.below(2) == 0 {
                AnsweredBy::User
            } else {
                AnsweredBy::ClaudeAuto
            },
            proposal_sha256: rng.opt(),
            countdown_seconds: (rng.below(2) == 0).then(|| rng.next() as u32),
            answers,
            note: rng.opt(),
        };
        let text = emit_answer(&a);
        assert!(text.ends_with('\n') && !text.contains('\r'), "{text:?}");
        let back = parse::<Answer>(text.as_bytes()).unwrap_or_else(|e| panic!("{e}\n{text}"));
        assert_eq!(back, a, "{text}");
        assert_eq!(emit_answer(&back), text);
    }
}

#[test]
fn random_mutations_never_panic() {
    let mut rng = Rng(0xD1B5_4A32_D192_ED03);
    let seeds = [DEC12, DEC12_V1, DEC12_V2, DEC13, DEC13_V1];
    const NOISE: &[&[u8]] = &[
        b"&a ",
        b"*a",
        b"!!str ",
        b"!x ",
        b"[",
        b"]",
        b"{",
        b"}",
        b"\n---\n",
        b"\n...\n",
        b"? ",
        b": ",
        b"- ",
        b"\t",
        b"\"",
        b"'",
        b"|",
        b">",
        b"\xff",
        b"\xc3",
        b"\r",
        b"#",
        b"%YAML 1.2\n",
        b"\x00",
        b"<<: ",
        b",",
    ];
    for _ in 0..5000 {
        let mut bytes = seeds[rng.below(seeds.len())].as_bytes().to_vec();
        for _ in 0..1 + rng.below(4) {
            let at = rng.below(bytes.len() + 1);
            match rng.below(3) {
                0 => {
                    let n = NOISE[rng.below(NOISE.len())];
                    bytes.splice(at..at, n.iter().copied());
                }
                1 => {
                    let end = (at + rng.below(20)).min(bytes.len());
                    bytes.drain(at..end);
                }
                _ => {
                    if at < bytes.len() {
                        bytes[at] = rng.next() as u8;
                    }
                }
            }
        }
        match parse_node(&bytes) {
            Ok(_) => {}
            Err(e) => {
                if e.code != YamlErrorCode::TooLarge {
                    assert!(e.line.is_some() || e.code == YamlErrorCode::Syntax, "{e}");
                }
            }
        }
        let _ = parse::<Answer>(&bytes);
    }
}
