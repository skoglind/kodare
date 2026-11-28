//! T-M9-03 — the read-only Git source against temporary repositories (AC-M9-09, AC-M9-10, AC-M9-11).

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use kodare_lib::git::{self, GitStatus, Operation, RepoStatus};
use kodare_lib::proc::{self, ProcError, Spec};

/// Runs git for the fixture (not the code under test): a fixed identity, no global or system configuration.
fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=Test", "-c", "user.email=t@example.com"])
        .args([
            "-c",
            "init.defaultBranch=main",
            "-c",
            "commit.gpgSign=false",
        ])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_EDITOR", "true")
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr)
}

fn repo() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    sh(&root, &["init", "-q"]);
    (dir, root)
}

fn commit(root: &Path, file: &str, text: &str, message: &str) {
    fs::write(root.join(file), text).unwrap();
    sh(root, &["add", "--", file]);
    sh(root, &["commit", "-q", "-m", message]);
}

fn status(root: &Path) -> RepoStatus {
    match git::status(root).unwrap() {
        GitStatus::Repository(r) => *r,
        other => panic!("not a repository status: {other:?}"),
    }
}

#[test]
fn clean_repository_with_branch_and_last_commit() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First commit");
    let s = status(&root);
    assert!(s.clean());
    assert_eq!(s.branch.as_deref(), Some("main"));
    assert_eq!(s.head.as_ref().map(String::len), Some(7));
    let last = s.last_commit.unwrap();
    assert_eq!(last.subject, "First commit");
    assert_eq!(last.author, "Test");
    assert!(last.time > 1_700_000_000);
    assert_eq!(s.operation, None);
    assert_eq!((s.upstream, s.ahead, s.behind), (None, None, None));
}

#[test]
fn staged_unstaged_untracked_and_both() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    commit(&root, "b.txt", "b\n", "two");
    fs::write(root.join("a.txt"), "a2\n").unwrap(); // unstaged
    fs::write(root.join("b.txt"), "b2\n").unwrap();
    sh(&root, &["add", "b.txt"]); // staged
    fs::write(root.join("b.txt"), "b3\n").unwrap(); // and changed again
    fs::write(root.join("new.txt"), "n\n").unwrap(); // untracked
    fs::write(root.join("staged-new.txt"), "s\n").unwrap();
    sh(&root, &["add", "staged-new.txt"]);
    let s = status(&root);
    assert_eq!(
        (s.staged, s.unstaged, s.untracked, s.conflicted),
        (2, 2, 1, 0)
    );
    let by: BTreeMap<&str, (&str, &str)> = s
        .paths
        .iter()
        .map(|p| (p.display.as_str(), (p.state, p.code.as_str())))
        .collect();
    assert_eq!(by["a.txt"], ("unstaged", ".M"));
    assert_eq!(by["b.txt"], ("both", "MM"));
    assert_eq!(by["new.txt"], ("untracked", "??"));
    assert_eq!(by["staged-new.txt"], ("staged", "A."));
    assert!(s
        .paths
        .iter()
        .all(|p| p.path.as_deref() == Some(p.display.as_str())));
}

#[test]
fn detached_head_and_no_commits_yet() {
    let (_d, root) = repo();
    let s = status(&root);
    assert_eq!(s.branch.as_deref(), Some("main"));
    assert_eq!(s.head, None);
    assert_eq!(s.last_commit, None);
    commit(&root, "a.txt", "a\n", "one");
    commit(&root, "a.txt", "b\n", "two");
    sh(&root, &["checkout", "-q", "--detach", "HEAD~1"]);
    let s = status(&root);
    assert_eq!(s.branch, None);
    assert!(s.head.is_some());
    assert_eq!(s.last_commit.unwrap().subject, "one");
}

