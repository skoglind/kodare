//! The built `kodare-task` in temporary projects: the user's limits, and what an agent can write with it. The rules of
//! the tasks themselves are tested in `kodare-core` (`tasks/ops.rs`).

use std::path::{Path, PathBuf};
use std::process::Output;

use kodare_core::platform::os::canonicalize;
use kodare_testkit::{expect, git, stderr, stdout, Cli};

const DRAFT: &str = "\
---
title: Terminals keep the user's PATH order
labels: [bug]
---

## Description

The PATH order.

## Done when

- [ ] Tests green.
";

const T1: &str = "TASK-000001";
const T2: &str = "TASK-000002";
const T3: &str = "TASK-000003";

/// A project with `tasks` tasks from the draft.
struct Project {
    _tmp: tempfile::TempDir,
    cli: Cli,
    root: PathBuf,
}

impl Project {
    fn new(tasks: usize) -> Project {
        let tmp = tempfile::tempdir().unwrap();
        let folder = canonicalize(tmp.path()).unwrap();
        let cli = Cli::new(env!("CARGO_BIN_EXE_kodare-task"), folder);
        let root = cli.project();
        let p = Project {
            _tmp: tmp,
            cli,
            root,
        };
        for _ in 0..tasks {
            p.new_task();
        }
        p
    }

    fn new_task(&self) -> String {
        stdout(&expect(
            self.cli.run_stdin(&self.root, &["new", "-"], DRAFT),
            0,
        ))
    }

    fn ok(&self, args: &[&str]) -> String {
        stdout(&expect(self.cli.run(&self.root, args), 0))
    }

    /// `why`: in what the agent reads of the refusal.
    fn no(&self, args: &[&str], why: &str) {
        refused(self.cli.run(&self.root, args), why);
    }

    fn file(&self, id: &str) -> PathBuf {
        self.root.join(format!("workspace/tasks/{id}.md"))
    }
}

fn refused(out: Output, why: &str) {
    let out = expect(out, 1);
    assert!(stderr(&out).contains(why), "{why}: {}", stderr(&out));
}

const REORDER: &str = "\"Who may reorder the backlog\"";
const REVIEW: &str = "\"Who may change tasks in review\"";

