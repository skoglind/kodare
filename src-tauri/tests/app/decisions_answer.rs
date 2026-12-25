//! Answers and corrections from Kodare's window, on temporary projects whose AI workspace is the
//! default `workspace/`.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, SystemTime};

use kodare_core::decisions::model::QuestionAnswer;
use kodare_core::decisions::status::{self, VersionStatus};
use kodare_core::hex::sha256_hex;
use kodare_core::platform::os::Canonical;
use kodare_lib::activity::{Activity, Key};
use kodare_lib::aiws::lock::Locks;
use kodare_lib::aiws::At;
use kodare_lib::decisions::answer::{answer_at, AnswerForm, AnswerOutcome, Expected};

const VALID: &str = "crates/kodare-core/tests/fixtures/decisions/valid";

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

    /// The protocol example's DEC-000012 (blocking) and DEC-000014 (normal), unanswered.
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

    fn place(&self) -> At<'_> {
        At {
            locks: &self.locks,
            root: self.root.clone(),
            project_id: self.id,
            config_dir: Some(self.config.clone()),
            home: Some(self.home.clone()),
        }
    }

    fn answer_unchecked(&self, id: &str, form: &AnswerForm, expected: &Expected) -> AnswerOutcome {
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

    /// Answers, and checks what holds for every answer: no file that existed changed or went, and only an answer that is
    /// taken makes a file and a record.
    fn answer(&self, id: &str, form: &AnswerForm, expected: &Expected) -> AnswerOutcome {
        let (before, records) = (self.files(), self.records());
        let outcome = self.answer_unchecked(id, form, expected);
        let after = self.files();
        for (name, bytes) in &before {
            assert!(
                after.contains(&(name.clone(), bytes.clone())),
                "{name} changed or disappeared"
            );
        }
        let new: Vec<&str> = after
            .iter()
            .map(|(n, _)| n.as_str())
            .filter(|n| !before.iter().any(|(b, _)| b == n))
            .collect();
        let made = match &outcome {
            AnswerOutcome::Answered { answer_file, .. } => vec![answer_file.as_str()],
            _ => vec![],
        };
        assert_eq!(new, made, "{outcome:?}");
        assert_eq!(self.records(), records + made.len(), "{outcome:?}");
        outcome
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
            .into_iter()
            .flatten()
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

/// The file and its version.
fn answered(o: AnswerOutcome) -> (String, u32) {
    match o {
        AnswerOutcome::Answered {
            answer_file,
            answer_version,
            ..
        } => (answer_file, answer_version),
        other => panic!("not answered: {other:?}"),
    }
}

#[test]
fn an_answer_and_its_correction_are_chained_and_a_late_form_is_refused() {
    let p = Project::two_pending();
    answered(p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")));
    let v1 = p.sha("DEC-000012.answer.yaml");
    let expected = Expected {
        decision_sha256: p.sha("DEC-000012.decision.yaml"),
        active_version: Some(1),
        active_sha256: Some(v1.clone()),
    };
    let form = form_12("csv");
    let (file, version) = answered(p.answer("DEC-000012", &form, &expected));
    assert_eq!((file.as_str(), version), ("DEC-000012.answer.2.yaml", 2));
    // The derivation agrees, and both answers are known as given in Kodare.
    let inbox = p.inbox();
    let d = inbox.decision("DEC-000012").unwrap();
    assert_eq!(d.active_version, Some(2));
    let states: Vec<VersionStatus> = d.answers.iter().map(|a| a.state).collect();
    assert_eq!(states, [VersionStatus::Replaced, VersionStatus::Active]);
    let records = p.activity.answer_records(&p.root);
    assert!(records.contains_key(&v1) && records.contains_key(&p.sha(&file)));
    // The same correction sent again (the form still open on version 1): refused.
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
    assert!(matches!(
        p.answer("DEC-000012", &form_12("json"), &first(&p, "DEC-000012")),
        AnswerOutcome::AnsweredMeanwhile {
            active_version: None,
            ..
        }
    ));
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
                let o = p.answer_unchecked("DEC-000012", &form, &expected);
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
}

#[test]
fn a_decision_edited_after_it_was_shown_is_changed() {
    let p = Project::two_pending();
    let expected = first(&p, "DEC-000014");
    // Claude edits the decision file (against the protocol) while the form is open.
    let mut bytes = fixture_file(VALID, "DEC-000014.decision.yaml");
    bytes.extend_from_slice(b"x_note: edited\n");
    std::fs::write(p.decisions.join("DEC-000014.decision.yaml"), &bytes).unwrap();
    let form = AnswerForm {
        answers: vec![qa("keep", &["no"], None)],
        ..AnswerForm::default()
    };
    assert!(matches!(
        p.answer("DEC-000014", &form, &expected),
        AnswerOutcome::Changed { .. }
    ));
    // Against the current hash (the user saw the edited decision, "changed after first seen"): answered.
    let (file, _) = answered(p.answer("DEC-000014", &form, &first(&p, "DEC-000014")));
    assert_eq!(file, "DEC-000014.answer.yaml");
}

#[test]
fn the_gate_refuses_another_projects_ai_workspace() {
    let p = Project::two_pending();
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
}