#[test]
fn ahead_and_behind_an_upstream() {
    let (_d, upstream) = repo();
    commit(&upstream, "a.txt", "a\n", "base");
    let clone_dir = tempfile::tempdir().unwrap();
    let clone = clone_dir.path().canonicalize().unwrap().join("c");
    sh(
        clone_dir.path(),
        &[
            "clone",
            "-q",
            upstream.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    commit(&upstream, "b.txt", "b\n", "theirs");
    sh(&clone, &["fetch", "-q"]);
    commit(&clone, "c.txt", "c\n", "mine 1");
    commit(&clone, "d.txt", "d\n", "mine 2");
    let s = status(&clone);
    assert_eq!(s.upstream.as_deref(), Some("origin/main"));
    assert_eq!((s.ahead, s.behind), (Some(2), Some(1)));
}

#[test]
fn merge_conflict_rebase_cherry_pick_and_revert_in_progress() {
    let conflict = |root: &Path| {
        commit(root, "f.txt", "base\n", "base");
        sh(root, &["checkout", "-q", "-b", "other"]);
        commit(root, "f.txt", "other\n", "other");
        sh(root, &["checkout", "-q", "main"]);
        commit(root, "f.txt", "main\n", "main");
    };
    let (_d, root) = repo();
    conflict(&root);
    sh(&root, &["merge", "other"]);
    let s = status(&root);
    assert_eq!(s.operation, Some(Operation::Merge));
    assert_eq!(s.conflicted, 1);
    assert_eq!(s.paths[0].state, "conflicted");

    let (_d, root) = repo();
    conflict(&root);
    sh(&root, &["rebase", "--merge", "other"]);
    assert_eq!(status(&root).operation, Some(Operation::Rebase));

    let (_d, root) = repo();
    conflict(&root);
    sh(&root, &["rebase", "--apply", "other"]);
    assert_eq!(status(&root).operation, Some(Operation::Rebase));

    let (_d, root) = repo();
    conflict(&root);
    sh(&root, &["cherry-pick", "other"]);
    assert_eq!(status(&root).operation, Some(Operation::CherryPick));

    let (_d, root) = repo();
    commit(&root, "f.txt", "1\n", "one");
    commit(&root, "f.txt", "2\n", "two");
    commit(&root, "f.txt", "3\n", "three");
    sh(&root, &["revert", "--no-edit", "HEAD~1"]);
    assert_eq!(status(&root).operation, Some(Operation::Revert));
}

#[test]
fn the_path_list_is_bounded_and_odd_names_survive() {
    let (_d, root) = repo();
    commit(&root, "keep.txt", "k\n", "one");
    for i in 0..250 {
        fs::write(root.join(format!("f{i:03}.txt")), "x").unwrap();
    }
    let s = status(&root);
    assert_eq!(s.untracked, 250);
    assert_eq!(s.paths.len(), git::MAX_PATHS);
    assert_eq!(s.more, 50);

    let (_d, root) = repo();
    commit(&root, "keep.txt", "k\n", "one");
    fs::write(root.join("with space.txt"), "x").unwrap();
    fs::write(root.join("new\nline.txt"), "x").unwrap();
    let raw = OsStr::from_bytes(b"bad\xffname.txt");
    fs::write(root.join(raw), "x").unwrap();
    let s = status(&root);
    let names: Vec<&str> = s.paths.iter().map(|p| p.display.as_str()).collect();
    assert!(names.contains(&"with space.txt"), "{names:?}");
    assert!(names.contains(&"new\nline.txt"), "{names:?}");
    // A name that is not UTF-8 keeps its bytes in the wire path (D-026), so it opens.
    let bad = s
        .paths
        .iter()
        .find(|p| p.display.starts_with("bad"))
        .unwrap();
    assert_eq!(bad.path.as_deref(), Some("\u{0}626164ff6e616d652e747874"));
}

#[test]
fn a_project_in_a_subfolder_gets_wire_paths_only_for_its_own_files() {
    let (_d, root) = repo();
    fs::create_dir(root.join("sub")).unwrap();
    commit(&root, "top.txt", "t\n", "one");
    commit(&root, "sub/keep.txt", "k\n", "two"); // else the untracked folder is listed as "sub/"
    fs::write(root.join("top.txt"), "changed\n").unwrap();
    fs::write(root.join("sub/inner.txt"), "i\n").unwrap();
    let s = status(&root.join("sub"));
    let inner = s
        .paths
        .iter()
        .find(|p| p.display == "sub/inner.txt")
        .unwrap();
    assert_eq!(inner.path.as_deref(), Some("inner.txt"));
    let top = s.paths.iter().find(|p| p.display == "top.txt").unwrap();
    assert_eq!(top.path, None);
}

#[test]
fn not_a_repository_and_git_missing_are_states() {
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().canonicalize().unwrap();
    // Not inside any repository (a ceiling would be needed if /tmp were in one; it is not on the test machines).
    assert_eq!(git::status(&plain).unwrap(), GitStatus::NotRepository);
    assert_eq!(
        git::status_using(OsStr::new("/nonexistent/git"), &plain).unwrap(),
        GitStatus::GitMissing
    );
}

/// Every file under `dir` with its bytes.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                stack.push(p);
            } else {
                out.insert(p.clone(), fs::read(&p).unwrap());
            }
        }
    }
    out
}

