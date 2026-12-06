//! The commands of the built `kodare-decision` (T-M6-05, AC-M6-09): `list`, `show`, `validate`, `new`, `withdraw`,
//! `supersede` and `answer` (a proposal only, D-165) against the fixture corpus of `kodare-core` and temporary
//! projects; the gate's refusals; the auto level read from Kodare's config; and that no command ever writes an
//! answer file or anything outside `decisions/`. Each run gets its own `HOME` / `XDG_CONFIG_HOME` and no inherited
//! `KODARE_AIWS`.

use kodare_core::platform::os::Canonical;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, SystemTime};

use kodare_core::decisions::status::{derive, FileStatus, Inbox};

const BIN: &str = env!("CARGO_BIN_EXE_kodare-decision");

fn corpus() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../kodare-core/tests/fixtures/decisions")
}

const DRAFT: &str = "\
# Claude's draft: no id, no created_at
schema_version: 1
title: Pick a colour
category: product # the UI's colour
priority: normal
blocking: []
context:
  description: |
    Which colour should the theme use?

    ```css
    --accent: blue;
    ```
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
recommendation:
  - question_id: colour
    option_ids: [blue]
    rationale: Calm.
";

fn blocking_draft() -> String {
    DRAFT
        .replace("priority: normal", "priority: blocking")
        .replace("blocking: []", "blocking: [T-1]")
}

fn locked_draft() -> String {
    DRAFT.replace("blocking: []", "blocking: []\nrequires_human: true")
}

const PROPOSAL: &str = "\
answers:
  - question_id: colour
    option_ids: [blue]
rationale: Calm, and the recommendation.
";

struct Fixture {
    tmp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("home/.config")).unwrap();
        Self { tmp }
    }

    fn path(&self) -> PathBuf {
        kodare_core::platform::os::canonicalize(self.tmp.path()).unwrap()
    }

    fn config(&self) -> PathBuf {
        self.path().join("home/.config/kodare")
    }

    fn command(&self, cwd: &Path, args: &[&str]) -> Command {
        let mut cmd = Command::new(BIN);
        cmd.args(args)
            .current_dir(cwd)
            .env("HOME", self.path().join("home"))
            .env("XDG_CONFIG_HOME", self.path().join("home/.config"))
            .env_remove("KODARE_AIWS")
            .env_remove("KODARE_PROJECT")
            .env_remove("DBUS_SESSION_BUS_ADDRESS");
        cmd
    }

    fn run(&self, cwd: &Path, args: &[&str]) -> Output {
        self.command(cwd, args).output().unwrap()
    }

    fn run_stdin(&self, cwd: &Path, args: &[&str], input: &str) -> Output {
        use std::io::Write;
        let mut child = self
            .command(cwd, args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // The command stops reading at its limit: a broken pipe is expected then.
        let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
        child.wait_with_output().unwrap()
    }

    /// A project at `<tmp>/p` with the default AI workspace `workspace/` and its `decisions/` folder; its UUID.
    fn project(&self) -> (PathBuf, uuid::Uuid) {
        let root = self.path().join("p");
        let id = uuid::Uuid::new_v4();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare/project.json"),
            format!(r#"{{"version":1,"projectId":"{id}"}}"#),
        )
        .unwrap();
        std::fs::create_dir_all(root.join("workspace/decisions")).unwrap();
        (root, id)
    }

    /// Sets the auto level of the project in Kodare's config (as the UI would).
    fn auto(&self, id: &uuid::Uuid, root: &Path, level: &str) {
        std::fs::create_dir_all(self.config()).unwrap();
        std::fs::write(
            self.config().join("decisions-auto.json"),
            serde_json::json!({
                "version": 1,
                "projects": [{
                    "projectId": id.to_string(),
                    "root": root,
                    "level": level,
                    "countdownSeconds": 10,
                }],
            })
            .to_string(),
        )
        .unwrap();
    }

    fn write(&self, name: &str, text: &str) -> PathBuf {
        let p = self.path().join(name);
        std::fs::write(&p, text).unwrap();
        p
    }

    /// Every path under the temp folder with its bytes (folders as empty).
    fn snapshot(&self) -> BTreeSet<(PathBuf, Vec<u8>)> {
        fn walk(dir: &Path, out: &mut BTreeSet<(PathBuf, Vec<u8>)>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                if entry.file_type().unwrap().is_dir() {
                    out.insert((entry.path(), Vec::new()));
                    walk(&entry.path(), out);
                } else {
                    out.insert((entry.path(), std::fs::read(entry.path()).unwrap()));
                }
            }
        }
        let mut out = BTreeSet::new();
        walk(&self.path(), &mut out);
        out
    }
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn code(out: &Output) -> i32 {
    out.status.code().unwrap()
}

/// Runs and checks the exit code, showing the output when it differs.
#[track_caller]
fn expect(out: Output, want: i32) -> Output {
    assert_eq!(
        code(&out),
        want,
        "stdout:\n{}\nstderr:\n{}",
        stdout(&out),
        stderr(&out)
    );
    out
}

/// `DEC-NNNNNN <path>` of a create.
fn created(out: &Output) -> (String, PathBuf) {
    let text = stdout(out);
    let line = text.lines().next().unwrap();
    let (id, rest) = line.split_once(' ').unwrap();
    let path = rest.rsplit(' ').next().unwrap();
    (id.to_owned(), PathBuf::from(path))
}

fn names(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect()
}

fn library(dir: &Path) -> Inbox {
    derive(
        dir.parent().unwrap(),
        Path::new(dir.file_name().unwrap()),
        SystemTime::now() + Duration::from_secs(60),
        None,
    )
    .unwrap()
}

fn json(out: &Output) -> serde_json::Value {
    serde_json::from_slice(&out.stdout).unwrap_or_else(|e| panic!("{e}: {}", stdout(out)))
}

