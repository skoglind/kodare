//! T-M6-04 — answers and corrections from Kodare's UI and the auto-mode commit of a proposal (REQ-DEC-06/-07 (H9)/
//! -16, AC-M6-07, AC-M7-06 backend part, D-163, D-165), on temporary projects whose AI workspace is the default
//! `workspace/`: first answer, correction (version 2 and its chain), a second submit of the same form, a decision
//! edited meanwhile, the write gate refusing another project's AI workspace, an invalid form, closed decisions, the
//! Activity record with the bytes written, 16 threads submitting at once, and the proposal commit's checks.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, SystemTime};

use kodare_core::decisions::auto::IneligibleReason as R;
use kodare_core::decisions::model::QuestionAnswer;
use kodare_core::decisions::status::{self, Status, VersionStatus};
use kodare_core::decisions::validate::{sha256_hex, Code};
use kodare_core::platform::os::Canonical;
use kodare_lib::activity::{self, Activity, Key};
use kodare_lib::aiws::lock::Locks;
use kodare_lib::decisions::answer::{
    answer_at, commit_proposal_at, AnswerForm, AnswerOutcome, AutoLevel, AutoSetting, Expected,
    Place,
};

const VALID: &str = "crates/kodare-core/tests/fixtures/decisions/valid";
const DIRS: &str = "crates/kodare-core/tests/fixtures/decisions/dirs";

fn fixture_file(dir: &str, name: &str) -> Vec<u8> {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join(dir).join(name);
    std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

struct Project {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    root: PathBuf,
    decisions: PathBuf,
    config: PathBuf,
    home: PathBuf,
    id: uuid::Uuid,
    locks: Locks,
    activity: Activity,
}

impl Project {
    /// A project with `workspace/decisions/` holding `files` (name, bytes).
    fn new(files: &[(&str, Vec<u8>)]) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonical().unwrap();
        let root = base.join("proj");
        let id = uuid::Uuid::new_v4();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare/project.json"),
            format!(r#"{{"version":1,"projectId":"{id}"}}"#),
        )
        .unwrap();
        let decisions = root.join("workspace/decisions");
        std::fs::create_dir_all(&decisions).unwrap();
        for (name, bytes) in files {
            std::fs::write(decisions.join(name), bytes).unwrap();
        }
        let (config, home) = (base.join("config"), base.join("home"));
        std::fs::create_dir_all(&config).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        Project {
            _tmp: tmp,
            base,
            root,
            decisions,
            config,
            home,
            id,
            locks: Locks::default(),
            activity: Activity::with_key(Key::random()),
        }
    }

    /// The §9 example's DEC-000012 (blocking) and DEC-000014 (normal), unanswered.
    fn two_pending() -> Self {
        Self::new(&[
            (
                "DEC-000012.decision.yaml",
                fixture_file(VALID, "DEC-000012.decision.yaml"),
            ),
            (
                "DEC-000014.decision.yaml",
                fixture_file(VALID, "DEC-000014.decision.yaml"),
            ),
        ])
    }

    fn place(&self) -> Place<'_> {
        Place {
            locks: &self.locks,
            root: &self.root,
            project_id: &self.id,
            config_dir: Some(&self.config),
            home: Some(&self.home),
        }
    }

    fn answer(&self, id: &str, form: &AnswerForm, expected: &Expected) -> AnswerOutcome {
        answer_at(
            &self.place(),
            &self.activity,
            id,
            form,
            expected,
            SystemTime::now(),
        )
        .0
    }

    /// Commits as the frontend does once the countdown ran out (shown for the longest countdown, 120 s).
    fn commit(&self, id: &str, proposal_sha256: &str) -> AnswerOutcome {
        self.commit_shown(id, proposal_sha256, Some(Duration::from_secs(120)))
    }

    /// Commits with the proposal shown for `shown_for` (None: never derived by this process).
    fn commit_shown(
        &self,
        id: &str,
        proposal_sha256: &str,
        shown_for: Option<Duration>,
    ) -> AnswerOutcome {
        commit_proposal_at(
            &self.place(),
            &self.activity,
            id,
            proposal_sha256,
            shown_for,
            SystemTime::now(),
        )
        .0
    }

    fn auto(&self, level: AutoLevel, countdown_seconds: u32) {
        kodare_core::decisions::auto::set(
            &self.config,
            &self.id,
            &self.root,
            AutoSetting {
                level,
                countdown_seconds,
            },
        )
        .unwrap();
    }

    fn sha(&self, name: &str) -> String {
        sha256_hex(&std::fs::read(self.decisions.join(name)).unwrap())
    }

    fn inbox(&self) -> status::Inbox {
        status::derive(
            &self.root.join("workspace"),
            Path::new("decisions"),
            SystemTime::now() + Duration::from_secs(10),
            None,
        )
        .unwrap()
    }

    /// Every file of `decisions/` with its bytes.
    fn files(&self) -> Vec<(String, Vec<u8>)> {
        let mut out: Vec<(String, Vec<u8>)> = std::fs::read_dir(&self.decisions)
            .unwrap()
            .map(|e| {
                let e = e.unwrap();
                (
                    e.file_name().into_string().unwrap(),
                    std::fs::read(e.path()).unwrap(),
                )
            })
            .collect();
        out.sort();
        out
    }

    fn records(&self) -> usize {
        self.activity.answer_records(&self.root).len()
    }
}