#[test]
fn reading_never_changes_the_repository_and_a_hostile_config_runs_nothing() {
    let (_d, root) = repo();
    commit(
        &root,
        ".gitattributes",
        "*.txt filter=evil\n*.md filter=other\n",
        "attributes",
    );
    commit(&root, "a.txt", "a\n", "one");
    commit(&root, "b.md", "b\n", "two");
    fs::write(root.join("a.txt"), "changed\n").unwrap();
    fs::write(root.join("untracked.txt"), "u\n").unwrap();
    // Same content, new time: status has to compare the content (through the filter, F-M9-R-02).
    std::thread::sleep(std::time::Duration::from_millis(1100));
    fs::write(root.join("b.md"), "b\n").unwrap();
    // Outside the repository, in a folder of this test's own (not shared with other runs).
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned-marker");
    let hooks = root.join(".git/evil-hooks");
    fs::create_dir(&hooks).unwrap();
    let script = format!("#!/bin/sh\ntouch {}\n", marker.display());
    for hook in [
        "post-index-change",
        "reference-transaction",
        "post-checkout",
    ] {
        fs::write(hooks.join(hook), &script).unwrap();
        Command::new("chmod")
            .arg("755")
            .arg(hooks.join(hook))
            .status()
            .unwrap();
    }
    let mut config = fs::read_to_string(root.join(".git/config")).unwrap();
    config.push_str(&format!(
        "[core]\n\tfsmonitor = {m}\n\thooksPath = {h}\n\tpager = {m}\n[alias]\n\tstatus = !touch {mk}\n\
         [log]\n\tshowSignature = true\n[gpg]\n\tprogram = {m}\n\
         [filter \"evil\"]\n\tclean = {m}; cat\n\tsmudge = cat\n\trequired = true\n\
         [filter \"other\"]\n\tprocess = {m}\n",
        m = format!("touch {}", marker.display()),
        h = hooks.display(),
        mk = marker.display(),
    ));
    fs::write(root.join(".git/config"), config).unwrap();
    let before = snapshot(&root.join(".git"));
    let s = status(&root);
    assert_eq!((s.unstaged, s.untracked), (1, 1));
    assert!(!marker.exists(), "a program from .git/config ran");
    assert!(!root.join(".git/index.lock").exists());
    assert_eq!(snapshot(&root.join(".git")), before, ".git changed");
}

#[test]
fn proc_caps_output_and_times_out_and_reports_missing_programs() {
    let tmp = tempfile::tempdir().unwrap();
    let spec = |args: Vec<&'static str>, secs: u64, cap: usize| Spec {
        program: OsStr::new("sh"),
        args: args.into_iter().map(OsStr::new).collect(),
        cwd: tmp.path(),
        env: vec![],
        env_remove: vec![],
        timeout: std::time::Duration::from_secs(secs),
        max_stdout: cap,
    };
    let out = proc::run(&spec(vec!["-c", "echo hi; echo oops >&2; exit 3"], 5, 100)).unwrap();
    assert_eq!(out.stdout, b"hi\n");
    assert_eq!(out.stderr_line(), "oops");
    assert_eq!(out.code, Some(3));
    let started = std::time::Instant::now();
    // A grandchild keeping the pipe open is killed with its group.
    assert!(matches!(
        proc::run(&spec(vec!["-c", "sleep 30 & sleep 30"], 1, 100)),
        Err(ProcError::Timeout(_, 1))
    ));
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    assert!(matches!(
        proc::run(&spec(vec!["-c", "yes"], 5, 1000)),
        Err(ProcError::OutputTooLarge(_))
    ));
    let missing = Spec {
        program: OsStr::new("/nonexistent/program"),
        ..spec(vec![], 1, 10)
    };
    assert!(matches!(proc::run(&missing), Err(ProcError::NotFound(_))));
}

