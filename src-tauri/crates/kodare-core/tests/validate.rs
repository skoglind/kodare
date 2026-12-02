//! The decision validator (T-M6-01, AC-M6-03, AC-M6-04, AC-M6-13): the model built from the spec's §9 files, every
//! problem reported with its path and position, the answer chain over `chains/`, automatic answers against their
//! proposal, and the parser's limits as problems. One fixture per rule is in `schema_consistency.rs`.

mod common;

use kodare_core::decisions::model::{
    AnsweredBy, Category, ClosureStatus, FileKind, FileName, PreviewKind, Priority, QuestionAnswer,
    QuestionKind,
};
use kodare_core::decisions::validate::{
    answer_chain, check_answers, check_auto_answer, sha256_hex, validate_answer, validate_closure,
    validate_decision, validate_proposal, ChainEntry, Code, Problem, VersionState,
};
use kodare_core::decisions::yaml::MAX_BYTES;

use common::{decision, files, read, root};

fn valid(name: &str) -> Vec<u8> {
    read(&root().join("valid").join(name))
}

fn codes(problems: &[Problem]) -> Vec<&'static str> {
    problems.iter().map(|p| p.code.as_str()).collect()
}

#[test]
fn the_worked_example_becomes_the_model_with_defaults() {
    let (d, sha) = decision("DEC-000012");
    assert_eq!(
        sha,
        "d3dee04cb91c89907505423185d21efc37ebab782aa6c76b82e6b98adb1ca8a1"
    );
    assert_eq!(d.id, "DEC-000012");
    assert_eq!(d.category, Category::DataModel);
    assert_eq!(d.priority, Priority::Blocking);
    assert_eq!(d.blocking, ["T-42", "T-43"]);
    assert_eq!(d.related, ["DEC-000009"]);
    assert!(d.supersedes.is_empty() && !d.requires_human);
    assert_eq!(d.context.task_id.as_deref(), Some("T-41"));
    assert_eq!(d.context.files.len(), 2);
    assert_eq!(d.context.files[0].line, Some(12));
    assert_eq!(d.context.files[1].line, None);
    let q = |id: &str| d.question(id).unwrap();
    match &q("format").kind {
        QuestionKind::Single {
            options,
            allow_other,
        } => {
            assert!(*allow_other, "single: allow_other defaults to true");
            let preview = options[0].preview.as_ref().unwrap();
            assert_eq!(preview.kind, PreviewKind::Code);
            assert_eq!(preview.language.as_deref(), Some("json"));
        }
        k => panic!("{k:?}"),
    }
    assert_eq!(
        q("targets").kind,
        QuestionKind::Multiple {
            options: q("targets").kind.options().to_vec(),
            allow_other: true,
            min_select: 1,
            max_select: 2,
        }
    );
    let compress = q("compress");
    assert!(!compress.required);
    assert!(
        !compress.kind.allow_other(),
        "yes_no: allow_other defaults to false"
    );
    let labels: Vec<_> = compress
        .kind
        .options()
        .iter()
        .map(|o| (o.id.as_str(), o.label.as_str()))
        .collect();
    assert_eq!(labels, [("yes", "Yes"), ("no", "No")]);
    assert_eq!(
        q("naming").kind,
        QuestionKind::Text {
            multiline: false,
            max_length: 200,
            placeholder: Some("e.g. report-{date}.json".into()),
        }
    );
    assert!(q("naming").required);
    assert_eq!(d.recommendation.len(), 2);

    let v1 = validate_answer(
        "DEC-000012.answer.yaml",
        &valid("DEC-000012.answer.yaml"),
        &d,
        &sha,
    )
    .unwrap();
    assert_eq!(v1.answer_version, 1);
    assert_eq!(v1.answered_by, AnsweredBy::User);
    let v2 = validate_answer(
        "DEC-000012.answer.2.yaml",
        &valid("DEC-000012.answer.2.yaml"),
        &d,
        &sha,
    )
    .unwrap();
    assert_eq!(v2.answer_version, 2);
    assert_eq!(
        v2.replaces_sha256.as_deref(),
        Some("f85e5bfa29975e72ec3f0ff3c311242b17b60ffd911d0f3a6e41a5b1d05888ca")
    );

    // The model serialises with the file's names; text questions carry no options.
    let json = serde_json::to_value(&d).unwrap();
    assert_eq!(json["questions"][3]["type"], "text");
    assert_eq!(json["questions"][2]["options"][0]["id"], "yes");
    assert!(json["questions"][3].get("options").is_none());
}