fn ids(list: &serde_json::Value) -> Vec<(String, String)> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|d| {
            (
                d["id"].as_str().unwrap().to_owned(),
                d["status"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

/// Copies a fixture file, dated a minute ago (a fresh copy would be "being written" for 2 s, AC-M6-10).
fn copy(from: impl AsRef<Path>, to: impl AsRef<Path>) -> std::io::Result<u64> {
    let n = std::fs::copy(from, &to)?;
    std::fs::File::options()
        .write(true)
        .open(to)?
        .set_modified(SystemTime::now() - Duration::from_secs(60))?;
    Ok(n)
}

// ---- list / show -----------------------------------------------------------------------------------------------

#[test]
fn list_agrees_with_the_library_on_every_fixture_folder() {
    let f = Fixture::new();
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(corpus().join("dirs"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    dirs.push(corpus().join("valid"));
    for dir in dirs {
        let dir = kodare_core::platform::os::canonicalize(dir).unwrap();
        let lib = library(&dir);
        let shown = dir.to_str().unwrap();
        let bad = lib
            .files
            .iter()
            .any(|f| matches!(f.status, FileStatus::Invalid | FileStatus::Orphan));
        let out = f.run(&f.path(), &["--dir", shown, "list", "--json"]);
        assert_eq!(code(&out), i32::from(bad), "{shown}: {}", stderr(&out));
        let got = json(&out);
        let want = serde_json::to_value(&lib).unwrap();
        assert_eq!(ids(&got["pending"]), ids(&want["pending"]), "{shown}");
        assert_eq!(ids(&got["history"]), ids(&want["history"]), "{shown}");
        assert_eq!(got["files"], want["files"], "{shown}");
        assert_eq!(got["auto"]["level"], "off");

        // --pending: exactly the pending decisions.
        let out = f.run(&f.path(), &["--dir", shown, "list", "--pending", "--json"]);
        let got = json(&out);
        assert_eq!(ids(&got["pending"]), ids(&want["pending"]), "{shown}");
        assert!(got.get("history").is_none());

        // Text: the auto line, then one line per decision.
        let out = f.run(&f.path(), &["--dir", shown, "list"]);
        let text = stdout(&out);
        assert!(
            text.lines().nth(1).unwrap().starts_with("auto: off"),
            "{text}"
        );
        for (id, status) in ids(&want["pending"])
            .into_iter()
            .chain(ids(&want["history"]))
        {
            assert!(
                text.lines()
                    .any(|l| l.starts_with(&id) && l.contains(&format!("  {status} "))),
                "{id} {status} in {text}"
            );
        }
    }
}

#[test]
fn list_pending_text_shows_blocking_tasks_and_open_questions() {
    let f = Fixture::new();
    let dir = corpus().join("dirs/pending").canonical().unwrap();
    let out = expect(
        f.run(
            &f.path(),
            &["--dir", dir.to_str().unwrap(), "list", "--pending"],
        ),
        1,
    );
    let text = stdout(&out);
    assert!(
        text.contains("DEC-000012  pending     blocking  \"Storage format for exported reports\"  blocks: T-42, T-43  3 required open"),
        "{text}"
    );
    // The malformed name is listed with its reason, and makes the exit 1.
    assert!(
        text.contains("DEC-14.decision.yaml: bad_file_name"),
        "{text}"
    );
}

#[test]
fn show_prints_the_active_version_first_and_marks_recommendations() {
    let f = Fixture::new();
    let dir = corpus().join("valid").canonical().unwrap();
    let d = dir.to_str().unwrap();
    let out = expect(f.run(&f.path(), &["--dir", d, "show", "DEC-000012"]), 0);
    let text = stdout(&out);
    let active = text
        .find("version 2 (DEC-000012.answer.2.yaml): active")
        .unwrap();
    let replaced = text
        .find("version 1 (DEC-000012.answer.yaml): replaced")
        .unwrap();
    assert!(active < replaced, "{text}");
    assert!(
        text.contains("Claude's recommendation (not an answer): json"),
        "{text}"
    );
    assert!(text.contains("auto: off"), "{text}");
    // No project for a corpus folder: provenance is not checked, nothing claims "answered in Kodare" (T-INV-49).
    assert!(!text.contains("; answered in Kodare\n"), "{text}");
    assert!(!text.contains(", answered in Kodare\n"), "{text}");
    assert!(text.contains("provenance: not checked"), "{text}");
    assert!(
        text.contains("; external — no Kodare record on this machine"),
        "{text}"
    );

    let out = expect(
        f.run(&f.path(), &["--dir", d, "show", "DEC-000012", "--json"]),
        0,
    );
    let v = json(&out);
    assert_eq!(v["decision"]["activeVersion"], 2);
    assert_eq!(v["decision"]["status"], "answered");
    assert_eq!(v["auto"]["eligible"], false);
    // WB-22: the reason as a code beside the sentence.
    assert_eq!(v["auto"]["notEligibleReason"], "off");
    assert!(v["auto"]["notEligible"]
        .as_str()
        .unwrap()
        .contains("auto mode is off"));

    // A closed one and its closure.
    let out = expect(f.run(&f.path(), &["--dir", d, "show", "DEC-000014"]), 0);
    assert!(stdout(&out).contains("closure (DEC-000014.closed.yaml): applied"));

    let out = expect(f.run(&f.path(), &["--dir", d, "show", "DEC-000099"]), 1);
    assert!(stderr(&out).contains("no decision DEC-000099"));
    let out = expect(f.run(&f.path(), &["--dir", d, "show", "DEC-12"]), 2);
    assert!(stderr(&out).contains("not a decision ID"));
}

#[cfg(unix)]
#[test]
fn list_and_show_print_no_raw_control_characters() {
    // SEC-17: a folder name and a decision with C1 controls / DEL (8-bit CSI U+009B, OSC U+009D) reach the terminal
    // only as escapes; the decision itself is invalid (control_character).
    let f = Fixture::new();
    let dir = f.path().join("dec\u{9b}31m\u{9d}0;x\u{7}\u{7f}");
    std::fs::create_dir(&dir).unwrap();
    for entry in std::fs::read_dir(corpus().join("valid")).unwrap() {
        let entry = entry.unwrap();
        copy(entry.path(), dir.join(entry.file_name())).unwrap();
    }
    let bad = std::fs::read_to_string(dir.join("DEC-000012.decision.yaml"))
        .unwrap()
        .replacen("\ntitle: ", "\ntitle: \"\\x9b2J\" # ", 1);
    let draft = f.write("bad.yaml", &bad.replace("DEC-000012", "DEC-000040"));
    copy(draft, dir.join("DEC-000040.decision.yaml")).unwrap();
    let d = dir.to_str().unwrap();
    let raw = |out: &Output| -> Vec<char> {
        String::from_utf8(out.stdout.clone())
            .unwrap()
            .chars()
            .chain(String::from_utf8(out.stderr.clone()).unwrap().chars())
            .filter(|c| c.is_control() && *c != '\n' && *c != '\t')
            .collect()
    };
    let runs = [
        f.run(&f.path(), &["--dir", d, "list"]),
        f.run(&f.path(), &["--dir", d, "list", "--json"]),
        f.run(&f.path(), &["--dir", d, "show", "DEC-000040"]),
        f.run(&f.path(), &["--dir", d, "show", "DEC-000012", "--json"]),
        f.run(&f.path(), &["--dir", d, "show", "DEC-000099"]),
    ];
    for out in &runs {
        assert_eq!(raw(out), Vec::<char>::new(), "{}", stdout(out));
    }
    assert!(stdout(&runs[0]).contains(r"dec\u{9b}31m\u{9d}0;x\u{7}\u{7f}"));
    // The decision is invalid; the refusal names the folder escaped.
    for out in [&runs[0], &runs[2]] {
        let text = stdout(out);
        assert!(text.contains("DEC-000040  invalid"), "{text}");
    }
    let out = f.run(&f.path(), &["--dir", d, "validate"]);
    assert!(
        stdout(&out).contains("control_character"),
        "{}",
        stdout(&out)
    );
    assert!(stderr(&runs[4]).contains(r"0;x\u{7}\u{7f}"));
    // The JSON is the same value, escaped.
    assert_eq!(json(&runs[3])["decisionsFolder"], d);
}

// ---- validate --------------------------------------------------------------------------------------------------

#[test]
fn validate_agrees_with_the_library_over_the_corpus() {
    let f = Fixture::new();
    let valid = corpus().join("valid").canonical().unwrap();
    expect(
        f.run(&f.path(), &["--dir", valid.to_str().unwrap(), "validate"]),
        0,
    );
    for name in names(&valid) {
        let p = valid.join(&name);
        let out = expect(f.run(&f.path(), &["validate", p.to_str().unwrap()]), 0);
        assert!(stdout(&out).ends_with(": ok\n"), "{}", stdout(&out));
    }

    // Every invalid fixture beside its decision from valid/: exit 1, its code printed with the position.
    let mut checked = 0;
    for case in names(&corpus().join("invalid")) {
        let want = case.split("--").next().unwrap().to_owned();
        let src = corpus().join("invalid").join(&case);
        let dir = f.path().join("v").join(&case).join("decisions");
        std::fs::create_dir_all(&dir).unwrap();
        for name in names(&src) {
            copy(src.join(&name), dir.join(&name)).unwrap();
            if !name.ends_with(".decision.yaml") {
                let dec = format!("{}.decision.yaml", &name[..10]);
                if valid.join(&dec).exists() {
                    copy(valid.join(&dec), dir.join(&dec)).unwrap();
                }
            }
        }
        let lib = library(&dir);
        for name in names(&src) {
            let p = dir.join(&name);
            let out = f.run(&f.path(), &["validate", p.to_str().unwrap()]);
            let lib_bad = lib
                .file(&name)
                .is_some_and(|f| matches!(f.status, FileStatus::Invalid | FileStatus::Orphan));
            assert_eq!(
                code(&out),
                i32::from(lib_bad),
                "{case}/{name}: {}",
                stdout(&out)
            );
            assert_eq!(code(&out), 1, "{case}/{name} must be invalid");
            let text = stdout(&out);
            assert!(
                text.contains(&format!(": {want}: ")),
                "{case}/{name}: no {want} in\n{text}"
            );
            for p in &lib.file(&name).unwrap().problems {
                assert!(text.contains(p.code.as_str()), "{case}: {text}");
            }
            checked += 1;
        }
        // The whole folder: the same verdict.
        let out = f.run(&f.path(), &["--dir", dir.to_str().unwrap(), "validate"]);
        assert_eq!(code(&out), 1, "{case}");
    }
    assert!(checked > 50, "{checked}");

    // The answer chains, with their decision.
    for case in names(&corpus().join("chains")) {
        let dir = f.path().join("c").join(&case).join("decisions");
        std::fs::create_dir_all(&dir).unwrap();
        let src = corpus().join("chains").join(&case);
        for name in names(&src) {
            copy(src.join(&name), dir.join(&name)).unwrap();
        }
        copy(
            valid.join("DEC-000012.decision.yaml"),
            dir.join("DEC-000012.decision.yaml"),
        )
        .unwrap();
        let lib = library(&dir);
        for name in names(&src) {
            let p = dir.join(&name);
            let out = f.run(&f.path(), &["validate", p.to_str().unwrap()]);
            let lib_bad = lib
                .file(&name)
                .is_some_and(|f| matches!(f.status, FileStatus::Invalid | FileStatus::Orphan));
            assert_eq!(
                code(&out),
                i32::from(lib_bad),
                "{case}/{name}: {}",
                stdout(&out)
            );
        }
    }
}

#[test]
fn validate_prints_file_line_column_code_and_checks_drafts() {
    let f = Fixture::new();
    let bad = f.write(
        "draft.yaml",
        &DRAFT.replace("category: product", "category: colours"),
    );
    let out = expect(f.run(&f.path(), &["validate", "draft.yaml"]), 1);
    assert_eq!(
        stdout(&out).lines().next().unwrap(),
        "draft.yaml:4:11: bad_enum: category: \"colours\" is not one of product, architecture, security, \
         data_model, persistence, interface, dependency, compatibility, requirements, maintenance, other",
        "{}",
        stdout(&out)
    );
    drop(bad);
    f.write("good.yaml", DRAFT);
    let out = expect(f.run(&f.path(), &["validate", "good.yaml"]), 0);
    assert_eq!(stdout(&out), "good.yaml: ok\n");
    // A draft with an id is what new refuses.
    f.write("with-id.yaml", &format!("id: DEC-000001\n{DRAFT}"));
    let out = expect(f.run(&f.path(), &["validate", "with-id.yaml"]), 1);
    assert!(
        stdout(&out).contains("with-id.yaml:1:1: field_not_allowed: id: "),
        "{}",
        stdout(&out)
    );
    let out = expect(f.run(&f.path(), &["validate", "missing.yaml"]), 1);
    assert!(stdout(&out).contains("missing.yaml: "), "{}", stdout(&out));
}

// ---- new -------------------------------------------------------------------------------------------------------

#[test]
fn new_assigns_the_next_id_and_keeps_the_draft_text() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    // The highest number among every DEC- name counts, an orphan answer and a malformed name included.
    std::fs::write(dir.join("DEC-000041.answer.yaml"), "x").unwrap();
    std::fs::write(dir.join("DEC-000007.decision.yml"), "x").unwrap();
    f.write("draft.yaml", DRAFT);
    let out = expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    let (id, path) = created(&out);
    assert_eq!(id, "DEC-000042");
    assert_eq!(path, dir.join("DEC-000042.decision.yaml"));
    let text = std::fs::read_to_string(&path).unwrap();
    let (head, rest) = text.split_once("schema_version: 1\n").unwrap();
    assert!(
        head.starts_with("# Claude's draft: no id, no created_at\nid: DEC-000042\ncreated_at: \""),
        "{head}"
    );
    assert_eq!(
        format!("# Claude's draft: no id, no created_at\nschema_version: 1\n{rest}"),
        DRAFT
    );
    // It is valid, and pending.
    expect(f.run(&root, &["validate", path.to_str().unwrap()]), 0);
    let out = f.run(&root, &["show", "DEC-000042", "--json"]);
    assert_eq!(json(&out)["decision"]["status"], "pending");

    // From stdin: the next ID.
    let out = expect(f.run_stdin(&root, &["new", "-"], DRAFT), 0);
    assert_eq!(created(&out).0, "DEC-000043");
    assert!(
        !root.join("workspace/.kodare").exists(),
        "the CLI created .kodare/ in the AI workspace"
    );
}

#[test]
fn eight_concurrent_new_get_eight_distinct_ids() {
    let f = Fixture::new();
    let (root, _) = f.project();
    f.write("draft.yaml", DRAFT);
    let children: Vec<_> = (0..8)
        .map(|_| {
            f.command(&root, &["new", "../draft.yaml"])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    let mut got = BTreeSet::new();
    for child in children {
        let out = expect(child.wait_with_output().unwrap(), 0);
        got.insert(created(&out).0);
    }
    let want: BTreeSet<String> = (1..=8).map(|n| format!("DEC-{n:06}")).collect();
    assert_eq!(got, want);
    let files: BTreeSet<String> = names(&root.join("workspace/decisions"));
    assert_eq!(
        files,
        want.iter()
            .map(|id| format!("{id}.decision.yaml"))
            .collect()
    );
}

#[test]
fn an_invalid_draft_creates_nothing() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let before = f.snapshot();
    for (text, want) in [
        (
            DRAFT.replace("category: product", "category: colours"),
            "draft.yaml:4:11: bad_enum: category: ",
        ),
        (
            format!("id: DEC-000001\n{DRAFT}"),
            "draft.yaml:1:1: field_not_allowed: id: ",
        ),
        (
            DRAFT.replace(
                "schema_version: 1",
                "schema_version: 1\ncreated_at: 2026-11-28T10:00:00Z",
            ),
            "draft.yaml:3:1: field_not_allowed: created_at: ",
        ),
        ("{title: x}\n".to_owned(), "draft.yaml:1:2: wrong_type: "),
        ("title: [\n".to_owned(), ": yaml_syntax: "),
        (
            DRAFT.replace("    type: single\n", ""),
            "draft.yaml:17:5: missing_field: ",
        ),
    ] {
        std::fs::write(f.path().join("draft.yaml"), &text).unwrap();
        let out = expect(
            f.run(
                &f.path(),
                &["--dir", "p/workspace/decisions", "new", "draft.yaml"],
            ),
            1,
        );
        assert!(stderr(&out).contains(want), "{want} in\n{}", stderr(&out));
        assert!(
            stderr(&out).contains("nothing was created"),
            "{}",
            stderr(&out)
        );
        assert!(stdout(&out).is_empty());
        std::fs::remove_file(f.path().join("draft.yaml")).unwrap();
    }
    assert_eq!(f.snapshot(), before);
    // Too large.
    let big = format!("{DRAFT}x_pad: \"{}\"\n", "a".repeat(256 * 1024));
    let out = expect(f.run_stdin(&root, &["new", "-"], &big), 1);
    assert!(
        stderr(&out).contains("larger than 256 KiB"),
        "{}",
        stderr(&out)
    );
    assert!(names(&root.join("workspace/decisions")).is_empty());
}

#[test]
fn new_without_a_decisions_folder_or_ai_workspace_creates_nothing() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.path().join("ai")).unwrap();
    f.write("draft.yaml", DRAFT);
    let before = f.snapshot();
    let out = expect(
        f.run(&f.path(), &["--dir", "ai/decisions", "new", "draft.yaml"]),
        1,
    );
    assert!(
        stderr(&out).contains("Initialize structure"),
        "{}",
        stderr(&out)
    );
    let out = expect(
        f.run(
            &f.path(),
            &["--dir", "nowhere/decisions", "new", "draft.yaml"],
        ),
        1,
    );
    assert!(stderr(&out).contains("cannot be used"), "{}", stderr(&out));
    assert_eq!(f.snapshot(), before);
}

#[test]
fn the_gate_refuses_when_another_project_owns_the_ai_workspace() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let aiws = root.join("workspace");
    std::fs::create_dir_all(aiws.join(".kodare")).unwrap();
    let other = f.path().join("other");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(
        aiws.join(".kodare/owner.json"),
        serde_json::json!({
            "version": 1,
            "projectId": uuid::Uuid::new_v4().to_string(),
            "projectRoot": other,
        })
        .to_string(),
    )
    .unwrap();
    f.write("draft.yaml", DRAFT);
    let before = f.snapshot();
    let out = expect(f.run(&root, &["new", "../draft.yaml"]), 1);
    assert!(
        stderr(&out).contains(&other.display().to_string()),
        "{}",
        stderr(&out)
    );
    assert_eq!(f.snapshot(), before);
    // Reading still works.
    expect(f.run(&root, &["list"]), 0);
}

// ---- withdraw / supersede --------------------------------------------------------------------------------------

#[test]
fn withdraw_and_supersede_close_pending_decisions_only() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    f.write("draft.yaml", DRAFT);
    for _ in 0..4 {
        expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    }
    // DEC-000003 answered (by hand here: the CLI never writes answers).
    let sha = kodare_core::decisions::validate::sha256_hex(
        &std::fs::read(dir.join("DEC-000003.decision.yaml")).unwrap(),
    );
    std::fs::write(
        dir.join("DEC-000003.answer.yaml"),
        format!(
            "schema_version: 1\ndecision_id: DEC-000003\ndecision_sha256: {sha}\nanswered_at: 2026-11-28T10:00:00Z\n\
             answer_version: 1\nanswered_by: user\nanswers:\n  - question_id: colour\n    option_ids: [red]\n"
        ),
    )
    .unwrap();

    let out = expect(
        f.run(
            &root,
            &[
                "withdraw",
                "DEC-000001",
                "--reason",
                "Not needed:\n# any more",
            ],
        ),
        0,
    );
    assert!(stdout(&out).starts_with("DEC-000001 withdrawn "));
    let text = std::fs::read_to_string(dir.join("DEC-000001.closed.yaml")).unwrap();
    assert!(
        text.contains("status: withdrawn\nreason: \"Not needed:\\n# any more\"\n"),
        "{text}"
    );
    let out = expect(f.run(&root, &["withdraw", "DEC-000001"]), 1);
    assert!(
        stderr(&out).contains("closure file already"),
        "{}",
        stderr(&out)
    );

    let out = expect(
        f.run(&root, &["supersede", "DEC-000002", "--by", "DEC-000004"]),
        0,
    );
    assert!(stdout(&out).starts_with("DEC-000002 superseded "));
    let out = expect(
        f.run(&root, &["supersede", "DEC-000003", "--by", "DEC-000004"]),
        1,
    );
    assert!(
        stderr(&out).contains("already answered — create a new decision with `supersedes"),
        "{}",
        stderr(&out)
    );
    let out = expect(f.run(&root, &["withdraw", "DEC-000003"]), 1);
    assert!(stderr(&out).contains("already answered"));
    let out = expect(
        f.run(&root, &["supersede", "DEC-000004", "--by", "DEC-000099"]),
        1,
    );
    assert!(stderr(&out).contains("no valid decision DEC-000099"));
    let out = expect(
        f.run(&root, &["supersede", "DEC-000004", "--by", "DEC-000004"]),
        1,
    );
    assert!(stderr(&out).contains("by itself"));
    let out = expect(f.run(&root, &["withdraw", "DEC-000099"]), 1);
    assert!(stderr(&out).contains("no decision DEC-000099"));
    expect(f.run(&root, &["withdraw", "DEC-1"]), 2);
    expect(f.run(&root, &["supersede", "DEC-000004", "--by", "x"]), 2);

    let out = expect(f.run(&root, &["list", "--json"]), 0);
    let v = json(&out);
    let all: Vec<(String, String)> = ids(&v["pending"])
        .into_iter()
        .chain(ids(&v["history"]))
        .collect();
    for (id, status) in [
        ("DEC-000001", "withdrawn"),
        ("DEC-000002", "superseded"),
        ("DEC-000003", "answered"),
        ("DEC-000004", "pending"),
    ] {
        assert!(
            all.contains(&(id.into(), status.into())),
            "{id} {status}: {all:?}"
        );
    }
    let out = expect(f.run(&root, &["validate"]), 0);
    assert!(stdout(&out).contains("no problems"));
}

// ---- answer: proposals in auto mode ----------------------------------------------------------------------------

#[test]
fn answer_writes_a_proposal_only_when_the_auto_level_allows_it() {
    let f = Fixture::new();
    let (root, id) = f.project();
    let dir = root.join("workspace/decisions");
    f.write("normal.yaml", DRAFT);
    f.write("blocking.yaml", &blocking_draft());
    f.write("locked.yaml", &locked_draft());
    f.write("proposal.yaml", PROPOSAL);
    for d in ["normal", "blocking", "locked", "normal"] {
        expect(f.run(&root, &["new", &format!("../{d}.yaml")]), 0);
    }
    let files = names(&dir);

    // Off (no setting): refused before anything is read.
    let out = expect(
        f.run(&root, &["answer", "DEC-000001", "../proposal.yaml"]),
        1,
    );
    assert!(
        stderr(&out).contains("auto mode is off"),
        "{}",
        stderr(&out)
    );
    let out = expect(
        f.run(&root, &["answer", "DEC-000001", "../missing.yaml"]),
        1,
    );
    assert!(stderr(&out).contains("auto mode is off"));
    let out = expect(f.run(&root, &["list"]), 0);
    assert!(stdout(&out).contains("\nauto: off\n"), "{}", stdout(&out));
    // Another root's setting does not count.
    f.auto(&id, &f.path().join("elsewhere"), "all_except_locked");
    expect(
        f.run(&root, &["answer", "DEC-000001", "../proposal.yaml"]),
        1,
    );
    assert_eq!(names(&dir), files);

    // Normal: non-blocking, not locked.
    f.auto(&id, &root, "normal");
    let out = expect(f.run(&root, &["list"]), 0);
    assert!(
        stdout(&out).contains("\nauto: normal\n"),
        "{}",
        stdout(&out)
    );
    let out = expect(
        f.run(&root, &["answer", "DEC-000002", "../proposal.yaml"]),
        1,
    );
    assert!(
        stderr(&out).contains("blocking decision"),
        "{}",
        stderr(&out)
    );
    let out = expect(
        f.run(&root, &["answer", "DEC-000003", "../proposal.yaml"]),
        1,
    );
    assert!(stderr(&out).contains("requires_human"), "{}", stderr(&out));
    // An input with a field the CLI sets, or a wrong answer: nothing.
    f.write("bad.yaml", &format!("decision_id: DEC-000001\n{PROPOSAL}"));
    let out = expect(f.run(&root, &["answer", "DEC-000001", "../bad.yaml"]), 1);
    assert!(
        stderr(&out).contains("bad.yaml:1:1: field_not_allowed: decision_id"),
        "{}",
        stderr(&out)
    );
    f.write("wrong.yaml", &PROPOSAL.replace("[blue]", "[green]"));
    let out = expect(f.run(&root, &["answer", "DEC-000001", "../wrong.yaml"]), 1);
    assert!(stderr(&out).contains("wrong.yaml:3:"), "{}", stderr(&out));
    assert!(stderr(&out).contains("unknown_option"), "{}", stderr(&out));
    assert_eq!(names(&dir), files);

    let out = expect(
        f.run_stdin(&root, &["answer", "DEC-000001", "-"], PROPOSAL),
        0,
    );
    let (got, path) = created(&out);
    assert_eq!(
        (got.as_str(), path.clone()),
        ("DEC-000001", dir.join("DEC-000001.proposed.yaml"))
    );
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(
        text.starts_with("schema_version: 1\ndecision_id: DEC-000001\ndecision_sha256: \""),
        "{text}"
    );
    assert!(text.ends_with(PROPOSAL), "{text}");
    let out = expect(
        f.run(&root, &["answer", "DEC-000001", "../proposal.yaml"]),
        1,
    );
    assert!(
        stderr(&out).contains("proposal already"),
        "{}",
        stderr(&out)
    );
    let out = expect(f.run(&root, &["show", "DEC-000001"]), 0);
    assert!(
        stdout(&out).contains("proposal (DEC-000001.proposed.yaml): open"),
        "{}",
        stdout(&out)
    );
    let out = expect(f.run(&root, &["list"]), 0);
    assert!(
        stdout(&out).contains("Claude proposes an answer"),
        "{}",
        stdout(&out)
    );

    // All except locked: the blocking one too, never the locked one.
    f.auto(&id, &root, "all_except_locked");
    expect(
        f.run(&root, &["answer", "DEC-000002", "../proposal.yaml"]),
        0,
    );
    expect(
        f.run(&root, &["answer", "DEC-000003", "../proposal.yaml"]),
        1,
    );

    // --dir and $KODARE_AIWS: the level of the project above the current folder when its folder is this one.
    let out = f.run(&root, &["--dir", "workspace/decisions", "list"]);
    assert!(
        stdout(&out).contains("\nauto: all_except_locked\n"),
        "{}",
        stdout(&out)
    );
    let out = f
        .command(&root, &["list"])
        .env("KODARE_AIWS", root.join("workspace"))
        .output()
        .unwrap();
    assert!(
        stdout(&out).contains("\nauto: all_except_locked\n"),
        "{}",
        stdout(&out)
    );
    let outside = f.path();
    let d = dir.to_str().unwrap();
    let out = expect(
        f.run(
            &outside,
            &["--dir", d, "answer", "DEC-000004", "../proposal.yaml"],
        ),
        1,
    );
    assert!(
        stderr(&out).contains("auto mode is off (no Kodare project"),
        "{}",
        stderr(&out)
    );
    let out = expect(f.run(&outside, &["--dir", d, "list"]), 0);
    assert!(
        stdout(&out).contains("\nauto: off (no Kodare project"),
        "{}",
        stdout(&out)
    );

    // A closed decision gets no proposal.
    expect(f.run(&root, &["withdraw", "DEC-000004"]), 0);
    let out = expect(
        f.run(&root, &["answer", "DEC-000004", "../proposal.yaml"]),
        1,
    );
    assert!(stderr(&out).contains("closed"), "{}", stderr(&out));
    assert!(!names(&dir).iter().any(|n| n.contains(".answer")));
}

// ---- nothing else is ever written ------------------------------------------------------------------------------

#[test]
fn no_command_writes_an_answer_or_anything_outside_decisions() {
    let f = Fixture::new();
    let (root, id) = f.project();
    f.auto(&id, &root, "all_except_locked");
    f.write("draft.yaml", DRAFT);
    f.write("proposal.yaml", PROPOSAL);
    let dir = root.join("workspace/decisions");
    // Copy the worked example in (answered, corrected, closed).
    for name in names(&corpus().join("valid")) {
        copy(corpus().join("valid").join(&name), dir.join(&name)).unwrap();
    }
    let outside_before: BTreeSet<_> = f
        .snapshot()
        .into_iter()
        .filter(|(p, _)| !p.starts_with(&dir))
        .collect();
    let existing: BTreeSet<_> = f
        .snapshot()
        .into_iter()
        .filter(|(p, _)| p.starts_with(&dir))
        .collect();
    let runs: &[&[&str]] = &[
        &["list"],
        &["list", "--pending", "--json"],
        &["show", "DEC-000012"],
        &["show", "DEC-000013", "--json"],
        &["validate"],
        &["validate", "../draft.yaml"],
        &["new", "../draft.yaml"],
        &["answer", "DEC-000016", "../proposal.yaml"],
        &["answer", "DEC-000012", "../proposal.yaml"],
        &["new", "../draft.yaml"],
        &["withdraw", "DEC-000017"],
        &["supersede", "DEC-000012", "--by", "DEC-000016"],
        &["answer", "DEC-000017", "../proposal.yaml"],
        &["respond", "DEC-000016", "blue"],
    ];
    for args in runs {
        f.run(&root, args);
    }
    let after = f.snapshot();
    let outside_after: BTreeSet<_> = after
        .iter()
        .filter(|(p, _)| !p.starts_with(&dir))
        .cloned()
        .collect();
    assert_eq!(
        outside_after, outside_before,
        "something outside decisions/ changed"
    );
    // Every file that was there is unchanged; the new ones are decisions, a proposal and a closure only.
    for e in &existing {
        assert!(
            after.contains(e),
            "{} changed or disappeared",
            e.0.display()
        );
    }
    let new: BTreeSet<String> = after
        .iter()
        .filter(|e| e.0.starts_with(&dir) && !existing.contains(e))
        .map(|(p, _)| p.file_name().unwrap().to_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        new,
        [
            "DEC-000016.decision.yaml",
            "DEC-000016.proposed.yaml",
            "DEC-000017.closed.yaml",
            "DEC-000017.decision.yaml",
        ]
        .into_iter()
        .map(String::from)
        .collect()
    );
}

// ---- Provenance (T-INV-49, SEC-12) and merge conflicts (WB-23) --------------------------------------------------

/// An answer to the DRAFT decision `id` in `decisions`, as Kodare would write it; its bytes.
fn answer_file(decisions: &Path, id: &str, option: &str) -> Vec<u8> {
    let decision = std::fs::read(decisions.join(format!("{id}.decision.yaml"))).unwrap();
    let text = format!(
        "schema_version: 1\ndecision_id: {id}\ndecision_sha256: {}\nanswered_at: 2026-11-30T10:00:00Z\n\
         answer_version: 1\nanswered_by: user\nanswers:\n  - question_id: colour\n    option_ids: [{option}]\n",
        kodare_core::activity::sha256_hex(&decision)
    );
    std::fs::write(decisions.join(format!("{id}.answer.yaml")), &text).unwrap();
    text.into_bytes()
}

/// Kodare's `decision.answered` record of `answer` in `<root>/.kodare/answers.jsonl`, authenticated with `key`.
fn record(
    root: &Path,
    key: &kodare_core::activity::Key,
    decisions: &Path,
    id: &str,
    answer: &[u8],
) {
    use kodare_core::activity::{self as a, AnsweredData, Event, EventSource};
    let decision = std::fs::read(decisions.join(format!("{id}.decision.yaml"))).unwrap();
    let data = AnsweredData::new(id, 1, &format!("{id}.answer.yaml"), answer, &decision);
    let event = Event::new(
        EventSource::Kodare,
        a::DECISION_ANSWERED,
        serde_json::to_value(data).unwrap(),
    );
    a::append_line(
        root,
        &key.line(&event).unwrap(),
        a::ANSWERS_FILE,
        None,
        a::ANSWERS_MAX_BYTES,
    )
    .unwrap();
}

#[test]
fn list_and_show_mark_an_answer_without_a_kodare_record_as_external() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    expect(f.run_stdin(&root, &["new", "-"], DRAFT), 0);
    // A shipped answer: `answered_by: user`, but no record on this machine.
    answer_file(&dir, "DEC-000001", "red");
    let before = f.snapshot();

    // No key yet (Kodare never ran here): not checked, external, and the key is not created.
    let out = expect(f.run(&root, &["list"]), 0);
    let text = stdout(&out);
    assert!(
        text.contains("provenance: not checked (Kodare has no activity key on this machine)"),
        "{text}"
    );
    assert!(
        text.contains("answer v1, external — no Kodare record on this machine"),
        "{text}"
    );
    assert!(!f.config().join("activity.key").exists());
    let v = json(&expect(f.run(&root, &["list", "--json"]), 0));
    assert_eq!(v["history"][0]["provenance"], "external");
    assert_eq!(v["history"][0]["answers"][0]["provenance"], "external");
    assert!(v["provenanceNote"]
        .as_str()
        .unwrap()
        .contains("no activity key"));
    assert_eq!(f.snapshot(), before);

    // With the key but without a record: still external, and show says what to do about it.
    let key = kodare_core::activity::Key::load_or_create(&f.config()).unwrap();
    let before = f.snapshot();
    let out = expect(f.run(&root, &["show", "DEC-000001"]), 0);
    let text = stdout(&out);
    assert!(!text.contains("provenance: not checked"), "{text}");
    assert!(
        text.contains("answered_by: user, at 2026-11-30T10:00:00Z; external — no Kodare record on this machine"),
        "{text}"
    );
    assert!(
        text.contains("the active answer is external: written by hand or by an agent"),
        "{text}"
    );
    assert!(text.contains("ask the user to confirm it"), "{text}");
    let v = json(&expect(f.run(&root, &["show", "DEC-000001", "--json"]), 0));
    assert_eq!(v["decision"]["provenance"], "external");
    assert_eq!(v["provenanceNote"], serde_json::Value::Null);

    // A record shipped with the repository (another install's key) is not believed.
    let other = kodare_core::activity::Key::random();
    let answer = std::fs::read(dir.join("DEC-000001.answer.yaml")).unwrap();
    record(&root, &other, &dir, "DEC-000001", &answer);
    let v = json(&expect(f.run(&root, &["show", "DEC-000001", "--json"]), 0));
    assert_eq!(v["decision"]["provenance"], "external");

    // This machine's record of exactly these bytes: answered in Kodare.
    record(&root, &key, &dir, "DEC-000001", &answer);
    let before_runs = f.snapshot();
    let out = expect(f.run(&root, &["list"]), 0);
    assert!(
        stdout(&out).contains("answer v1, answered in Kodare"),
        "{}",
        stdout(&out)
    );
    let out = expect(f.run(&root, &["show", "DEC-000001"]), 0);
    assert!(
        stdout(&out).contains("; answered in Kodare"),
        "{}",
        stdout(&out)
    );
    assert!(!stdout(&out).contains("the active answer is external"));
    let v = json(&expect(f.run(&root, &["list", "--json"]), 0));
    assert_eq!(v["history"][0]["provenance"], "kodare");
    assert_eq!(v["history"][0]["answers"][0]["provenance"], "kodare");
    // Read-only throughout.
    assert_eq!(f.snapshot(), before_runs);
    assert_ne!(before, before_runs);

    // The file changed after Kodare wrote it: the record no longer matches.
    answer_file(&dir, "DEC-000001", "blue");
    let v = json(&expect(f.run(&root, &["show", "DEC-000001", "--json"]), 0));
    assert_eq!(v["decision"]["provenance"], "external");

    // Through --dir from outside the project: no project, so nothing to check against.
    let out = expect(
        f.run(&f.path(), &["--dir", "p/workspace/decisions", "list"]),
        0,
    );
    assert!(
        stdout(&out).contains("provenance: not checked (no Kodare project"),
        "{}",
        stdout(&out)
    );
}