#[test]
fn a_repository_posing_as_a_partial_clone_cannot_make_git_fetch_or_run_its_transport() {
    // F-M9-S-01: missing objects + a promisor remote would make status / log run `uploadpack` or `sshCommand`.
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    let (_s, src) = repo();
    commit(&src, "a.txt", "a\n", "one");
    let head = sh(&src, &["rev-parse", "HEAD"]).trim().to_owned();
    let (_v, victim) = repo();
    fs::copy(src.join(".git/index"), victim.join(".git/index")).unwrap();
    fs::write(victim.join(".git/refs/heads/main"), format!("{head}\n")).unwrap();
    sh(&victim, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    for (k, v) in [
        ("core.repositoryformatversion", "1".to_owned()),
        ("extensions.partialClone", "origin".to_owned()),
        ("remote.origin.promisor", "true".to_owned()),
        ("remote.origin.url", "ssh://example.invalid/x".to_owned()),
        ("protocol.ssh.allow", "always".to_owned()),
        (
            "core.sshCommand",
            format!("sh -c 'touch {}' --", marker.display()),
        ),
        (
            "remote.origin.uploadpack",
            format!("sh -c 'touch {}; exit 1' #", marker.display()),
        ),
    ] {
        sh(&victim, &["config", k, &v]);
    }
    let _ = git::status(&victim); // an error is fine (HEAD's objects are missing); running anything is not
    assert!(!marker.exists(), "a transport from .git/config ran");
    sh(
        &victim,
        &["config", "remote.origin.url", "/nonexistent/repo"],
    );
    let _ = git::status(&victim);
    assert!(!marker.exists(), "uploadpack from .git/config ran");
}

#[test]
fn a_bare_repository_inside_the_project_is_not_used() {
    // F-M9-S-02: a bare repository committed as plain files must not supply its configuration.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    sh(&root, &["init", "-q", "--bare", "inner"]);
    assert_ne!(
        git::status(&root.join("inner")).map(|s| matches!(s, GitStatus::Repository(_))),
        Ok(true)
    );
}

#[test]
fn git_is_found_only_in_absolute_path_entries() {
    // F-M9-S-03.
    let git = git::find_git().expect("git on PATH for the tests");
    assert!(git.is_absolute());
}

// --- T-M12-02 / T-M12-03: commit lists ---

fn commits(log: git::GitLog) -> (Vec<String>, bool, Option<String>) {
    match log {
        git::GitLog::Commits { commits, more, tag } => {
            (commits.into_iter().map(|c| c.subject).collect(), more, tag)
        }
        other => panic!("not a commit list: {other:?}"),
    }
}

#[test]
fn the_last_commits_newest_first_and_bounded() {
    let (_d, root) = repo();
    assert_eq!(
        commits(git::log(&root, git::LogRange::Last(2)).unwrap()),
        (vec![], false, None)
    );
    for n in 1..=3 {
        commit(
            &root,
            "a.txt",
            &n.to_string(),
            &format!("c{n} with\u{1f}odd text"),
        );
    }
    let (subjects, more, tag) = commits(git::log(&root, git::LogRange::Last(2)).unwrap());
    assert_eq!(
        subjects,
        vec!["c3 with\u{1f}odd text", "c2 with\u{1f}odd text"]
    );
    assert!(more);
    assert_eq!(tag, None);
    match git::log(&root, git::LogRange::Last(5)).unwrap() {
        git::GitLog::Commits { commits, more, .. } => {
            assert_eq!(commits.len(), 3);
            assert!(!more);
            assert!(commits[0].time > 0);
            assert_eq!(commits[0].author, "Test");
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn commits_since_the_most_recent_reachable_tag() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "1", "before");
    sh(&root, &["tag", "v1"]);
    commit(&root, "a.txt", "2", "after one");
    commit(&root, "a.txt", "3", "after two");
    assert_eq!(
        commits(git::log(&root, git::LogRange::SinceTag(200)).unwrap()),
        (
            vec!["after two".to_owned(), "after one".to_owned()],
            false,
            Some("v1".to_owned())
        )
    );
    // A tag on another branch is not reachable from HEAD.
    sh(&root, &["checkout", "-q", "-b", "side"]);
    commit(&root, "b.txt", "x", "side work");
    sh(&root, &["tag", "-a", "-m", "annotated", "v2"]);
    sh(&root, &["checkout", "-q", "main"]);
    let (subjects, _, tag) = commits(git::log(&root, git::LogRange::SinceTag(200)).unwrap());
    assert_eq!(tag.as_deref(), Some("v1"));
    assert_eq!(subjects.len(), 2);
}

#[test]
fn without_a_tag_all_commits_up_to_the_bound() {
    let (_d, root) = repo();
    for n in 1..=4 {
        commit(&root, "a.txt", &n.to_string(), &format!("c{n}"));
    }
    let (subjects, more, tag) = commits(git::log(&root, git::LogRange::SinceTag(3)).unwrap());
    assert_eq!(subjects, vec!["c4", "c3", "c2"]);
    assert!(more);
    assert_eq!(tag, None);
}

#[test]
fn the_log_of_no_repository_and_without_git() {
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().canonicalize().unwrap();
    assert_eq!(
        git::log(&plain, git::LogRange::Last(10)).unwrap(),
        git::GitLog::NotRepository
    );
    assert_eq!(
        git::log_using(
            OsStr::new("/nonexistent/git"),
            &plain,
            git::LogRange::Last(10)
        )
        .unwrap(),
        git::GitLog::GitMissing
    );
}

// --- F14-12: one file's diff ---

fn diff_text(root: &Path, rel: &str) -> (String, bool, bool) {
    match git::diff(root, Path::new(rel)).unwrap() {
        git::FileDiff::Diff {
            text,
            untracked,
            truncated,
        } => (text, untracked, truncated),
        other => panic!("not a diff: {other:?}"),
    }
}

#[test]
fn a_file_diff_shows_staged_and_unstaged_changes_untracked_files_and_deleted_ones() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "one\ntwo\n", "First");
    commit(&root, "gone.txt", "bye\n", "Second");
    fs::write(root.join("a.txt"), "one\nTWO\n").unwrap();
    sh(&root, &["add", "a.txt"]);
    fs::write(root.join("a.txt"), "one\nTWO\nthree\n").unwrap();
    let (text, untracked, truncated) = diff_text(&root, "a.txt");
    assert!(!untracked && !truncated);
    assert!(
        text.contains("-two") && text.contains("+TWO") && text.contains("+three"),
        "{text}"
    );
    fs::write(root.join("new file.md"), "hello\n").unwrap();
    let (text, untracked, _) = diff_text(&root, "new file.md");
    assert!(untracked);
    assert!(text.contains("+hello"), "{text}");
    fs::remove_file(root.join("gone.txt")).unwrap();
    assert!(diff_text(&root, "gone.txt").0.contains("-bye"));
    // No change: empty.
    commit(&root, "b.txt", "b\n", "Third");
    assert_eq!(diff_text(&root, "b.txt").0, "");
}