#[test]
fn defaults_of_a_minimal_decision_and_x_fields() {
    let (d, _) = decision("DEC-000014");
    assert_eq!(d.recommendation, []);
    assert!(d.context.files.is_empty() && d.context.alternatives.is_none());
    let (d, _) = decision("DEC-000015");
    assert!(d.requires_human);
    assert_eq!(d.supersedes, ["DEC-000013"]);
    match &d.question("views").unwrap().kind {
        QuestionKind::Multiple {
            min_select,
            max_select,
            allow_other,
            ..
        } => assert_eq!((*min_select, *max_select, *allow_other), (0, 2, false)),
        k => panic!("{k:?}"),
    }
    assert!(d.question("illustrate").unwrap().kind.allow_other());
}

#[test]
fn every_problem_is_reported_with_path_and_position() {
    let yaml = "\
schema_version: 1
id: DEC-000030
created_at: 2026-11-28T10:00:00Z
title: \"\"
category: other
priority: blocking
blocking: []
context:
  description: d
  why_human_input: w
  impact: i
questions:
  - id: q
    header: Q
    prompt: P
    type: single
    requried: true
    options:
      - id: a
        label: A
      - id: a
        label: B
";
    let problems = validate_decision("DEC-000031.decision.yaml", yaml.as_bytes()).unwrap_err();
    let got: Vec<(&str, &str, Option<u32>, Option<u32>)> = problems
        .iter()
        .map(|p| (p.code.as_str(), p.path.as_str(), p.line, p.column))
        .collect();
    assert_eq!(
        got,
        [
            ("id_mismatch", "id", Some(2), Some(5)),
            ("empty_text", "title", Some(4), Some(8)),
            ("priority_mismatch", "priority", Some(6), Some(11)),
            ("unknown_field", "questions[0].requried", Some(17), Some(5)),
            (
                "duplicate_id",
                "questions[0].options[1].id",
                Some(21),
                Some(13)
            ),
        ]
    );
    let shown = problems[3].to_string();
    assert!(
        shown.starts_with("17:5: questions[0].requried: unknown field \"requried\""),
        "{shown}"
    );
    assert!(shown.ends_with("(unknown_field)"), "{shown}");
    let json = serde_json::to_value(&problems[0]).unwrap();
    assert_eq!(json["code"], "id_mismatch");
    assert_eq!(json["line"], 2);
}

#[test]
fn del_and_c1_controls_are_control_characters() {
    // SEC-17: 8-bit CSI (U+009B), OSC (U+009D) and DEL pass no more than ESC does; NEL (U+0085) is C1 too.
    let with = |title: &str| {
        format!(
            "\
schema_version: 1
id: DEC-000031
created_at: 2026-11-28T10:00:00Z
title: \"{title}\"
category: other
priority: normal
blocking: []
context:
  description: d
  why_human_input: w
  impact: i
questions:
  - id: q
    header: Q
    prompt: P
    type: single
    options:
      - id: a
        label: A
      - id: b
        label: B
"
        )
    };
    let file = "DEC-000031.decision.yaml";
    for bad in [r"a\x9b31mb", r"a\u009Db", r"a\x7Fb", r"a\x1bb", r"a\x85b"] {
        let problems = validate_decision(file, with(bad).as_bytes()).unwrap_err();
        assert_eq!(codes(&problems), ["control_character"], "{bad}");
    }
    // Tab, and characters just outside the range, are text.
    for good in [r"a\tb", "a~b", r"a\xA0b", "aéb"] {
        assert!(
            validate_decision(file, with(good).as_bytes()).is_ok(),
            "{good}"
        );
    }
}

#[test]
fn a_newer_schema_version_stops_with_one_problem() {
    let yaml = b"schema_version: 2\nid: DEC-000001\nnew_field: x\n";
    let problems = validate_decision("DEC-000001.decision.yaml", yaml).unwrap_err();
    assert_eq!(codes(&problems), ["unsupported_version"]);
}

