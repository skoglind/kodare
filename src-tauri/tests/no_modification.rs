//! AC-M6-08 — the no-modification audit (REQ-DEC-07, H9): every operation that writes into `decisions/` — an answer,
//! a correction, an auto-mode commit, the refused attempts, Initialize structure, and the built `kodare-decision`'s
//! `new` / `answer` / `withdraw` / `supersede` (T-M6-05) — run against one folder holding decisions, answer versions,
//! a closure and proposals; after each, every file that existed before is still there with the same SHA-256, and
//! nothing but the expected new files appeared.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use kodare_core::decisions::auto::{self, AutoLevel, AutoSetting};
use kodare_core::decisions::model::QuestionAnswer;
use kodare_core::decisions::validate::sha256_hex;
use kodare_core::platform::os::Canonical;
use kodare_lib::activity::{Activity, Key};
use kodare_lib::aiws::lock::Locks;
use kodare_lib::decisions::answer::{
    answer_at, commit_proposal_at, AnswerForm, AnswerOutcome, Expected, Place,
};

/// A proposal shown for the longest countdown (the backend's countdown bound, F-M6-01).
const SHOWN: Option<Duration> = Some(Duration::from_secs(120));

const FIXTURES: &str = "crates/kodare-core/tests/fixtures/decisions";