/// With no Kodare running.
#[test]
fn the_users_settings_decide_what_the_agent_may_do() {
    let p = Project::new(3);
    let config = p.cli.config();
    std::fs::create_dir_all(&config).unwrap();
    let global = |text: &str| std::fs::write(config.join("settings.json"), text).unwrap();
    let own = |text: &str| std::fs::write(p.root.join(".kodare/settings.json"), text).unwrap();
    let top = ["move", T3, "--top"];

    // Off by default, and a project's file alone turns nothing on until the user trusts the project.
    p.no(&top, REORDER);
    own(r#"{ "tasks": { "inProgressPerAgent": 2, "reorderBy": "claude" } }"#);
    p.no(&top, REORDER);
    let id = kodare_core::project::lookup(&p.root).unwrap();
    kodare_core::project_trust::set(&config, &id, &p.root, true).unwrap();
    p.ok(&top);
    p.ok(&["start", T1]);
    p.ok(&["start", T2]);
    p.no(&["start", T3], "per agent is 2");

    // The project's own is stricter than the global, also when the folder is named.
    global(r#"{ "tasks": { "inProgressPerAgent": 5, "reorderBy": "claude" } }"#);
    own(r#"{ "tasks": { "inReviewBy": "user", "reorderBy": "user" } }"#);
    let named = ["--dir", "workspace/tasks"];
    p.no(&top, REORDER);
    p.no(&[&top[..], &named].concat(), REORDER);
    p.ok(&["review", T1, "--summary", "tested"]);
    p.no(&["done", T1], REVIEW);

    // What cannot be used gives the strictest rules, not the wider global ones.
    for broken in [
        r#"{ "tasks": { "reorderBy": "all" } }"#,
        r#"{ "tasks": 1 }"#,
        "{",
    ] {
        own(broken);
        p.no(&[&top[..], &named].concat(), REORDER);
        p.no(&[&["start", T3], &named[..]].concat(), "per agent is 1");
    }
    own("{}");
    for broken in [r#"{ "tasks": { "inReveiwBy": "user" } }"#, "{"] {
        global(broken);
        p.no(&["done", T1], REVIEW);
        p.no(&["done", T1], "strictest rules");
    }
    global("{}");
    p.ok(&["done", T1]);
}

/// With a real worktree, as an agent of Claude Code's gets one.
#[test]
fn each_parallel_agent_has_the_limit_for_itself_by_its_worktree() {
    let p = Project::new(3);
    let git = |args: &[&str]| git(&p.root, args);
    git(&["init", "-q"]);
    git(&["commit", "-q", "--allow-empty", "-m", "first"]);
    let tree = p.root.join(".kodare/worktrees/a-one");
    git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
    let start = |cwd: &Path, id: &str, agent: Option<&str>| {
        let mut args = vec!["start", id];
        args.extend(agent.iter().flat_map(|a| ["--agent", a]));
        let mut command = p.cli.command(cwd, &args);
        command.env("KODARE_PROJECT", &p.root).output().unwrap()
    };
    expect(start(&p.root, T1, None), 0);
    // The folder a command runs in says nothing: this one counts for the main session.
    let main = "in progress for the main session: TASK-000001";
    refused(start(&tree, T2, None), main);
    expect(start(&tree, T2, Some("a-one")), 0);
    let one = "in progress for the agent a-one: TASK-000002";
    refused(start(&p.root, T3, Some("a-one")), one);
    refused(
        start(&p.root, T3, Some("a-two")),
        "no Git worktree of this project",
    );

    // Its own copy of the tasks is not what the user sees.
    let copy = tree.join("workspace/tasks");
    std::fs::create_dir_all(tree.join(".kodare")).unwrap();
    std::fs::create_dir_all(&copy).unwrap();
    std::fs::copy(p.file(T3), copy.join("TASK-000003.md")).unwrap();
    let project = ".kodare/project.json";
    std::fs::copy(p.root.join(project), tree.join(project)).unwrap();
    let theirs = p.root.join("workspace").join("tasks");
    for dir in [&[][..], &["--dir", "workspace/tasks"]] {
        let run = p.cli.run(&tree, &[dir, &["start", T3]].concat());
        refused(run, &format!("Say --dir {}", theirs.display()));
    }

    // Without its worktree the agent's task is the main session's.
    git(&["worktree", "remove", "--force", tree.to_str().unwrap()]);
    p.ok(&["done", T1]);
    p.no(
        &["start", T3],
        "in progress for the main session: TASK-000002",
    );
}

/// Also what an agent types: it goes by the exit code.
#[test]
fn a_task_goes_from_the_draft_to_the_archive_and_only_the_user_deletes_one() {
    let p = Project::new(0);
    let before = p.cli.snapshot();
    expect(p.cli.run(&p.root, &["start", "12"]), 2);
    let draft = "---\ntitle: x\nstatus: done\n---\n";
    expect(p.cli.run_stdin(&p.root, &["new", "-"], draft), 1);
    assert_eq!(p.cli.snapshot(), before);
    assert!(p.new_task().starts_with(T1));
    p.new_task();
    p.ok(&["start", T1]);
    p.ok(&["block", T1, "--reason", "waits"]);
    p.ok(&["unblock", T1]);
    p.ok(&["note", T1, "-5 % faster"]);
    p.ok(&["review", T1, "--summary=tests: green"]);
    p.ok(&["done", T1]);
    let shown = p.ok(&["show", T1]);
    assert!(shown.contains("claude: -5 % faster"), "{shown}");
    p.ok(&["archive", T1]);
    p.no(&["note", T1, "x"], T1);
    assert!(p.ok(&["show", T1]).starts_with("archived (read-only)"));
    p.no(&["delete", T2], "does not delete tasks");
    p.ok(&["delete", T2, "--as", "user"]);
    assert!(p.new_task().starts_with(T3));

    // Nothing but the tasks.
    let after = p.cli.snapshot();
    let mut new = after.difference(&before).map(|(path, _)| path);
    assert!(new.all(|path| path.starts_with(p.root.join("workspace/tasks"))));
}

#[test]
fn what_a_terminal_acts_on_reaches_it_only_escaped() {
    let p = Project::new(1);
    let text = std::fs::read_to_string(p.file(T1)).unwrap();
    let title = "title: \"x\\e]0;owned\\x07 \\u009b31m\"";
    let text = text.replace("title: Terminals keep the user's PATH order", title);
    std::fs::write(p.file(T1), text).unwrap();
    std::fs::write(p.file("TASK-\u{9b}31mX"), "").unwrap();
    for args in [
        &["list"][..],
        &["list", "--json"],
        &["show", T1],
        &["validate"],
    ] {
        let out = p.cli.run(&p.root, args);
        let said = stdout(&out) + &stderr(&out);
        let raw = |c: char| c.is_control() && c != '\n' && c != '\t';
        assert!(said.contains(T1) && !said.contains(raw), "{said:?}");
    }
}