fn qa(question: &str, options: &[&str], text: Option<&str>) -> QuestionAnswer {
    QuestionAnswer {
        question_id: question.into(),
        option_ids: (!options.is_empty()).then(|| options.iter().map(|s| s.to_string()).collect()),
        text: text.map(Into::into),
        ..QuestionAnswer::default()
    }
}

/// A complete answer to DEC-000012.
fn form_12(format: &str) -> AnswerForm {
    AnswerForm {
        answers: vec![
            qa("format", &[format], None),
            qa("targets", &["disk"], None),
            qa("naming", &[], Some("report-{date}")),
        ],
        ..AnswerForm::default()
    }
}

fn first(p: &Project, id: &str) -> Expected {
    Expected {
        decision_sha256: p.sha(&format!("{id}.decision.yaml")),
        active_version: None,
        active_sha256: None,
    }
}

fn answered(o: AnswerOutcome) -> (String, u32, String) {
    match o {
        AnswerOutcome::Answered {
            answer_file,
            answer_version,
            answer_sha256,
            ..
        } => (answer_file, answer_version, answer_sha256),
        other => panic!("not answered: {other:?}"),
    }
}

#[test]
fn a_first_answer_is_version_1_recorded_with_the_bytes_written() {
    let p = Project::two_pending();
    let before = p.files();
    let (file, version, sha) =
        answered(p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")));
    assert_eq!((file.as_str(), version), ("DEC-000012.answer.yaml", 1));
    let bytes = std::fs::read(p.decisions.join(&file)).unwrap();
    assert_eq!(sha, sha256_hex(&bytes));
    let text = String::from_utf8(bytes).unwrap();
    assert!(text.contains("answered_by: user\n"), "{text}");
    assert!(text.contains("answer_version: 1\n"), "{text}");
    assert!(!text.contains("replaces_sha256"), "{text}");
    assert!(text.contains(&format!(
        "decision_sha256: {}\n",
        p.sha("DEC-000012.decision.yaml")
    )));
    // `answered_at` is UTC with whole seconds.
    let at = text
        .lines()
        .find(|l| l.starts_with("answered_at: "))
        .unwrap();
    assert!(
        at.ends_with('Z') && at.len() == "answered_at: 2026-11-28T14:05:00Z".len(),
        "{at}"
    );
    // Exactly one new file; the existing ones are byte for byte as before.
    let after = p.files();
    assert_eq!(after.len(), before.len() + 1);
    for f in &before {
        assert!(after.contains(f), "{} changed", f.0);
    }
    // The derivation agrees: answered, version 1 active.
    let inbox = p.inbox();
    let d = inbox.decision("DEC-000012").unwrap();
    assert_eq!(d.status, Status::Answered);
    assert_eq!(d.active_version, Some(1));
    // The Activity record (D-159): this answer's hash, believed as Kodare's.
    let records = p.activity.answer_records(&p.root);
    let r = &records[&sha];
    assert_eq!(r.data.answer_file, "DEC-000012.answer.yaml");
    assert_eq!(r.data.decision_sha256, p.sha("DEC-000012.decision.yaml"));
    assert!(!r.data.corrected);
    assert_eq!(r.data.auto_countdown_seconds, None);
    assert_eq!(
        activity::provenance(&records, &sha),
        activity::Provenance::Kodare
    );
}

#[test]
fn a_correction_is_the_next_version_chained_to_the_active_one() {
    let p = Project::two_pending();
    let (_, _, v1) = answered(p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")));
    let v1_bytes = std::fs::read(p.decisions.join("DEC-000012.answer.yaml")).unwrap();
    let expected = Expected {
        decision_sha256: p.sha("DEC-000012.decision.yaml"),
        active_version: Some(1),
        active_sha256: Some(v1.clone()),
    };
    let mut form = form_12("csv");
    form.note = Some("CSV after all: the **import tool** reads it.".into());
    let (file, version, v2) = answered(p.answer("DEC-000012", &form, &expected));
    assert_eq!((file.as_str(), version), ("DEC-000012.answer.2.yaml", 2));
    let text = std::fs::read_to_string(p.decisions.join(&file)).unwrap();
    assert!(text.contains(&format!("replaces_sha256: {v1}\n")), "{text}");
    assert!(text.contains("answer_version: 2\n"), "{text}");
    assert!(text.contains("note: "), "{text}");
    // Version 1 is untouched and replaced; version 2 active (AC-M6-13).
    assert_eq!(
        std::fs::read(p.decisions.join("DEC-000012.answer.yaml")).unwrap(),
        v1_bytes
    );
    let inbox = p.inbox();
    let d = inbox.decision("DEC-000012").unwrap();
    assert_eq!(d.active_version, Some(2));
    let states: Vec<VersionStatus> = d.answers.iter().map(|a| a.state).collect();
    assert_eq!(states, [VersionStatus::Replaced, VersionStatus::Active]);
    let records = p.activity.answer_records(&p.root);
    assert!(records[&v2].data.corrected);
    assert_eq!(records[&v2].data.answer_version, 2);
    // The same correction sent again (the form still open on version 1): refused, nothing written.
    let files = p.files();
    match p.answer("DEC-000012", &form, &expected) {
        AnswerOutcome::CorrectedMeanwhile { active_version, .. } => {
            assert_eq!(active_version, Some(2))
        }
        other => panic!("{other:?}"),
    }
    // A correction from a form opened on an unknown hash of version 2 is refused too.
    let wrong = Expected {
        active_version: Some(2),
        active_sha256: Some(v1),
        ..expected.clone()
    };
    assert!(matches!(
        p.answer("DEC-000012", &form, &wrong),
        AnswerOutcome::CorrectedMeanwhile { .. }
    ));
    assert_eq!(p.files(), files);
}

#[test]
fn a_second_submit_of_a_first_answer_is_answered_meanwhile_and_writes_nothing() {
    let p = Project::two_pending();
    let expected = first(&p, "DEC-000012");
    answered(p.answer("DEC-000012", &form_12("json"), &expected));
    let files = p.files();
    let records = p.records();
    match p.answer("DEC-000012", &form_12("csv"), &expected) {
        AnswerOutcome::AnsweredMeanwhile { active_version, .. } => {
            assert_eq!(active_version, Some(1))
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(p.files(), files);
    assert_eq!(p.records(), records);
}

#[test]
fn a_name_taken_by_a_file_being_written_is_answered_meanwhile() {
    // An answer file appearing between the derivation and the create (here: one still being written, which the
    // derivation leaves out as incomplete) makes the exclusive create fail: EEXIST, nothing replaced.
    let p = Project::two_pending();
    std::fs::write(
        p.decisions.join("DEC-000012.answer.yaml"),
        b"schema_version: 1\n",
    )
    .unwrap();
    let files = p.files();
    assert!(matches!(
        p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")),
        AnswerOutcome::AnsweredMeanwhile {
            active_version: None,
            ..
        }
    ));
    assert_eq!(p.files(), files);
    assert_eq!(p.records(), 0);
}

#[test]
fn sixteen_submits_at_once_make_one_answer() {
    let p = Arc::new(Project::two_pending());
    let expected = first(&p, "DEC-000012");
    let barrier = Arc::new(Barrier::new(16));
    let outcomes = Arc::new(Mutex::new(Vec::new()));
    let threads: Vec<_> = (0..16)
        .map(|i| {
            let (p, barrier, outcomes, expected) = (
                Arc::clone(&p),
                Arc::clone(&barrier),
                Arc::clone(&outcomes),
                expected.clone(),
            );
            std::thread::spawn(move || {
                let form = form_12(if i % 2 == 0 { "json" } else { "csv" });
                barrier.wait();
                let o = p.answer("DEC-000012", &form, &expected);
                outcomes.lock().unwrap().push(o);
            })
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    let outcomes = outcomes.lock().unwrap();
    let ok = outcomes
        .iter()
        .filter(|o| matches!(o, AnswerOutcome::Answered { .. }))
        .count();
    let meanwhile = outcomes
        .iter()
        .filter(|o| matches!(o, AnswerOutcome::AnsweredMeanwhile { .. }))
        .count();
    assert_eq!((ok, meanwhile), (1, 15), "{outcomes:?}");
    assert_eq!(p.records(), 1);
    let names: Vec<String> = p.files().into_iter().map(|(n, _)| n).collect();
    assert_eq!(
        names,
        [
            "DEC-000012.answer.yaml",
            "DEC-000012.decision.yaml",
            "DEC-000014.decision.yaml"
        ]
    );
}

#[test]
fn a_decision_edited_after_it_was_shown_is_changed() {
    let p = Project::two_pending();
    let expected = first(&p, "DEC-000014");
    // Claude edits the decision file (against the protocol) while the form is open.
    let mut bytes = fixture_file(VALID, "DEC-000014.decision.yaml");
    bytes.extend_from_slice(b"x_note: edited\n");
    std::fs::write(p.decisions.join("DEC-000014.decision.yaml"), &bytes).unwrap();
    let files = p.files();
    let form = AnswerForm {
        answers: vec![qa("keep", &["no"], None)],
        ..AnswerForm::default()
    };
    assert!(matches!(
        p.answer("DEC-000014", &form, &expected),
        AnswerOutcome::Changed { .. }
    ));
    assert_eq!(p.files(), files);
    // Against the current hash (the user saw the edited decision, "changed after first seen"): answered.
    let (file, ..) = answered(p.answer("DEC-000014", &form, &first(&p, "DEC-000014")));
    assert_eq!(file, "DEC-000014.answer.yaml");
}

#[test]
fn an_invalid_form_lists_every_problem_and_writes_nothing() {
    let p = Project::two_pending();
    let files = p.files();
    let form = AnswerForm {
        answers: vec![
            qa("format", &["xml"], None),
            qa("targets", &["disk", "clipboard", "email"], None),
            qa("nonsense", &["a"], None),
        ],
        ..AnswerForm::default()
    };
    match p.answer("DEC-000012", &form, &first(&p, "DEC-000012")) {
        AnswerOutcome::Invalid { problems } => {
            let codes: Vec<Code> = problems.iter().map(|p| p.code).collect();
            assert!(problems.len() >= 4, "{problems:?}");
            assert!(codes.contains(&Code::UnknownQuestion), "{codes:?}");
            assert!(codes.contains(&Code::UnknownOption), "{codes:?}");
            // The required `naming` question is not answered.
            assert!(
                problems.iter().any(|p| p.message.contains("naming")),
                "{problems:?}"
            );
        }
        other => panic!("{other:?}"),
    }
    // A control character in a text, and a proposal hash that names nothing.
    let mut bad = form_12("json");
    bad.answers[2].text = Some("a\u{1}b".into());
    assert!(matches!(
        p.answer("DEC-000012", &bad, &first(&p, "DEC-000012")),
        AnswerOutcome::Invalid { .. }
    ));
    let mut bad = form_12("json");
    bad.proposal_sha256 = Some("0".repeat(64));
    match p.answer("DEC-000012", &bad, &first(&p, "DEC-000012")) {
        AnswerOutcome::Invalid { problems } => {
            assert_eq!(problems[0].code, Code::ProposalMismatch)
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(p.files(), files);
    assert_eq!(p.records(), 0);
}

#[test]
fn closed_missing_and_invalid_decisions_are_not_answerable() {
    let dir = |d: &str, n: &str| (n.to_owned(), fixture_file(&format!("{DIRS}/{d}"), n));
    let withdrawn: Vec<(String, Vec<u8>)> = [
        "DEC-000013.answer.yaml",
        "DEC-000013.closed.yaml",
        "DEC-000013.decision.yaml",
    ]
    .iter()
    .map(|n| dir("withdrawn-answered", n))
    .collect();
    let files: Vec<(&str, Vec<u8>)> = withdrawn
        .iter()
        .map(|(n, b)| (n.as_str(), b.clone()))
        .collect();
    let p = Project::new(&files);
    let sha = p.sha("DEC-000013.answer.yaml");
    let expected = Expected {
        decision_sha256: p.sha("DEC-000013.decision.yaml"),
        active_version: Some(1),
        active_sha256: Some(sha),
    };
    let form = AnswerForm {
        answers: vec![qa("wording", &["plain"], None)],
        ..AnswerForm::default()
    };
    let before = p.files();
    match p.answer("DEC-000013", &form, &expected) {
        AnswerOutcome::NotAnswerable { status, message } => {
            assert_eq!(status, Some(Status::Withdrawn), "{message}")
        }
        other => panic!("{other:?}"),
    }
    for id in ["DEC-000099", "DEC-12", "../x"] {
        assert!(
            matches!(
                p.answer(id, &form, &expected),
                AnswerOutcome::NotAnswerable { status: None, .. }
            ),
            "{id}"
        );
    }
    // An invalid decision file.
    std::fs::write(
        p.decisions.join("DEC-000020.decision.yaml"),
        b"schema_version: 1\nid: DEC-000020\n",
    )
    .unwrap();
    let old = SystemTime::now() - Duration::from_secs(60);
    std::fs::File::options()
        .write(true)
        .open(p.decisions.join("DEC-000020.decision.yaml"))
        .unwrap()
        .set_modified(old)
        .unwrap();
    assert!(matches!(
        p.answer("DEC-000020", &form, &first(&p, "DEC-000020")),
        AnswerOutcome::NotAnswerable {
            status: Some(Status::Invalid),
            ..
        }
    ));
    let mut after = p.files();
    after.retain(|(n, _)| n != "DEC-000020.decision.yaml");
    assert_eq!(after, before);
}

#[test]
fn a_superseded_decision_is_not_answerable() {
    let dir = format!("{DIRS}/superseded-pending");
    let names: Vec<String> = std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(&dir))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    let files: Vec<(&str, Vec<u8>)> = names
        .iter()
        .map(|n| (n.as_str(), fixture_file(&dir, n)))
        .collect();
    let p = Project::new(&files);
    let inbox = p.inbox();
    let old = inbox
        .history
        .iter()
        .find(|d| d.status == Status::Superseded)
        .expect("a superseded decision in the fixture");
    let before = p.files();
    match p.answer(
        &old.id,
        &AnswerForm::default(),
        &Expected {
            decision_sha256: old.sha256.clone().unwrap(),
            ..Expected::default()
        },
    ) {
        AnswerOutcome::NotAnswerable { status, message } => {
            assert_eq!(status, Some(Status::Superseded));
            assert!(message.contains("superseded by DEC-"), "{message}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(p.files(), before);
}

#[test]
fn the_gate_refuses_another_projects_ai_workspace_and_a_missing_folder() {
    let p = Project::two_pending();
    let files = p.files();
    // The owner record names another project.
    let other = uuid::Uuid::new_v4();
    std::fs::create_dir_all(p.root.join("workspace/.kodare")).unwrap();
    std::fs::write(
        p.root.join("workspace/.kodare/owner.json"),
        serde_json::json!({
            "version": 1,
            "projectId": other.to_string(),
            "projectRoot": p.base.join("elsewhere"),
        })
        .to_string(),
    )
    .unwrap();
    match p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")) {
        AnswerOutcome::Gate { message } => assert!(!message.is_empty()),
        other => panic!("{other:?}"),
    }
    assert_eq!(p.files(), files);
    // Another Kodare lock set (another open project) holding this AI workspace.
    std::fs::remove_file(p.root.join("workspace/.kodare/owner.json")).unwrap();
    let q = Project::two_pending();
    let theirs = Place {
        locks: &q.locks,
        ..p.place()
    };
    let (o, _) = answer_at(
        &theirs,
        &q.activity,
        "DEC-000014",
        &AnswerForm {
            answers: vec![qa("keep", &["yes"], None)],
            ..AnswerForm::default()
        },
        &first(&p, "DEC-000014"),
        SystemTime::now(),
    );
    answered(o);
    assert!(matches!(
        p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")),
        AnswerOutcome::Gate { .. }
    ));
    // No decisions folder: refused, not created.
    let r = Project::new(&[]);
    std::fs::remove_dir(&r.decisions).unwrap();
    match r.answer("DEC-000012", &form_12("json"), &Expected::default()) {
        AnswerOutcome::Gate { message } => {
            assert!(message.contains("Initialize structure"), "{message}")
        }
        other => panic!("{other:?}"),
    }
    assert!(!r.decisions.exists());
}

// --- Auto mode: committing Claude's proposal (§7.3, D-165) ---------------------------------------------------------

fn with_proposal() -> Project {
    let dir = format!("{DIRS}/proposal-open");
    Project::new(&[
        (
            "DEC-000013.decision.yaml",
            fixture_file(&dir, "DEC-000013.decision.yaml"),
        ),
        (
            "DEC-000013.proposed.yaml",
            fixture_file(&dir, "DEC-000013.proposed.yaml"),
        ),
    ])
}

#[test]
fn a_proposal_is_committed_only_at_a_level_that_allows_it() {
    let p = with_proposal();
    let proposal = p.sha("DEC-000013.proposed.yaml");
    let files = p.files();
    // Off (the default): refused.
    assert!(matches!(
        p.commit("DEC-000013", &proposal),
        AnswerOutcome::NotEligible { reason: R::Off, .. }
    ));
    // Normal: DEC-000013 is a normal decision without requires_human.
    p.auto(AutoLevel::Normal, 7);
    // A proposal hash that is not the file shown.
    assert!(matches!(
        p.commit("DEC-000013", &"0".repeat(64)),
        AnswerOutcome::Changed { .. }
    ));
    assert_eq!(p.files(), files);
    let (file, version, sha) = answered(p.commit("DEC-000013", &proposal));
    assert_eq!((file.as_str(), version), ("DEC-000013.answer.yaml", 1));
    let text = std::fs::read_to_string(p.decisions.join(&file)).unwrap();
    assert!(text.contains("answered_by: claude_auto\n"), "{text}");
    assert!(
        text.contains(&format!("proposal_sha256: {proposal}\n")),
        "{text}"
    );
    assert!(text.contains("countdown_seconds: 7\n"), "{text}");
    assert!(
        text.contains("other_text: Nothing to show yet.\n"),
        "{text}"
    );
    // The derivation: answered, the proposal accepted.
    let inbox = p.inbox();
    let d = inbox.decision("DEC-000013").unwrap();
    assert_eq!(d.status, Status::Answered);
    assert_eq!(
        d.proposal.as_ref().unwrap().state,
        status::ProposalStatus::Accepted
    );
    // Recorded as an automatic answer.
    let records = p.activity.answer_records(&p.root);
    assert_eq!(records[&sha].data.auto_countdown_seconds, Some(7));
    // Again: answered already.
    assert!(matches!(
        p.commit("DEC-000013", &proposal),
        AnswerOutcome::AnsweredMeanwhile {
            active_version: Some(1),
            ..
        }
    ));
    // The user may still correct it (D-165): version 2, answered by the user.
    let (file, ..) = answered(p.answer(
        "DEC-000013",
        &AnswerForm {
            answers: vec![qa("wording", &["plain"], None)],
            note: Some("Plain after all.".into()),
            proposal_sha256: None,
        },
        &Expected {
            decision_sha256: p.sha("DEC-000013.decision.yaml"),
            active_version: Some(1),
            active_sha256: Some(sha),
        },
    ));
    assert_eq!(file, "DEC-000013.answer.2.yaml");
}

#[test]
fn a_locked_decision_is_never_committed() {
    // A decision that requires a human, with a proposal written for it by hand (the CLI would refuse it).
    let decision = String::from_utf8(fixture_file(
        &format!("{DIRS}/proposal-open"),
        "DEC-000013.decision.yaml",
    ))
    .unwrap();
    let locked = decision.replace("blocking: []\n", "blocking: []\nrequires_human: true\n");
    assert_ne!(locked, decision);
    let proposed = String::from_utf8(fixture_file(
        &format!("{DIRS}/proposal-open"),
        "DEC-000013.proposed.yaml",
    ))
    .unwrap()
    .replace(
        &sha256_hex(decision.as_bytes()),
        &sha256_hex(locked.as_bytes()),
    );
    let q = Project::new(&[
        ("DEC-000013.decision.yaml", locked.into_bytes()),
        ("DEC-000013.proposed.yaml", proposed.clone().into_bytes()),
    ]);
    let q_proposal = sha256_hex(proposed.as_bytes());
    for level in [AutoLevel::Normal, AutoLevel::AllExceptLocked] {
        q.auto(level, 10);
        match q.commit("DEC-000013", &q_proposal) {
            AnswerOutcome::NotEligible { reason, message } => {
                assert_eq!(reason, R::RequiresHuman);
                assert!(message.contains("requires_human"), "{message}")
            }
            other => panic!("{level:?}: {other:?}"),
        }
    }
    assert_eq!(q.files().len(), 2);
    // The user answering instead, naming the proposal shown as a suggestion (§7.3): allowed.
    let (file, ..) = answered(q.answer(
        "DEC-000013",
        &AnswerForm {
            answers: vec![qa("wording", &["friendly"], None)],
            note: None,
            proposal_sha256: Some(q_proposal.clone()),
        },
        &first(&q, "DEC-000013"),
    ));
    let text = std::fs::read_to_string(q.decisions.join(file)).unwrap();
    assert!(text.contains("answered_by: user\n"));
    assert!(text.contains(&format!("proposal_sha256: {q_proposal}\n")));
    // The proposal is not used, and cannot be committed any more.
    q.auto(AutoLevel::AllExceptLocked, 10);
    assert!(matches!(
        q.commit("DEC-000013", &q_proposal),
        AnswerOutcome::AnsweredMeanwhile { .. }
    ));
}

#[test]
fn a_blocking_decision_needs_all_except_locked() {
    let decision = String::from_utf8(fixture_file(VALID, "DEC-000014.decision.yaml")).unwrap();
    let blocking = decision.replace(
        "priority: normal\nblocking: []\n",
        "priority: blocking\nblocking: [T-9]\n",
    );
    assert_ne!(blocking, decision);
    let proposed = format!(
        "schema_version: 1\ndecision_id: DEC-000014\ndecision_sha256: {}\nproposed_at: 2026-11-28T17:00:00Z\nanswers:\n  - question_id: keep\n    option_ids: [\"no\"]\n",
        sha256_hex(blocking.as_bytes())
    );
    let p = Project::new(&[
        ("DEC-000014.decision.yaml", blocking.into_bytes()),
        ("DEC-000014.proposed.yaml", proposed.clone().into_bytes()),
    ]);
    let sha = sha256_hex(proposed.as_bytes());
    p.auto(AutoLevel::Normal, 10);
    match p.commit("DEC-000014", &sha) {
        AnswerOutcome::NotEligible { reason, message } => {
            assert_eq!(reason, R::Blocking);
            assert!(message.contains("blocking"), "{message}")
        }
        other => panic!("{other:?}"),
    }
    p.auto(AutoLevel::AllExceptLocked, 3);
    let (file, ..) = answered(p.commit("DEC-000014", &sha));
    assert_eq!(file, "DEC-000014.answer.yaml");
}

// F-M6-01 (M6 review): the frontend's countdown is not taken on trust.
#[test]
fn a_proposal_is_not_committed_before_its_countdown_could_have_run_out() {
    let p = with_proposal();
    let proposal = p.sha("DEC-000013.proposed.yaml");
    let files = p.files();
    p.auto(AutoLevel::Normal, 30);
    // Never derived by Kodare (the frontend cannot have shown it), or shown for less than the countdown: refused.
    for shown in [
        None,
        Some(Duration::ZERO),
        Some(Duration::from_millis(29_999)),
    ] {
        match p.commit_shown("DEC-000013", &proposal, shown) {
            AnswerOutcome::NotEligible { reason, message } => {
                assert_eq!(reason, R::NotYet);
                assert!(message.contains("countdown (30 s)"), "{message}")
            }
            other => panic!("{shown:?}: {other:?}"),
        }
        assert_eq!(p.files(), files);
        assert_eq!(p.records(), 0);
    }
    // Shown for the whole countdown: committed.
    let (file, ..) =
        answered(p.commit_shown("DEC-000013", &proposal, Some(Duration::from_secs(30))));
    assert_eq!(file, "DEC-000013.answer.yaml");
}

/// The first-seen cache of `p` with `sha` as DEC-000013's first-seen hash.
fn seen_as(p: &Project, sha: &str) {
    std::fs::write(
        p.root.join(".kodare/decisions-seen.json"),
        format!(
            r#"{{"version":1,"seen":{{"DEC-000013":{{"sha256":"{sha}","firstSeen":"2026-11-28T10:00:00Z"}}}}}}"#
        ),
    )
    .unwrap();
}

// F-M6-03 (M6 review): a decision edited after Kodare first saw it (requires_human dropped, priority changed …) is
// not committed automatically; the user may still answer it.
#[test]
fn a_decision_edited_after_it_was_first_seen_is_not_committed() {
    let p = with_proposal();
    let proposal = p.sha("DEC-000013.proposed.yaml");
    let files = p.files();
    p.auto(AutoLevel::AllExceptLocked, 3);
    // The first-seen cache holds another hash: the decision was edited since Kodare first showed it.
    seen_as(&p, &"1".repeat(64));
    match p.commit("DEC-000013", &proposal) {
        AnswerOutcome::NotEligible { reason, message } => {
            assert_eq!(reason, R::EditedAfterSeen);
            assert!(
                message.contains("changed after Kodare first showed it"),
                "{message}"
            )
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(p.files(), files);
    // The hash first seen is the current one: committed.
    seen_as(&p, &p.sha("DEC-000013.decision.yaml"));
    let (file, ..) = answered(p.commit("DEC-000013", &proposal));
    assert_eq!(file, "DEC-000013.answer.yaml");
}

// F-M6-02 (M6 review): a proposal the user paused is never committed, also after a restart (the pause is kept in
// Kodare's own config, keyed by the project's UUID and root, where Claude cannot lift it).
#[test]
fn a_paused_proposal_is_never_committed() {
    let p = with_proposal();
    let proposal = p.sha("DEC-000013.proposed.yaml");
    let files = p.files();
    p.auto(AutoLevel::AllExceptLocked, 3);
    kodare_core::decisions::pause::add(
        &p.config,
        &p.id,
        &p.root,
        "DEC-000013",
        &proposal,
        SystemTime::now(),
    )
    .unwrap();
    // Nothing in the project holds it.
    assert!(!p.root.join(".kodare/decisions-paused.json").exists());
    match p.commit("DEC-000013", &proposal) {
        AnswerOutcome::NotEligible { reason, message } => {
            assert_eq!(reason, R::Paused);
            assert!(message.contains("the user paused"), "{message}")
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(p.files(), files);
    assert_eq!(p.records(), 0);
    // The user may still answer it, with the proposal as the suggestion they started from.
    let (file, ..) = answered(p.answer(
        "DEC-000013",
        &AnswerForm {
            answers: vec![qa("wording", &["plain"], None)],
            note: None,
            proposal_sha256: Some(proposal),
        },
        &Expected {
            decision_sha256: p.sha("DEC-000013.decision.yaml"),
            active_version: None,
            active_sha256: None,
        },
    ));
    assert_eq!(file, "DEC-000013.answer.yaml");
    let text = std::fs::read_to_string(p.decisions.join(&file)).unwrap();
    assert!(text.contains("answered_by: user\n"), "{text}");
}
