//! The built `kodare-task` (T-TASK-b): the usage, the folder discovery, and every command against temporary projects —
//! `new` (creating the folder), `list` / `next` / `show` (text and `--json`, control characters escaped), the
//! transitions with WIP 1 and `--as user`, `note`, `validate`, and that nothing is written outside `tasks/`. Each run
//! gets its own `HOME` / `XDG_CONFIG_HOME` and no inherited `KODARE_AIWS` / `KODARE_PROJECT`.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_kodare-task");

const DRAFT: &str = "\
---
title: Terminals keep the user's PATH order
labels: [bug]
refs: [BUG-04]
---

## Description

The PATH order.

## Done when

- [ ] Tests green.
";

struct Fixture {
    tmp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("home").join(".config")).unwrap();
        Self { tmp }
    }

    fn path(&self) -> PathBuf {
        kodare_core::platform::os::canonicalize(self.tmp.path()).unwrap()
    }

    fn command(&self, cwd: &Path, args: &[&str]) -> Command {
        let mut cmd = Command::new(BIN);
        cmd.args(args)
            .current_dir(cwd)
            .env("HOME", self.path().join("home"))
            .env("XDG_CONFIG_HOME", self.path().join("home").join(".config"))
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
        let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
        child.wait_with_output().unwrap()
    }

    /// A project at `<tmp>/p` with the default AI workspace `workspace/` (no tasks folder).
    fn project(&self) -> PathBuf {
        let root = self.path().join("p");
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare").join("project.json"),
            format!(r#"{{"version":1,"projectId":"{}"}}"#, uuid::Uuid::new_v4()),
        )
        .unwrap();
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        root
    }

    /// Every path under the temp folder.
    fn snapshot(&self) -> BTreeSet<PathBuf> {
        fn walk(dir: &Path, out: &mut BTreeSet<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                out.insert(entry.path());
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), out);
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

fn ok(out: &Output) -> String {
    assert_eq!(out.status.code(), Some(0), "stderr: {}", stderr(out));
    stdout(out)
}

fn json(out: &Output) -> serde_json::Value {
    serde_json::from_str(&stdout(out)).unwrap()
}

#[test]
fn help_version_and_usage_errors() {
    let f = Fixture::new();
    let help = ok(&f.run(&f.path(), &["--help"]));
    assert!(help.starts_with("usage: kodare-task"));
    for c in [
        "list", "next", "show", "new", "start", "review", "giveback", "block", "unblock", "done",
        "note", "archive", "delete", "validate",
    ] {
        assert!(help.contains(&format!("\n  {c} ")), "{c}");
    }
    assert!(ok(&f.run(&f.path(), &["--version"])).starts_with("kodare-task "));
    let root = f.project();
    let before = f.snapshot();
    for args in [
        &[][..],
        &["take"],
        &["start", "12"],
        &["review", "TASK-000001"],
        &["list", "--frobnicate"],
    ] {
        let out = f.run(&root, args);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert!(stderr(&out).contains("usage: kodare-task"), "{args:?}");
    }
    assert_eq!(f.snapshot(), before);
}