fn fixture(rel: &str) -> String {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(FIXTURES)
        .join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

/// Every file below the AI workspace `dir` (relative name → SHA-256), except its own `.kodare/` (the write gate's lock
/// and owner record, AC-M5-15 — not decision files).
fn hashes(dir: &Path) -> BTreeMap<PathBuf, String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<PathBuf, String>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p == base.join(".kodare") {
                continue;
            }
            if p.is_dir() {
                walk(base, &p, out);
            } else {
                let rel = p.strip_prefix(base).unwrap().to_path_buf();
                out.insert(rel, sha256_hex(&std::fs::read(&p).unwrap()));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

/// No file of `before` changed or disappeared; answers which appeared.
fn audit(dir: &Path, before: &BTreeMap<PathBuf, String>, step: &str) -> Vec<PathBuf> {
    let after = hashes(dir);
    for (name, sha) in before {
        assert_eq!(
            after.get(name),
            Some(sha),
            "{step}: {} changed or disappeared",
            name.display()
        );
    }
    after
        .keys()
        .filter(|n| !before.contains_key(*n))
        .cloned()
        .collect()
}

fn qa(question: &str, options: &[&str], text: Option<&str>) -> QuestionAnswer {
    QuestionAnswer {
        question_id: question.into(),
        option_ids: (!options.is_empty()).then(|| options.iter().map(|s| s.to_string()).collect()),
        text: text.map(Into::into),
        ..QuestionAnswer::default()
    }
}

#[test]
fn no_decision_write_changes_or_removes_an_existing_file() {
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
    let aiws = root.join("workspace");
    let decisions = aiws.join("decisions");
    std::fs::create_dir_all(&decisions).unwrap();
    // The valid corpus: DEC-000012 with versions 1 and 2, DEC-000013 answered + closed + proposal, DEC-000014 closed,
    // DEC-000015 answered.
    for e in std::fs::read_dir(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(FIXTURES)
            .join("valid"),
    )
    .unwrap()
    {
        let e = e.unwrap();
        std::fs::copy(e.path(), decisions.join(e.file_name())).unwrap();
    }
    // A pending decision (DEC-000020) and a pending one with Claude's proposal (DEC-000021).
    let d20 = fixture("valid/DEC-000014.decision.yaml").replace("DEC-000014", "DEC-000020");
    std::fs::write(decisions.join("DEC-000020.decision.yaml"), &d20).unwrap();
    let d13 = fixture("dirs/proposal-open/DEC-000013.decision.yaml");
    let d21 = d13.replace("DEC-000013", "DEC-000021");
    let p21 = fixture("dirs/proposal-open/DEC-000013.proposed.yaml")
        .replace("DEC-000013", "DEC-000021")
        .replace(&sha256_hex(d13.as_bytes()), &sha256_hex(d21.as_bytes()));
    std::fs::write(decisions.join("DEC-000021.decision.yaml"), &d21).unwrap();
    std::fs::write(decisions.join("DEC-000021.proposed.yaml"), &p21).unwrap();
    // An unrelated file and the README stay too.
    std::fs::write(decisions.join("notes.txt"), "kept\n").unwrap();

    // Kodare's config folder as `$XDG_CONFIG_HOME/kodare`, so the CLI reads the same auto level.
    let (config, home) = (base.join("xdg/kodare"), base.join("home"));
    std::fs::create_dir_all(&config).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let locks = Locks::default();
    let activity = Activity::with_key(Key::random());
    let at = Place {
        locks: &locks,
        root: &root,
        project_id: &id,
        config_dir: Some(&config),
        home: Some(&home),
    };
    let sha = |name: &str| sha256_hex(&std::fs::read(decisions.join(name)).unwrap());
    let mut before = hashes(&aiws);
    let mut step = |name: &str, outcome: AnswerOutcome, created: usize| {
        let new = audit(&aiws, &before, name);
        assert_eq!(new.len(), created, "{name}: {outcome:?} created {new:?}");
        assert_eq!(
            matches!(outcome, AnswerOutcome::Answered { .. }),
            created == 1,
            "{name}: {outcome:?}"
        );
        before = hashes(&aiws);
    };
    let now = SystemTime::now;

    // An answer.
    let keep = |o: &str| AnswerForm {
        answers: vec![qa("keep", &[o], None)],
        ..AnswerForm::default()
    };
    let e20 = Expected {
        decision_sha256: sha("DEC-000020.decision.yaml"),
        ..Expected::default()
    };
    let (o, _) = answer_at(&at, &activity, "DEC-000020", &keep("yes"), &e20, now());
    step("answer", o, 1);
    // The same again (a second submit): refused.
    let (o, _) = answer_at(&at, &activity, "DEC-000020", &keep("no"), &e20, now());
    step("second submit", o, 0);
    // A correction of it.
    let c20 = Expected {
        active_version: Some(1),
        active_sha256: Some(sha("DEC-000020.answer.yaml")),
        ..e20.clone()
    };
    let (o, _) = answer_at(&at, &activity, "DEC-000020", &keep("no"), &c20, now());
    step("correction", o, 1);
    // A correction of DEC-000012's version 2 (version 3), and a stale one.
    let form12 = AnswerForm {
        answers: vec![
            qa("format", &["json"], None),
            qa("targets", &["disk"], None),
            qa("naming", &[], Some("r-{date}")),
        ],
        note: Some("JSON for the import tool.".into()),
        proposal_sha256: None,
    };
    let c12 = Expected {
        decision_sha256: sha("DEC-000012.decision.yaml"),
        active_version: Some(2),
        active_sha256: Some(sha("DEC-000012.answer.2.yaml")),
    };
    let (o, _) = answer_at(&at, &activity, "DEC-000012", &form12, &c12, now());
    step("correction v3", o, 1);
    let (o, _) = answer_at(&at, &activity, "DEC-000012", &form12, &c12, now());
    step("stale correction", o, 0);
    // A closed decision, an invalid form, a changed decision hash.
    let e14 = Expected {
        decision_sha256: sha("DEC-000014.decision.yaml"),
        ..Expected::default()
    };
    let (o, _) = answer_at(&at, &activity, "DEC-000014", &keep("yes"), &e14, now());
    step("closed", o, 0);
    let e21 = Expected {
        decision_sha256: sha("DEC-000021.decision.yaml"),
        ..Expected::default()
    };
    let (o, _) = answer_at(&at, &activity, "DEC-000021", &keep("yes"), &e21, now());
    step("invalid form", o, 0);
    let (o, _) = answer_at(&at, &activity, "DEC-000021", &keep("yes"), &e14, now());
    step("changed", o, 0);
    // Auto mode: off, then allowed.
    let p = sha("DEC-000021.proposed.yaml");
    let (o, _) = commit_proposal_at(&at, &activity, "DEC-000021", &p, SHOWN, now());
    step("commit at off", o, 0);
    auto::set(
        &config,
        &id,
        &root,
        AutoSetting {
            level: AutoLevel::Normal,
            countdown_seconds: 10,
        },
    )
    .unwrap();
    let (o, _) = commit_proposal_at(&at, &activity, "DEC-000021", &p, SHOWN, now());
    step("commit", o, 1);
    let (o, _) = commit_proposal_at(&at, &activity, "DEC-000021", &p, SHOWN, now());
    step("commit again", o, 0);
    let (o, _) = commit_proposal_at(
        &at,
        &activity,
        "DEC-000013",
        &sha("DEC-000013.proposed.yaml"),
        SHOWN,
        now(),
    );
    step("commit of a closed decision's proposal", o, 0);

    // Initialize structure: creates what is missing (README, schemas, other folders), never touches what is there.
    // It takes the lock with this process's lock set, so the test's own set lets go first.
    locks.release(&root);
    let status = kodare_lib::aiws::resolve_at(&root, &id, Some(&config), Some(&home));
    kodare_lib::aiws::init_structure_at(&root, &id, &status.path, Some(&config), Some(&home))
        .unwrap();
    let new = audit(&aiws, &before, "Initialize structure");
    assert!(
        new.iter().any(|n| n == Path::new("decisions/README.md")),
        "{new:?}"
    );
    assert!(
        new.iter().all(|n| !n.to_string_lossy().ends_with(".yaml")),
        "{new:?}"
    );
    // Run twice: nothing new, nothing changed.
    let before = hashes(&aiws);
    kodare_lib::aiws::init_structure_at(&root, &id, &status.path, Some(&config), Some(&home))
        .unwrap();
    assert!(audit(&aiws, &before, "Initialize again").is_empty());
    Locks::global().release(&root);

    // The CLI (T-M6-05), run as Claude Code runs it, in the project root: `new`, `answer` (a proposal), `withdraw`,
    // `supersede` and their refusals; then Kodare commits the CLI's proposal.
    let mut before = before;
    let cli = |before: &BTreeMap<PathBuf, String>,
               args: &[&str],
               input: Option<&str>,
               created: usize,
               step: &str| {
        let out = run_cli(&base, &root, args, input);
        let new = audit(&aiws, before, step);
        assert_eq!(
            new.len(),
            created,
            "{step}: created {new:?}\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        // A create succeeds; a refusal exits 1 (`validate` / `list` only read: not checked here).
        if !matches!(args[0], "validate" | "list") {
            assert_eq!(out.status.success(), created == 1, "{step}: {out:?}");
        }
        assert!(
            new.iter()
                .all(|n| !n.to_string_lossy().contains(".answer.")),
            "{step}: the CLI wrote an answer file: {new:?}"
        );
        new
    };
    let first = cli(&before, &["new", "-"], Some(DRAFT), 1, "new");
    assert_eq!(first, [PathBuf::from("decisions/DEC-000022.decision.yaml")]);
    before = hashes(&aiws);
    cli(
        &before,
        &["answer", "DEC-000022", "-"],
        Some(PROPOSAL),
        1,
        "answer",
    );
    before = hashes(&aiws);
    cli(
        &before,
        &["answer", "DEC-000022", "-"],
        Some(PROPOSAL),
        0,
        "a second proposal",
    );
    cli(
        &before,
        &["withdraw", "DEC-000020", "--reason", "x"],
        None,
        0,
        "withdraw an answered decision",
    );
    cli(&before, &["new", "-"], Some(DRAFT), 1, "new again");
    before = hashes(&aiws);
    cli(
        &before,
        &["withdraw", "DEC-000023", "--reason", "Not needed."],
        None,
        1,
        "withdraw",
    );
    before = hashes(&aiws);
    cli(
        &before,
        &["withdraw", "DEC-000023"],
        None,
        0,
        "withdraw again",
    );
    cli(&before, &["new", "-"], Some(DRAFT), 1, "new a third");
    before = hashes(&aiws);
    cli(
        &before,
        &["supersede", "DEC-000024", "--by", "DEC-000022"],
        None,
        1,
        "supersede",
    );
    before = hashes(&aiws);
    cli(&before, &["validate"], None, 0, "validate");
    cli(&before, &["list", "--json"], None, 0, "list");
    // Kodare commits the CLI's proposal: one new answer file, nothing else touched.
    let (o, _) = commit_proposal_at(
        &at,
        &activity,
        "DEC-000022",
        &sha("DEC-000022.proposed.yaml"),
        SHOWN,
        now(),
    );
    assert!(matches!(o, AnswerOutcome::Answered { .. }), "{o:?}");
    assert_eq!(
        audit(&aiws, &before, "commit of the CLI's proposal"),
        [PathBuf::from("decisions/DEC-000022.answer.yaml")]
    );
}

const DRAFT: &str = "\
schema_version: 1
title: Pick a colour
category: product
priority: normal
blocking: []
context:
  description: Which colour should the theme use?
  why_human_input: A matter of taste.
  impact: The theme.
questions:
  - id: colour
    header: Colour
    prompt: Which colour?
    type: single
    options:
      - id: red
        label: Red
      - id: blue
        label: Blue
";

const PROPOSAL: &str = "\
answers:
  - question_id: colour
    option_ids: [blue]
rationale: Calm.
";

/// The workspace's `kodare-decision`, built now in this test's profile (cargo's build lock is free while tests run;
/// up to date it takes a moment): its path from cargo's own report of the built executable.
fn cli_binary() -> PathBuf {
    let mut build =
        std::process::Command::new(std::env::var("CARGO").unwrap_or_else(|_| "cargo".into()));
    build
        .args([
            "build",
            "-q",
            "-j",
            "4",
            "-p",
            "kodare-decision",
            "--message-format=json",
            "--manifest-path",
        ])
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))
        .stderr(std::process::Stdio::inherit());
    if !cfg!(debug_assertions) {
        build.arg("--release");
    }
    let out = build.output().unwrap();
    assert!(out.status.success(), "building kodare-decision failed");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter(|m| m["reason"] == "compiler-artifact" && m["target"]["name"] == "kodare-decision")
        .find_map(|m| m["executable"].as_str().map(PathBuf::from))
        .expect("cargo reported no kodare-decision executable")
}

fn run_cli(base: &Path, cwd: &Path, args: &[&str], input: Option<&str>) -> std::process::Output {
    use std::io::Write;
    use std::process::Stdio;
    static BIN: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    let bin = BIN.get_or_init(cli_binary);
    let mut child = std::process::Command::new(bin)
        .args(args)
        .current_dir(cwd)
        .env("HOME", base.join("home"))
        .env("XDG_CONFIG_HOME", base.join("xdg"))
        .env_remove("KODARE_AIWS")
        .env_remove("KODARE_PROJECT")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let _ = child
        .stdin
        .take()
        .unwrap()
        .write_all(input.unwrap_or("").as_bytes());
    child.wait_with_output().unwrap()
}