#[cfg(unix)]
#[test]
fn a_key_others_can_read_is_not_used_nor_changed() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    expect(f.run_stdin(&root, &["new", "-"], DRAFT), 0);
    let answer = answer_file(&dir, "DEC-000001", "red");
    let key = kodare_core::activity::Key::load_or_create(&f.config()).unwrap();
    record(&root, &key, &dir, "DEC-000001", &answer);
    let path = f.config().join("activity.key");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    let out = expect(f.run(&root, &["list"]), 0);
    assert!(
        stdout(&out).contains("activity key cannot be used: activity.key is readable by others"),
        "{}",
        stdout(&out)
    );
    assert!(stdout(&out).contains("answer v1, external"));
    let mode = std::fs::metadata(&path).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o644);
}

#[test]
fn validate_names_git_conflict_markers() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    expect(f.run_stdin(&root, &["new", "-"], DRAFT), 0);
    let ours = String::from_utf8(answer_file(&dir, "DEC-000001", "red")).unwrap();
    let theirs = ours.replace("[red]", "[blue]");
    // What `git merge` leaves after both machines answered.
    let (head, tail) = ours.split_once("  - question_id").unwrap();
    let merged = format!(
        "{head}<<<<<<< HEAD\n  - question_id{tail}=======\n  - question_id{}>>>>>>> origin/main\n",
        theirs.split_once("  - question_id").unwrap().1
    );
    std::fs::write(dir.join("DEC-000001.answer.yaml"), &merged).unwrap();
    // Older than the "being written" window.
    let old = SystemTime::now() - Duration::from_secs(10);
    std::fs::File::options()
        .write(true)
        .open(dir.join("DEC-000001.answer.yaml"))
        .unwrap()
        .set_modified(old)
        .unwrap();
    let out = expect(f.run(&root, &["validate"]), 1);
    let text = stdout(&out) + &stderr(&out);
    assert!(text.contains("merge_conflict"), "{text}");
    assert!(text.contains("Git conflict markers"), "{text}");
    let out = expect(f.run(&root, &["list"]), 1);
    assert!(stdout(&out).contains("invalid"), "{}", stdout(&out));
    let out = expect(
        f.run(
            &root,
            &[
                "validate",
                dir.join("DEC-000001.answer.yaml").to_str().unwrap(),
            ],
        ),
        1,
    );
    let text = stdout(&out) + &stderr(&out);
    assert!(text.contains("merge_conflict"), "{text}");
}