#[test]
fn the_readme_names_exactly_the_commands_and_options_of_the_help() {
    // T-TASK-f: Kodare's tasks/README.md (the protocol) is checked against the command it describes.
    let readme = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("templates")
            .join("tasks-README.md"),
    )
    .unwrap();
    let block = readme
        .split("## The command\n\n```text\n")
        .nth(1)
        .and_then(|rest| rest.split("```").next())
        .unwrap();
    let f = Fixture::new();
    let help = ok(&f.run(&f.path(), &["--help"]));
    let commands: Vec<&str> = help
        .split("\ncommands:\n")
        .nth(1)
        .and_then(|rest| rest.split("\nexamples:").next())
        .unwrap()
        .lines()
        .filter_map(|l| l.strip_prefix("  "))
        .filter(|l| l.starts_with(|c: char| c.is_ascii_lowercase()))
        .filter_map(|l| l.split("  ").next())
        .collect();
    let syntax: Vec<&str> = block
        .lines()
        .map(|l| {
            let l = l.strip_prefix("kodare-task ").expect(l);
            l.split("  ").next().unwrap()
        })
        .collect();
    assert_eq!(syntax.len(), 16, "{block}");
    assert_eq!(
        syntax, commands,
        "the README's command lines and --help differ"
    );
    for needle in [
        "--dir <path>",
        "--as <who>",
        "--json",
        "$KODARE_PROJECT",
        "$KODARE_AIWS",
        "creates a missing tasks folder",
        "never starts Kodare",
        "Exit status: 0 ok, 1 problems found or refused",
        "`kodare-task next`",
        "`kodare-task list --status in_progress`",
        "Never reorder the backlog",
        "Never delete a task",
        "archive/<year>/",
        "deleted.yaml",
    ] {
        assert!(readme.contains(needle), "the README lacks {needle}");
    }
    assert!(help.contains("exit status: 0 ok, 1 problems found or refused, 2 usage error"));
}

#[test]
fn discovery_and_no_project() {
    let f = Fixture::new();
    let plain = f.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    let out = f.run(&plain, &["list"]);
    assert_eq!(out.status.code(), Some(2));
    assert!(
        stderr(&out).contains("no Kodare project"),
        "{}",
        stderr(&out)
    );
    // $KODARE_AIWS names the AI workspace.
    let aiws = f.path().join("ai");
    std::fs::create_dir_all(&aiws).unwrap();
    let out = f
        .command(&plain, &["list"])
        .env("KODARE_AIWS", &aiws)
        .output()
        .unwrap();
    let text = ok(&out);
    assert!(
        text.contains(&format!("tasks: {}", aiws.join("tasks").display())),
        "{text}"
    );
    assert!(text.contains("from $KODARE_AIWS"), "{text}");
    assert!(text.contains("no tasks yet"), "{text}");
    // --dir.
    let text = ok(&f.run(&plain, &["--dir", "../ai/tasks", "list"]));
    assert!(text.contains("from --dir"), "{text}");
    assert!(!aiws.join("tasks").exists(), "list creates nothing");
}