#[test]
fn parser_limits_become_problems() {
    let big = vec![b'#'; MAX_BYTES + 1];
    let p = validate_decision("DEC-000001.decision.yaml", &big).unwrap_err();
    assert_eq!(codes(&p), ["too_large"]);
    let p = validate_decision("DEC-000001.decision.yaml", b"title: \xff\n").unwrap_err();
    assert_eq!(codes(&p), ["not_utf8"]);
    let p = validate_decision("DEC-000001.decision.yaml", b"- a\n- b\n").unwrap_err();
    assert_eq!(codes(&p), ["wrong_type"]);
    let p = validate_decision("DEC-000001.decision.yaml", b"").unwrap_err();
    assert_eq!(codes(&p), ["wrong_type"]);
}

#[test]
fn a_file_name_of_another_kind_is_bad_file_name() {
    let (d, sha) = decision("DEC-000012");
    let p = validate_answer(
        "DEC-000012.decision.yaml",
        &valid("DEC-000012.answer.yaml"),
        &d,
        &sha,
    )
    .unwrap_err();
    assert_eq!(codes(&p), ["bad_file_name"]);
    assert_eq!(
        FileName::parse("DEC-000012.answer.2.yaml"),
        FileName::Protocol {
            id: "DEC-000012".into(),
            kind: FileKind::Answer(2)
        }
    );
}

/// The states of `chains/<case>/`'s answer files, in name order, with the decision's active version.
fn chain(case: &str) -> Vec<(String, VersionState)> {
    let (d, sha) = decision("DEC-000012");
    let dir = root().join("chains").join(case);
    let names = files(&dir);
    let loaded: Vec<(u32, Vec<u8>, String)> = names
        .iter()
        .map(|n| {
            let FileName::Protocol {
                kind: FileKind::Answer(v),
                ..
            } = FileName::parse(n)
            else {
                panic!("{n}")
            };
            (v, read(&dir.join(n)), n.clone())
        })
        .collect();
    let answers: Vec<_> = loaded
        .iter()
        .map(|(_, bytes, n)| validate_answer(n, bytes, &d, &sha).ok())
        .collect();
    let hashes: Vec<String> = loaded.iter().map(|(_, b, _)| sha256_hex(b)).collect();
    let entries: Vec<ChainEntry<'_>> = loaded
        .iter()
        .zip(&answers)
        .zip(&hashes)
        .map(|(((v, _, _), a), h)| ChainEntry {
            version: *v,
            sha256: h,
            answer: a.as_ref(),
        })
        .collect();
    names.into_iter().zip(answer_chain(&entries)).collect()
}

fn states(case: &str) -> Vec<(u32, VersionState)> {
    let mut out: Vec<(u32, VersionState)> = chain(case)
        .into_iter()
        .map(|(n, s)| match FileName::parse(&n) {
            FileName::Protocol {
                kind: FileKind::Answer(v),
                ..
            } => (v, s),
            _ => unreachable!(),
        })
        .collect();
    out.sort_by_key(|(v, _)| *v);
    out
}

#[test]
fn answer_chains() {
    use VersionState::{Active, Invalid, Replaced};
    assert_eq!(states("two-versions"), [(1, Replaced), (2, Active)]);
    assert_eq!(
        states("replaces-mismatch"),
        [
            (1, Replaced),
            (2, Active),
            (3, Invalid(Some(Code::ReplacesMismatch)))
        ]
    );
    assert_eq!(
        states("gap"),
        [(1, Replaced), (2, Active), (4, Invalid(Some(Code::Gap)))]
    );
    assert_eq!(
        states("broken-chain"),
        [
            (1, Active),
            (2, Invalid(None)),
            (3, Invalid(Some(Code::ChainBroken)))
        ]
    );
    assert_eq!(states("no-version-1"), [(2, Invalid(Some(Code::Gap)))]);
    assert_eq!(
        states("invalid-version-1"),
        [(1, Invalid(None)), (2, Invalid(Some(Code::ChainBroken)))]
    );
    // The chain is independent of the order of the entries.
    let h = ["a".repeat(64), "b".repeat(64)];
    let (d, sha) = decision("DEC-000012");
    let v1 = validate_answer(
        "DEC-000012.answer.yaml",
        &valid("DEC-000012.answer.yaml"),
        &d,
        &sha,
    )
    .unwrap();
    let mut v2 = v1.clone();
    v2.answer_version = 2;
    v2.replaces_sha256 = Some(h[0].clone());
    let e1 = ChainEntry {
        version: 1,
        sha256: &h[0],
        answer: Some(&v1),
    };
    let e2 = ChainEntry {
        version: 2,
        sha256: &h[1],
        answer: Some(&v2),
    };
    assert_eq!(answer_chain(&[e2, e1]), [Active, Replaced]);
    assert_eq!(answer_chain(&[]), []);
}