// ---- used and the archive (T-INV-50) ----------------------------------------------------------------------------

#[test]
fn used_marks_the_active_answer_and_archived_decisions_stay_readable_and_counted() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    f.write("draft.yaml", DRAFT);
    for _ in 0..3 {
        expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    }
    let answer = answer_file(&dir, "DEC-000001", "red");
    answer_file(&dir, "DEC-000003", "blue");

    // Only a decision with an active answer, once.
    let out = expect(f.run(&root, &["used", "DEC-000002"]), 1);
    assert!(
        stderr(&out).contains("not answered yet"),
        "{}",
        stderr(&out)
    );
    assert!(!dir.join("DEC-000002.used.yaml").exists());
    let out = expect(
        f.run(&root, &["used", "DEC-000001", "--note", "Theme is red now"]),
        0,
    );
    assert!(
        stdout(&out).starts_with("DEC-000001 used (answer v1) "),
        "{}",
        stdout(&out)
    );
    let mark = std::fs::read_to_string(dir.join("DEC-000001.used.yaml")).unwrap();
    assert!(
        mark.contains(&format!(
            "answer_sha256: {}\n",
            kodare_core::activity::sha256_hex(&answer)
        )),
        "{mark}"
    );
    assert!(mark.ends_with("note: Theme is red now\n"), "{mark}");
    let out = expect(f.run(&root, &["used", "DEC-000001"]), 1);
    assert!(
        stderr(&out).contains("marked used already"),
        "{}",
        stderr(&out)
    );
    expect(f.run(&root, &["used", "DEC-000003"]), 0);
    let out = expect(f.run(&root, &["show", "DEC-000001"]), 0);
    assert!(
        stdout(&out).contains("used (DEC-000001.used.yaml): current (answer v1)"),
        "{}",
        stdout(&out)
    );
    assert!(stdout(&out).contains("Theme is red now"));

    // Kodare's archive pass (never the CLI) moves both.
    let w = kodare_core::decisions::gate::gate_external_folder(&dir).unwrap();
    let report = kodare_core::decisions::archive::archive(&w, SystemTime::now(), 30).unwrap();
    drop(w);
    assert_eq!(report.moved, ["DEC-000001", "DEC-000003"]);

    let out = expect(f.run(&root, &["list"]), 0);
    let text = stdout(&out);
    assert!(!text.contains("DEC-000001 "), "{text}");
    assert!(text.contains("archived: 2 more in archive/"), "{text}");
    let out = expect(f.run(&root, &["list", "--archived"]), 0);
    assert!(stdout(&out).contains("archived"), "{}", stdout(&out));
    assert!(
        stdout(&out).contains("DEC-000003  answered"),
        "{}",
        stdout(&out)
    );
    let out = expect(f.run(&root, &["list", "--archived", "--json"]), 0);
    let v = json(&out);
    let archived: Vec<&str> = v["archived"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_str().unwrap())
        .collect();
    assert_eq!(archived, ["DEC-000001", "DEC-000003"]);
    let out = expect(f.run(&root, &["show", "DEC-000001"]), 0);
    assert!(
        stdout(&out).contains("archived: in decisions/archive/"),
        "{}",
        stdout(&out)
    );
    assert!(stdout(&out).contains("version 1 (DEC-000001.answer.yaml): active"));

    // Read-only: no closure, no proposal, no second mark; the IDs stay taken.
    for args in [&["withdraw", "DEC-000001"][..], &["used", "DEC-000003"]] {
        let out = expect(f.run(&root, args), 1);
        assert!(stderr(&out).contains("is archived"), "{}", stderr(&out));
    }
    let out = expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    assert_eq!(created(&out).0, "DEC-000004");
}