#[test]
fn the_flow_through_the_command() {
    let f = Fixture::new();
    let root = f.project();
    let tasks = root.join("workspace").join("tasks");

    // new creates the folder, the file and the order.
    let out = f.run_stdin(&root, &["new", "-"], DRAFT);
    let line = ok(&out);
    assert_eq!(
        line.trim(),
        format!("TASK-000001 {}", tasks.join("TASK-000001.md").display())
    );
    let draft = f.path().join("draft.md");
    std::fs::write(
        &draft,
        DRAFT.replace("Terminals keep", "Second, terminals keep"),
    )
    .unwrap();
    ok(&f.run(&root, &["new", draft.to_str().unwrap()]));
    ok(&f.run(
        &root,
        &["new", draft.to_str().unwrap(), "--top", "--as", "user"],
    ));
    let order = std::fs::read_to_string(tasks.join("backlog.yaml")).unwrap();
    assert!(
        order.contains("  - TASK-000003\n  - TASK-000001\n  - TASK-000002\n"),
        "{order}"
    );
    let t3 = std::fs::read_to_string(tasks.join("TASK-000003.md")).unwrap();
    assert!(t3.contains("created_by: user"), "{t3}");

    // next is the top todo task; changes nothing.
    let next = json(&f.run(&root, &["next", "--json"]));
    assert_eq!(next["task"]["id"], "TASK-000003");
    assert_eq!(next["task"]["status"], "todo");
    assert_eq!(next["task"]["labels"][0], "bug");

    // start, WIP 1, --as user.
    let started = ok(&f.run(&root, &["start", "TASK-000003"]));
    assert!(started.starts_with("TASK-000003  in_progress"), "{started}");
    let wip = f.run(&root, &["start", "TASK-000001"]);
    assert_eq!(wip.status.code(), Some(1));
    assert!(
        stderr(&wip).contains("already in progress"),
        "{}",
        stderr(&wip)
    );
    ok(&f.run(&root, &["start", "TASK-000001", "--as", "user"]));

    // review, block / unblock, note, done; status rules.
    let wrong = f.run(&root, &["review", "TASK-000002", "--summary", "x"]);
    assert_eq!(wrong.status.code(), Some(1));
    assert!(stderr(&wrong).contains("is todo"), "{}", stderr(&wrong));
    ok(&f.run(
        &root,
        &["block", "TASK-000003", "--reason", "waits for DEC-000012"],
    ));
    let blocked = json(&f.run(&root, &["show", "TASK-000003", "--json"]));
    assert_eq!(blocked["task"]["blockedReason"], "waits for DEC-000012");
    ok(&f.run(&root, &["unblock", "TASK-000003"]));
    ok(&f.run(&root, &["note", "TASK-000003", "half way"]));
    ok(&f.run(
        &root,
        &["review", "TASK-000003", "--summary", "tests: green"],
    ));
    ok(&f.run(&root, &["done", "TASK-000003", "--summary", "merged"]));
    let order = std::fs::read_to_string(tasks.join("backlog.yaml")).unwrap();
    assert!(
        !order.contains("TASK-000003"),
        "done leaves the order: {order}"
    );
    let shown = ok(&f.run(&root, &["show", "TASK-000003"]));
    for want in [
        "TASK-000003  Done",
        "claude: started.",
        "claude: blocked — waits for DEC-000012",
        "claude: half way",
        "claude: in review — tests: green",
        "claude: done — merged",
    ] {
        assert!(shown.contains(want), "{want}: {shown}");
    }
    ok(&f.run(
        &root,
        &[
            "giveback",
            "TASK-000001",
            "--reason",
            "not mine",
            "--as",
            "user",
        ],
    ));

    // list, grouped, and as JSON.
    let list = ok(&f.run(&root, &["list"]));
    let todo = list.find("Todo (").unwrap();
    let done = list.find("Done").unwrap();
    assert!(todo < done, "{list}");
    assert!(list.contains("TASK-000001  todo"), "{list}");
    let all = json(&f.run(&root, &["list", "--json", "--status", "todo"]));
    assert_eq!(all["next"], "TASK-000001");
    assert_eq!(all["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(all["order"][0], "TASK-000001");

    // validate: the folder, then files on their own.
    assert!(ok(&f.run(&root, &["validate"])).contains("3 task files checked"));
    std::fs::write(tasks.join("TASK-000009.md"), "---\nid: x\n---\n").unwrap();
    // Older than the 2 s a file being written gets (it would be `incomplete` otherwise).
    std::fs::File::options()
        .write(true)
        .open(tasks.join("TASK-000009.md"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(60))
        .unwrap();
    let bad = f.run(&root, &["validate"]);
    assert_eq!(bad.status.code(), Some(1));
    assert!(stdout(&bad).contains("TASK-000009.md"), "{}", stdout(&bad));
    assert_eq!(f.run(&root, &["list"]).status.code(), Some(1));
    let refused = f.run(&root, &["start", "TASK-000009"]);
    assert_eq!(refused.status.code(), Some(1));
    assert!(
        stderr(&refused).contains("fix the file first"),
        "{}",
        stderr(&refused)
    );
    assert_eq!(
        f.run(&root, &["validate", draft.to_str().unwrap()])
            .status
            .code(),
        Some(0)
    );
    let missing = f.path().join("bad-draft.md");
    std::fs::write(&missing, "---\nid: TASK-000001\n---\n").unwrap();
    assert_eq!(
        f.run(&root, &["validate", missing.to_str().unwrap()])
            .status
            .code(),
        Some(1)
    );

    // Nothing outside the tasks folder: no .kodare/ in the AI workspace, no lock file.
    assert!(!root.join("workspace").join(".kodare").exists());
    let names: BTreeSet<String> = std::fs::read_dir(root.join("workspace"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, BTreeSet::from(["tasks".to_owned()]));
}

#[test]
fn archive_and_delete() {
    // TASK-000050: archive moves a done task unchanged; delete is the user's and retires the ID.
    let f = Fixture::new();
    let root = f.project();
    let tasks = root.join("workspace").join("tasks");
    for _ in 0..3 {
        ok(&f.run_stdin(&root, &["new", "-"], DRAFT));
    }
    // Only a done task is archived.
    let open = f.run(&root, &["archive", "TASK-000001"]);
    assert_eq!(open.status.code(), Some(1));
    assert!(
        stderr(&open).contains("only a done task"),
        "{}",
        stderr(&open)
    );
    ok(&f.run(&root, &["done", "TASK-000001"]));
    let before = std::fs::read(tasks.join("TASK-000001.md")).unwrap();
    let archived = ok(&f.run(&root, &["archive", "TASK-000001"]));
    assert!(archived.starts_with("TASK-000001 archived: "), "{archived}");
    assert!(!tasks.join("TASK-000001.md").exists());
    let year = std::fs::read_dir(tasks.join("archive"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(std::fs::read(year.join("TASK-000001.md")).unwrap(), before);
    // Read-only, but shown and listed.
    let shown = ok(&f.run(&root, &["show", "TASK-000001"]));
    assert!(shown.starts_with("archived (read-only): "), "{shown}");
    assert_eq!(
        json(&f.run(&root, &["show", "TASK-000001", "--json"]))["archived"],
        true
    );
    let list = json(&f.run(&root, &["list", "--archived", "--json"]));
    assert_eq!(list["archived"][0]["id"], "TASK-000001");
    assert!(ok(&f.run(&root, &["list", "--archived"])).contains("TASK-000001  done"));
    assert!(!ok(&f.run(&root, &["list"])).contains("TASK-000001"));
    let note = f.run(&root, &["note", "TASK-000001", "x"]);
    assert_eq!(note.status.code(), Some(1));

    // Claude Code does not delete; the user does, and the ID is never taken again.
    let refused = f.run(&root, &["delete", "TASK-000003"]);
    assert_eq!(refused.status.code(), Some(1));
    assert!(
        stderr(&refused).contains("does not delete tasks"),
        "{}",
        stderr(&refused)
    );
    assert!(tasks.join("TASK-000003.md").exists());
    let deleted = ok(&f.run(&root, &["delete", "TASK-000003", "--as", "user"]));
    assert!(deleted.starts_with("TASK-000003 deleted"), "{deleted}");
    assert!(!tasks.join("TASK-000003.md").exists());
    let order = std::fs::read_to_string(tasks.join("backlog.yaml")).unwrap();
    assert!(!order.contains("TASK-000003"), "{order}");
    assert!(std::fs::read_to_string(tasks.join("deleted.yaml"))
        .unwrap()
        .contains("  - TASK-000003\n"));
    let next = ok(&f.run_stdin(&root, &["new", "-"], DRAFT));
    assert!(next.starts_with("TASK-000004 "), "{next}");
    // The archived and deleted files are not task files of the folder.
    assert!(ok(&f.run(&root, &["validate"])).contains("2 task files checked"));
}

#[test]
fn untrusted_text_never_reaches_the_terminal_raw() {
    let f = Fixture::new();
    let root = f.project();
    ok(&f.run_stdin(&root, &["new", "-"], DRAFT));
    let file = root.join("workspace").join("tasks").join("TASK-000001.md");
    let text = std::fs::read_to_string(&file).unwrap();
    // A hand-written file with escapes in a double-quoted title (valid YAML; the validator refuses the control
    // characters, so the file is listed as invalid with its problem — escaped).
    std::fs::write(
        &file,
        text.replace(
            "title: Terminals keep the user's PATH order",
            "title: \"x\\e]0;owned\\x07 \\u009b31m\"",
        ),
    )
    .unwrap();
    for args in [
        &["list"][..],
        &["list", "--json"],
        &["validate"],
        &["show", "TASK-000001"],
    ] {
        let out = f.run(&root, args);
        let all = format!("{}{}", stdout(&out), stderr(&out));
        assert!(
            !all.chars()
                .any(|c| c.is_control() && c != '\n' && c != '\t'),
            "{args:?}: {all:?}"
        );
    }
    // A note with a control character is refused.
    std::fs::write(&file, text).unwrap();
    let out = f.run(&root, &["note", "TASK-000001", "a\u{1b}[31m"]);
    assert_eq!(out.status.code(), Some(1));
}

#[test]
fn a_draft_with_owned_fields_creates_nothing() {
    let f = Fixture::new();
    let root = f.project();
    let out = f.run_stdin(&root, &["new", "-"], "---\ntitle: x\nstatus: done\n---\n");
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr(&out).contains("field_not_allowed"),
        "{}",
        stderr(&out)
    );
    assert!(!root.join("workspace").join("tasks").exists());
}

#[test]
fn the_kodare_layout_writes_into_the_projects_kodare_tasks_folder() {
    // TASK-000079 (TASK-000078): with `.kodare` as the AI workspace, `new` and `start` work in `.kodare/tasks/`, take
    // the lock where Kodare keeps it (`.kodare/lock`, only when it is there) and create nothing else.
    let f = Fixture::new();
    let root = f.path().join("p");
    std::fs::create_dir_all(root.join(".kodare")).unwrap();
    std::fs::write(
        root.join(".kodare").join("project.json"),
        format!(r#"{{"version":1,"projectId":"{}"}}"#, uuid::Uuid::new_v4()),
    )
    .unwrap();
    std::fs::write(
        root.join(".kodare").join("settings.json"),
        r#"{"aiWorkspace":{"directory":".kodare"}}"#,
    )
    .unwrap();
    std::fs::write(root.join(".kodare").join("lock"), "").unwrap();
    let before = f.snapshot();
    let out = ok(&f.run_stdin(&root.join(".kodare"), &["new", "-"], DRAFT));
    assert!(out.starts_with("TASK-000001 "), "{out}");
    ok(&f.run(&root, &["start", "TASK-000001"]));
    let tasks = root.join(".kodare").join("tasks");
    assert!(tasks.join("TASK-000001.md").is_file());
    let added: Vec<PathBuf> = f.snapshot().difference(&before).cloned().collect();
    assert!(
        added.iter().all(|p| p.starts_with(&tasks)),
        "only .kodare/tasks/: {added:?}"
    );
    assert!(!root.join(".kodare").join(".kodare").exists());
}

#[test]
fn init_records_the_initialization_status_only_after_kodare_delivered_it() {
    // TASK-000073 (REQ-INIT-06, J9): without Kodare's file the command writes nothing; then it writes the schema's
    // states, `by: cli`; an unknown state is a usage error.
    let f = Fixture::new();
    let root = f.project();
    assert!(ok(&f.run(&root, &["init"])).contains("not delivered"));
    let before = f.snapshot();
    let out = f.run(&root, &["init", "completed"]);
    assert_eq!(out.status.code(), Some(1), "{}", stdout(&out));
    assert!(stderr(&out).contains("start the initialization from Kodare first"));
    assert_eq!(f.snapshot(), before, "nothing created");
    let records = root.join("workspace").join(".kodare");
    std::fs::create_dir_all(&records).unwrap();
    std::fs::write(
        records.join("init-status.json"),
        r#"{"version":1,"state":"running","updatedAt":"2026-11-30T20:00:00Z","by":"kodare"}"#,
    )
    .unwrap();
    assert!(ok(&f.run(&root, &["init"])).starts_with("running  2026-11-30T20:00:00Z  by Kodare"));
    ok(&f.run(&root, &["init", "waiting", "--note", "DEC-000002"]));
    let file: serde_json::Value =
        serde_json::from_slice(&std::fs::read(records.join("init-status.json")).unwrap()).unwrap();
    assert_eq!(file["state"], "waiting");
    assert_eq!(file["by"], "cli");
    assert_eq!(file["note"], "DEC-000002");
    for args in [
        &["init", "done"][..],
        &["init", "--note", "x"],
        &["init", "a", "b"],
    ] {
        assert_eq!(f.run(&root, args).status.code(), Some(2), "{args:?}");
    }
}
