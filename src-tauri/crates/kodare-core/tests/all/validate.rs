//! The validator of the decision files.

use kodare_core::decisions::emit::emit_answer;
use kodare_core::decisions::model::{Answer, AnsweredBy, QuestionAnswer};
use kodare_core::decisions::validate::{validate_answer, validate_closure, validate_decision};
use kodare_core::hex::sha256_hex;
use kodare_core::records::check::Problem;

use crate::common::{decision, valid};

fn codes(problems: &[Problem]) -> Vec<String> {
    problems.iter().map(|p| p.code.to_string()).collect()
}

/// Against the decision of its ID in the fixtures.
fn check(name: &str, bytes: &[u8]) -> Result<(), Vec<Problem>> {
    if name.ends_with(".decision.yaml") {
        return validate_decision(name, bytes).map(drop);
    }
    let (d, sha) = decision(&name[..10]);
    if name.ends_with(".closed.yaml") {
        return validate_closure(name, bytes, &d, &sha).map(drop);
    }
    validate_answer(name, bytes, &d, &sha).map(drop)
}

/// What an answer may say of its questions: the table of the form below.
#[test]
fn one_change_to_a_valid_file_makes_it_invalid() {
    let decision = [
        ("id: DEC-000012", "id: DEC-000013", "id_mismatch"),
        ("version: 1", "version: 2", "unsupported_version"),
        ("28T14:05:00+01:00", "28T14:05:00", "bad_time"),
        ("title: Storage", "titel: Storage", "unknown_field"),
        ("title: ", "title: \"\\x9b2J\" # ", "control_character"),
        ("path: src/", "path: ../", "bad_path"),
        ("path: src/", "path: /", "bad_path"),
        ("- id: csv", "- id: json", "duplicate_id"),
        ("- id: targets", "- id: format", "duplicate_id"),
        ("max_select: 2", "max_select: 4", "select_range"),
    ];
    let answer = [
        ("id: DEC-000012", "id: DEC-000013", "id_mismatch"),
        ("sha256: d", "sha256: a", "decision_mismatch"),
        ("answered_by: user", "answered_by: claude", "bad_enum"),
        ("answered_by: user\n", "", "missing_field"),
        ("answer_version: 1", "answer_version: 2", "version_mismatch"),
        ("id: naming", "id: format", "not_answered"),
    ];
    let correction = [
        ("replaces_sha256: ", "x_replaces: ", "missing_field"),
        (": user", ": claude_auto", "auto_answer_version"),
    ];
    let closure = [("sha256: 3", "sha256: a", "decision_mismatch")];
    for (name, changes) in [
        ("DEC-000012.decision.yaml", &decision[..]),
        ("DEC-000012.answer.yaml", &answer),
        ("DEC-000012.answer.2.yaml", &correction),
        ("DEC-000013.closed.yaml", &closure),
    ] {
        let text = String::from_utf8(valid(name)).unwrap();
        check(name, text.as_bytes()).unwrap();
        for (from, to, code) in changes {
            assert!(text.contains(from), "{from}");
            let problems = check(name, text.replacen(from, to, 1).as_bytes()).unwrap_err();
            let codes = codes(&problems);
            assert!(codes.iter().any(|c| c == code), "{to:?}: {codes:?}");
        }
    }
}

/// A text in a table of cases: as it is, or its parts, each with how many times.
fn case_text(v: &serde_json::Value) -> Option<String> {
    if let Some(parts) = v.as_array() {
        let part = |p: &serde_json::Value| {
            let times = p[1].as_u64().unwrap() as usize;
            p[0].as_str().unwrap().repeat(times)
        };
        return Some(parts.iter().map(part).collect());
    }
    v.as_str().map(str::to_owned)
}

/// The form reads the same table: `src/features/decisions/answerRules.test.ts`.
#[test]
fn an_answer_is_taken_exactly_when_the_form_lets_it_be_saved() {
    let table = include_str!("../../../../../src/features/decisions/answer.cases.json");
    let table: serde_json::Value = serde_json::from_str(table).unwrap();
    let questions = table["questions"].as_array().unwrap();
    for case in table["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let asked = questions.iter().find(|q| q["id"] == case["question"]);
        // JSON is YAML.
        let decision = serde_json::json!({
            "schema_version": 1, "id": "DEC-000001", "created_at": "2026-11-28T14:05:00Z", "title": "T",
            "category": "other", "priority": "normal", "blocking": [],
            "context": { "description": "D", "why_human_input": "W", "impact": "I" },
            "questions": [asked.unwrap()], "recommendation": [],
        });
        let bytes = decision.to_string().into_bytes();
        let decision = validate_decision("DEC-000001.decision.yaml", &bytes).unwrap();
        let given = &case["answer"];
        let answers = given.is_object().then(|| QuestionAnswer {
            question_id: case["question"].as_str().unwrap().to_owned(),
            option_ids: serde_json::from_value(given["option_ids"].clone()).unwrap(),
            other_text: case_text(&given["other_text"]),
            text: case_text(&given["text"]),
            comment: case_text(&given["comment"]),
        });
        let sha = sha256_hex(&bytes);
        let answer = Answer {
            schema_version: 1,
            decision_id: "DEC-000001".into(),
            decision_sha256: sha.clone(),
            answered_at: "2026-11-28T15:00:00Z".into(),
            answer_version: 1,
            replaces_sha256: None,
            answered_by: AnsweredBy::User,
            proposal_sha256: None,
            countdown_seconds: None,
            answers: answers.into_iter().collect(),
            note: None,
            x_said_in_chat: None,
        };
        // As it is saved.
        let file = emit_answer(&answer).into_bytes();
        let taken = validate_answer("DEC-000001.answer.yaml", &file, &decision, &sha);
        let ok = case["ok"].as_bool().unwrap();
        assert_eq!(taken.is_ok(), ok, "{name}: {taken:?}");
        if let Ok(read) = taken {
            assert_eq!(read, answer, "{name}");
        }
    }
}