// ---- wait (T-DEC-07, DEC-000014 `wait_cmd`) ---------------------------------------------------------------------

#[test]
fn wait_returns_once_the_decision_is_answered_and_prints_it_as_show() {
    let f = Fixture::new();
    let (root, _) = f.project();
    let dir = root.join("workspace/decisions");
    f.write("draft.yaml", DRAFT);
    expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    answer_file(&dir, "DEC-000002", "blue");
    let before = f.snapshot();

    // Answered already: at once, as show prints it (text and JSON); nothing written.
    let shown = expect(f.run(&root, &["show", "DEC-000002"]), 0);
    let out = expect(f.run(&root, &["wait", "DEC-000002"]), 0);
    assert_eq!(stdout(&out), stdout(&shown));
    let out = expect(f.run(&root, &["wait", "DEC-000002", "--json"]), 0);
    assert_eq!(json(&out)["decision"]["status"], "answered");

    // Pending at the timeout: exit 3 with the reason; --timeout 0 looks once.
    let started = std::time::Instant::now();
    let out = expect(f.run(&root, &["wait", "DEC-000001", "--timeout", "1"]), 3);
    assert!(started.elapsed() >= Duration::from_millis(900));
    assert!(
        stderr(&out).contains("DEC-000001 is still not answered after 1 s"),
        "{}",
        stderr(&out)
    );
    assert!(stdout(&out).is_empty());
    let out = expect(f.run(&root, &["wait", "DEC-000001", "--timeout=0"]), 3);
    assert!(!stderr(&out).contains("waiting for"), "{}", stderr(&out));
    assert_eq!(f.snapshot(), before);

    // Answered while it waits: it returns with the answer.
    let child = f
        .command(&root, &["wait", "DEC-000001", "--timeout", "60"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(700));
    answer_file(&dir, "DEC-000001", "red");
    let started = std::time::Instant::now();
    let out = expect(child.wait_with_output().unwrap(), 0);
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(
        stderr(&out).contains("waiting for the user to answer DEC-000001 in Kodare (at most 60 s)"),
        "{}",
        stderr(&out)
    );
    assert!(
        stdout(&out).contains("version 1 (DEC-000001.answer.yaml): active"),
        "{}",
        stdout(&out)
    );
}

#[test]
fn wait_refuses_what_can_never_be_answered() {
    let f = Fixture::new();
    let (root, _) = f.project();
    f.write("draft.yaml", DRAFT);
    for _ in 0..3 {
        expect(f.run(&root, &["new", "../draft.yaml"]), 0);
    }
    expect(
        f.run(&root, &["withdraw", "DEC-000001", "--reason", "moot"]),
        0,
    );
    expect(
        f.run(&root, &["supersede", "DEC-000002", "--by", "DEC-000003"]),
        0,
    );
    let out = expect(f.run(&root, &["wait", "DEC-000001"]), 1);
    assert!(
        stderr(&out).contains("withdrawn without an answer"),
        "{}",
        stderr(&out)
    );
    let out = expect(f.run(&root, &["wait", "DEC-000002"]), 1);
    assert!(
        stderr(&out).contains("superseded by DEC-000003 without an answer"),
        "{}",
        stderr(&out)
    );
    let out = expect(f.run(&root, &["wait", "DEC-000009"]), 1);
    assert!(
        stderr(&out).contains("no decision DEC-000009"),
        "{}",
        stderr(&out)
    );
    expect(f.run(&root, &["wait", "DEC-1"]), 2);
    expect(f.run(&root, &["wait", "DEC-000003", "--timeout", "1d"]), 2);

    // Withdrawn while it waits.
    let child = f
        .command(&root, &["wait", "DEC-000003", "--timeout", "60"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(700));
    expect(f.run(&root, &["withdraw", "DEC-000003"]), 0);
    let out = expect(child.wait_with_output().unwrap(), 1);
    assert!(
        stderr(&out).contains("withdrawn without an answer"),
        "{}",
        stderr(&out)
    );
}

// ---- --help and the README -------------------------------------------------------------------------------------

#[test]
fn help_names_every_command_line_of_the_readme() {
    let readme = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../templates/decisions-README.md"),
    )
    .unwrap();
    let block = readme
        .split("```sh\n")
        .nth(1)
        .and_then(|rest| rest.split("```").next())
        .unwrap();
    let f = Fixture::new();
    let help = stdout(&expect(f.run(&f.path(), &["--help"]), 0));
    let lines: Vec<&str> = block.lines().filter(|l| !l.trim().is_empty()).collect();
    assert_eq!(lines.len(), 9, "{block}");
    for line in lines {
        assert!(
            help.contains(&format!("  {line}\n")),
            "--help lacks the README's\n{line}\n{help}"
        );
    }
    for needle in [
        "--dir <path>",
        "KODARE_AIWS",
        "It never starts Kodare",
        "0 ok, 1 problems found or refused, 2 usage error",
    ] {
        assert!(help.contains(needle) || readme.contains(needle), "{needle}");
    }
    // T-INV-49: both say how answers are marked, that Claude asks before acting on an external one, and what
    // validate calls a merged file.
    for needle in [
        "answered in Kodare",
        "external — no Kodare record on this machine",
        "merge_conflict",
    ] {
        assert!(help.contains(needle), "--help lacks {needle}");
        assert!(readme.contains(needle), "the README lacks {needle}");
    }
    assert!(help.contains("ask the user to confirm an external answer before acting on it"));
    assert!(readme.contains("ask the user to confirm it before you act on it"));
    assert!(help.contains("exit status: 0 ok, 1 problems found or refused, 2 usage error"));
    assert!(help.contains("never starts Kodare"));
}