#[test]
fn auto_mode_files() {
    let (d, sha) = decision("DEC-000013");
    let proposal_bytes = valid("DEC-000013.proposed.yaml");
    let proposal =
        validate_proposal("DEC-000013.proposed.yaml", &proposal_bytes, &d, &sha).unwrap();
    assert_eq!(
        proposal.answers[0].other_text.as_deref(),
        Some("Nothing to show yet.")
    );
    let proposal_sha = sha256_hex(&proposal_bytes);
    let answer = validate_answer(
        "DEC-000013.answer.yaml",
        &valid("DEC-000013.answer.yaml"),
        &d,
        &sha,
    )
    .unwrap();
    assert_eq!(answer.answered_by, AnsweredBy::ClaudeAuto);
    assert_eq!(answer.countdown_seconds, Some(10));
    assert_eq!(
        check_auto_answer(&answer, Some((&proposal, &proposal_sha))),
        []
    );

    let mismatch = |p: Vec<Problem>| codes(&p) == ["proposal_mismatch"];
    assert!(mismatch(check_auto_answer(&answer, None)));
    assert!(mismatch(check_auto_answer(
        &answer,
        Some((&proposal, &"a".repeat(64)))
    )));
    let mut changed = proposal.clone();
    changed.answers[0].other_text = Some("Something else.".into());
    assert!(mismatch(check_auto_answer(
        &answer,
        Some((&changed, &proposal_sha))
    )));
    // A user's answer is not checked against a proposal.
    let (d12, sha12) = decision("DEC-000012");
    let user = validate_answer(
        "DEC-000012.answer.yaml",
        &valid("DEC-000012.answer.yaml"),
        &d12,
        &sha12,
    )
    .unwrap();
    assert_eq!(check_auto_answer(&user, None), []);

    let closure = validate_closure(
        "DEC-000013.closed.yaml",
        &valid("DEC-000013.closed.yaml"),
        &d,
        &sha,
    )
    .unwrap();
    assert_eq!(closure.status, ClosureStatus::Superseded);
    assert_eq!(closure.superseded_by.as_deref(), Some("DEC-000015"));
    let (d14, sha14) = decision("DEC-000014");
    let closure = validate_closure(
        "DEC-000014.closed.yaml",
        &valid("DEC-000014.closed.yaml"),
        &d14,
        &sha14,
    )
    .unwrap();
    assert_eq!(
        (closure.status, closure.superseded_by),
        (ClosureStatus::Withdrawn, None)
    );
}

#[test]
fn answers_built_in_the_ui_are_checked_without_a_file() {
    let (d, _) = decision("DEC-000012");
    let a = |q: &str, ids: &[&str]| QuestionAnswer {
        question_id: q.into(),
        option_ids: Some(ids.iter().map(|s| s.to_string()).collect()),
        ..Default::default()
    };
    let naming = QuestionAnswer {
        question_id: "naming".into(),
        text: Some("r".into()),
        ..Default::default()
    };
    let ok = [
        a("format", &["json"]),
        a("targets", &["disk"]),
        naming.clone(),
    ];
    assert_eq!(check_answers(&d, &ok), []);
    // Every problem at once, no positions.
    let bad = [
        a("format", &["json", "csv"]),
        a("targets", &["fax"]),
        a("compress", &["maybe"]),
    ];
    let p = check_answers(&d, &bad);
    assert_eq!(
        codes(&p),
        [
            "answer_shape",
            "not_answered",
            "unknown_option",
            "unknown_option",
            "not_answered"
        ],
        "{p:#?}"
    );
    assert!(p.iter().all(|p| p.line.is_none()));
    // An optional question with only a comment is fine; a comment never answers a required one.
    let comment = |q: &str| QuestionAnswer {
        question_id: q.into(),
        comment: Some("later".into()),
        ..Default::default()
    };
    let with_comment = [ok[0].clone(), ok[1].clone(), naming, comment("compress")];
    assert_eq!(check_answers(&d, &with_comment), []);
    let p = check_answers(&d, &[comment("format"), ok[1].clone(), ok[2].clone()]);
    assert_eq!(codes(&p), ["not_answered"]);
}