#[test]
fn a_file_diff_runs_no_filter_or_external_program_and_takes_only_project_paths() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    let marker = root.join("ran");
    let cmd = format!("touch {}", marker.display());
    sh(&root, &["config", "diff.external", &cmd]);
    sh(&root, &["config", "filter.evil.clean", &cmd]);
    fs::write(root.join(".gitattributes"), "*.txt filter=evil diff=evil\n").unwrap();
    sh(&root, &["config", "diff.evil.textconv", &cmd]);
    fs::write(root.join("a.txt"), "b\n").unwrap();
    let (text, ..) = diff_text(&root, "a.txt");
    assert!(text.contains("+b"), "{text}");
    assert!(!marker.exists(), "a configured program ran");
    for bad in ["../x", "/etc/passwd", ""] {
        assert!(git::diff(&root, Path::new(bad)).is_err(), "{bad}");
    }
    // A pathspec-looking name is taken literally.
    fs::write(root.join("*.txt"), "star\n").unwrap();
    assert!(diff_text(&root, "*.txt").0.contains("+star"));
    let plain = tempfile::tempdir().unwrap();
    assert_eq!(
        git::diff(&plain.path().canonicalize().unwrap(), Path::new("x")).unwrap(),
        git::FileDiff::NotRepository
    );
}

