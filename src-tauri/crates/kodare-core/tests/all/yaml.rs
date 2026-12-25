//! The safe YAML parser and the answer writer.

use std::time::{Duration, Instant};

use kodare_core::decisions::answer::{Answer, AnsweredBy, QuestionAnswer};
use kodare_core::decisions::emit::emit_answer;
use kodare_core::decisions::validate::validate_answer;
use kodare_core::records::yaml::{parse_node, Value, YamlErrorCode, MAX_BYTES, MAX_DEPTH};

use crate::common::{decision, valid, Rng};

/// Kodare writes a correction beside the file, and its hash is of these bytes.
#[test]
fn an_answer_is_written_as_it_was_read() {
    for (name, id) in [
        ("DEC-000012.answer.yaml", "DEC-000012"),
        ("DEC-000012.answer.2.yaml", "DEC-000012"),
        ("DEC-000013.answer.yaml", "DEC-000013"),
    ] {
        let (d, sha) = decision(id);
        let bytes = valid(name);
        let answer = validate_answer(name, &bytes, &d, &sha).unwrap();
        assert_eq!(emit_answer(&answer).as_bytes(), bytes);
        // From an editor on Windows.
        let crlf = String::from_utf8(bytes).unwrap().replace('\n', "\r\n");
        let bom = format!("\u{FEFF}{crlf}");
        let read = validate_answer(name, bom.as_bytes(), &d, &sha).unwrap();
        assert_eq!(read, answer);
    }
}

#[test]
fn what_is_not_plain_yaml_is_refused_at_once() {
    use YamlErrorCode::{Alias, Depth, DuplicateKey, MultipleDocuments, NotUtf8, Tag, TooLarge};
    let code = |yaml: &[u8]| {
        let started = Instant::now();
        let code = parse_node(yaml).unwrap_err().code;
        assert!(started.elapsed() < Duration::from_secs(2));
        code
    };
    for (yaml, want) in [
        ("a: !!python/object:os.system [\"id\"]\n", Tag),
        ("a: !foo bar\n", Tag),
        ("a: !!str yes\n", Tag),
        ("--- !!map\na: 1\n", Tag),
        ("%TAG !e! tag:example.com,2000:\n--- \na: !e!x 1\n", Tag),
        ("a: &x 1\nb: *x\n", Alias),
        ("&x a: 1\n", Alias),
        ("base: &b {x: 1}\nderived:\n  <<: *b\n", Alias),
        ("a: 1\n\"a\": 2\n", DuplicateKey),
        ("- {k: 1, k: 2}\n", DuplicateKey),
        ("a: 1\n---\nb: 2\n", MultipleDocuments),
    ] {
        assert_eq!(code(yaml.as_bytes()), want, "{yaml:?}");
    }
    assert_eq!(code(b"a: x\xffy\n"), NotUtf8);

    // Each alias nine of the one before: refused at the first anchor.
    let mut laughs = String::from("a0: &a0 [lol, lol]\n");
    for i in 1..=9 {
        let nine = format!("*a{}, ", i - 1).repeat(9);
        laughs.push_str(&format!("a{i}: &a{i} [{nine}]\n"));
    }
    assert_eq!(code(laughs.as_bytes()), Alias);
    assert_eq!(code(&vec![b'a'; MAX_BYTES + 1]), TooLarge);
    // As deep as the size allows: no stack overflow.
    let flow = |n: usize| "[".repeat(n) + &"]".repeat(n);
    parse_node(flow(MAX_DEPTH).as_bytes()).unwrap();
    assert_eq!(code(flow(MAX_DEPTH + 1).as_bytes()), Depth);
    assert_eq!(code("[".repeat(MAX_BYTES).as_bytes()), Depth);
    assert_eq!(code("{a: ".repeat(MAX_BYTES / 4).as_bytes()), Depth);
    let block: String = (0..400).map(|i| " ".repeat(i) + "k:\n").collect();
    assert_eq!(code(block.as_bytes()), Depth);
    // Within the size, and not slow.
    let keys: String = (0..20_000).map(|i| format!("k{i}: v\n")).collect();
    let started = Instant::now();
    parse_node(keys.as_bytes()).unwrap();
    assert!(started.elapsed() < Duration::from_secs(2));
}

/// The texts of an answer in the order they stand in.
fn texts(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Str(s) => out.push(s.clone()),
        Value::Seq(items) => items.iter().for_each(|n| texts(&n.value, out)),
        Value::Map(entries) => entries.iter().for_each(|e| texts(&e.value.value, out)),
        Value::Int(_) => {}
        other => panic!("{other:?} is no text"),
    }
}

/// Texts that YAML reads as something else, or that end the line or the quotes.
#[test]
fn whatever_the_user_writes_is_read_back() {
    const PIECES: &[&str] = &[
        "a", "0", " ", "-", "- ", ": ", " #", "?", ",", "[", "]", "{", "&", "*", "!", "|", ">",
        "'", "\"", "%", "@", "`", "\\", "\n", "\r", "\t", "yes", "no", "null", "~", "true", "1e5",
        "0x1F", ".inf", "---", "...", "<<", "é", "🙂", "\u{0}", "\u{1b}", "\u{7f}", "\u{85}",
        "\u{a0}", "\u{2028}", "\u{feff}", "1_000", "1:20",
    ];
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for _ in 0..3000 {
        let mut text = || -> String { (0..rng.below(8)).map(|_| rng.of(PIECES)).collect() };
        let given: Vec<String> = (0..7).map(|_| text()).collect();
        let all = given.clone();
        let [id, option, other, words, comment, note, said] = <[String; 7]>::try_from(all).unwrap();
        let answer = Answer {
            schema_version: 1,
            decision_id: "DEC-000001".into(),
            decision_sha256: "0e12".into(),
            answered_at: "2026-11-28T15:00:00Z".into(),
            answer_version: 1,
            replaces_sha256: None,
            answered_by: AnsweredBy::User,
            proposal_sha256: None,
            countdown_seconds: None,
            answers: vec![QuestionAnswer {
                question_id: id,
                option_ids: Some(vec![option]),
                other_text: Some(other),
                text: Some(words),
                comment: Some(comment),
            }],
            note: Some(note),
            x_said_in_chat: Some(said),
        };
        let file = emit_answer(&answer);
        let node = parse_node(file.as_bytes()).unwrap_or_else(|e| panic!("{e}\n{file}"));
        let mut read = Vec::new();
        texts(&node.value, &mut read);
        assert_eq!(read[..2], ["DEC-000001", "0e12"]);
        assert_eq!(read[4..], given, "{file}");
    }
}