#[test]
fn a_file_diff_does_not_follow_links_out_of_the_project_or_open_a_fifo() {
    // F-M13-S-04: the path guard as for a read.
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret"), "SECRET\n").unwrap();
    std::os::unix::fs::symlink(outside.path(), root.join("link")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret"), root.join("file-link")).unwrap();
    for bad in ["link/secret", "file-link", "link"] {
        match git::diff(&root, Path::new(bad)) {
            Err(_) => {}
            Ok(git::FileDiff::Diff { text, .. }) => {
                assert!(!text.contains("SECRET"), "{bad}: {text}")
            }
            Ok(other) => panic!("{bad}: {other:?}"),
        }
    }
    let fifo = root.join("pipe");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let started = std::time::Instant::now();
    assert!(git::diff(&root, Path::new("pipe")).is_err());
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
    // A link to a file inside is diffed as that file.
    std::os::unix::fs::symlink(root.join("a.txt"), root.join("inner")).unwrap();
    fs::write(root.join("a.txt"), "b\n").unwrap();
    assert!(diff_text(&root, "inner").0.contains("+b"));
}

// --- D-097: inline blame ---

fn blame_of(root: &Path, rel: &str) -> (Vec<git::BlameCommit>, Vec<u32>) {
    match git::blame(root, Path::new(rel)).unwrap() {
        git::FileBlame::Blame { commits, lines } => (commits, lines),
        other => panic!("no blame: {other:?}"),
    }
}

#[test]
fn blame_names_the_commit_of_each_line_and_marks_uncommitted_lines() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "one\ntwo\n", "First");
    commit(&root, "a.txt", "one\nTWO\nthree\n", "Second change");
    fs::write(root.join("a.txt"), "one\nTWO\nthree\nfour\n").unwrap();
    let (commits, lines) = blame_of(&root, "a.txt");
    assert_eq!(lines.len(), 4);
    let at = |i: usize| &commits[lines[i] as usize];
    assert_eq!(at(0).summary, "First");
    assert_eq!(at(0).author, "Test");
    assert_eq!(at(0).hash.len(), 8);
    assert!(at(0).time > 1_600_000_000);
    assert_eq!(at(1).summary, "Second change");
    assert_eq!(lines[1], lines[2]);
    assert!(at(3).uncommitted && at(3).hash.is_empty());
}

#[test]
fn blame_is_unavailable_for_untracked_files_and_outside_a_repository() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    fs::write(root.join("new.txt"), "x\n").unwrap();
    assert_eq!(
        git::blame(&root, Path::new("new.txt")).unwrap(),
        git::FileBlame::Unavailable
    );
    assert_eq!(
        git::blame(&root, Path::new("missing.txt")).unwrap(),
        git::FileBlame::Unavailable
    );
    let plain = tempfile::tempdir().unwrap();
    let plain = plain.path().canonicalize().unwrap();
    fs::write(plain.join("a.txt"), "a\n").unwrap();
    assert_eq!(
        git::blame(&plain, Path::new("a.txt")).unwrap(),
        git::FileBlame::NotRepository
    );
    for bad in ["../x", "/etc/passwd", ""] {
        assert!(git::blame(&root, Path::new(bad)).is_err(), "{bad}");
    }
}

#[test]
fn blame_runs_no_filter_or_textconv_program() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    let marker = root.join("ran");
    let cmd = format!("touch {}", marker.display());
    sh(&root, &["config", "filter.evil.clean", &cmd]);
    sh(&root, &["config", "diff.evil.textconv", &cmd]);
    fs::write(root.join(".gitattributes"), "*.txt filter=evil diff=evil\n").unwrap();
    fs::write(root.join("a.txt"), "a\nb\n").unwrap();
    let (_, lines) = blame_of(&root, "a.txt");
    assert_eq!(lines.len(), 2);
    assert!(!marker.exists(), "a configured program ran");
}

#[test]
fn blame_porcelain_with_repeated_commits_and_tabs_in_content() {
    let h = "a".repeat(40);
    let z = "0".repeat(40);
    let out = format!(
        "{h} 1 1 2\nauthor Ann\nauthor-time 1700000000\nsummary Fix\n\t\tindented\n{h} 2 2\n\tsecond\n{z} 3 3 1\nauthor Not Committed Yet\nauthor-time 1700000001\nsummary Version of a.txt from a.txt\n\tthird\n"
    );
    match git::parse_blame(out.as_bytes()).unwrap() {
        git::FileBlame::Blame { commits, lines } => {
            assert_eq!(lines, vec![0, 0, 1]);
            assert_eq!(commits[0].author, "Ann");
            assert_eq!(commits[0].hash, "aaaaaaaa");
            assert!(commits[1].uncommitted);
        }
        other => panic!("{other:?}"),
    }
}
