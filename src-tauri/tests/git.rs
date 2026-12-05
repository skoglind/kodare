//! T-M9-03 — the read-only Git source against temporary repositories (AC-M9-09, AC-M9-10, AC-M9-11).

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use kodare_core::platform::os::Canonical;
use kodare_lib::git::{self, DiffScope, GitStatus, Operation, RepoStatus};
use kodare_lib::proc::{self, ProcError, Spec};

mod support;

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

/// `p` as a shell command that Git runs reads it: as it is on Unix; on Windows with `/` (Git for Windows runs such a
/// command through its `sh`, where an unquoted `\` is an escape, and it takes `C:/…` as the same path).
fn sh_path(p: &Path) -> String {
    let shown = p.display().to_string();
    if cfg!(windows) {
        shown.replace('\\', "/")
    } else {
        shown
    }
}

fn repo() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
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
    let clone = clone_dir.path().canonical().unwrap().join("c");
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
    // A newline and bytes that are not UTF-8 in a name: Unix only (Windows refuses control characters in names, and
    // its names are UTF-16).
    #[cfg(unix)]
    fs::write(root.join("new\nline.txt"), "x").unwrap();
    // APFS (macOS) refuses a name that is not UTF-8 (TASK-000023): that part is checked where it can exist.
    #[cfg(unix)]
    let non_utf8 = match fs::write(root.join(OsStr::from_bytes(b"bad\xffname.txt")), "x") {
        Err(e) if e.raw_os_error() == Some(libc::EILSEQ) => false,
        r => r.map(|()| true).unwrap(),
    };
    #[cfg(windows)]
    let non_utf8 = false;
    let s = status(&root);
    let names: Vec<&str> = s.paths.iter().map(|p| p.display.as_str()).collect();
    assert!(names.contains(&"with space.txt"), "{names:?}");
    #[cfg(unix)]
    assert!(names.contains(&"new\nline.txt"), "{names:?}");
    // A name that is not UTF-8 keeps its bytes in the wire path (D-026), so it opens.
    if non_utf8 {
        let bad = s
            .paths
            .iter()
            .find(|p| p.display.starts_with("bad"))
            .unwrap();
        assert_eq!(bad.path.as_deref(), Some("\u{0}626164ff6e616d652e747874"));
    }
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
    let plain = dir.path().canonical().unwrap();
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
    let script = format!("#!/bin/sh\ntouch {}\n", sh_path(&marker));
    for hook in [
        "post-index-change",
        "reference-transaction",
        "post-checkout",
    ] {
        // Runnable at once: a hook that is "Text file busy" would not run either, and prove nothing (Unix; Windows
        // has no such race, and Git for Windows runs a hook through its `sh` whatever its mode).
        #[cfg(unix)]
        support::write_program(&hooks.join(hook), &script);
        #[cfg(windows)]
        fs::write(hooks.join(hook), &script).unwrap();
    }
    let mut config = fs::read_to_string(root.join(".git/config")).unwrap();
    config.push_str(&format!(
        "[core]\n\tfsmonitor = {m}\n\thooksPath = {h}\n\tpager = {m}\n[alias]\n\tstatus = !touch {mk}\n\
         [log]\n\tshowSignature = true\n[gpg]\n\tprogram = {m}\n\
         [filter \"evil\"]\n\tclean = {m}; cat\n\tsmudge = cat\n\trequired = true\n\
         [filter \"other\"]\n\tprocess = {m}\n",
        m = format!("touch {}", sh_path(&marker)),
        h = sh_path(&hooks),
        mk = sh_path(&marker),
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

/// A repository posing as a partial clone (F-M9-S-01): HEAD's objects are missing, and the promisor remote's transport
/// (`sshCommand`, `uploadpack`) touches `marker`; the repository allows ssh itself (`protocol.ssh.allow=always`).
fn posing_partial_clone(marker: &Path) -> (tempfile::TempDir, PathBuf) {
    let (_s, src) = repo();
    commit(&src, "a.txt", "a\n", "one");
    let head = sh(&src, &["rev-parse", "HEAD"]).trim().to_owned();
    let (v, victim) = repo();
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
            format!("sh -c 'touch {}' --", sh_path(marker)),
        ),
        (
            "remote.origin.uploadpack",
            format!("sh -c 'touch {}; exit 1' #", sh_path(marker)),
        ),
    ] {
        sh(&victim, &["config", k, &v]);
    }
    (v, victim)
}

#[test]
fn a_repository_posing_as_a_partial_clone_cannot_make_git_fetch_or_run_its_transport() {
    // F-M9-S-01: missing objects + a promisor remote would make status / log run `uploadpack` or `sshCommand`.
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    let (_v, victim) = posing_partial_clone(&marker);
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
fn no_transport_runs_even_where_the_repository_allows_its_protocol() {
    // T-INV-09: the repository's `protocol.ssh.allow=always` beats `-c protocol.allow=never`, so without
    // `--no-lazy-fetch` the lazy fetch runs its `sshCommand`. Kodare's environment (`GIT_ALLOW_PROTOCOL`) is a second
    // barrier that holds by itself.
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    let (_v, victim) = posing_partial_clone(&marker);
    let ran = |env: Vec<(&str, &str)>| {
        let _ = fs::remove_file(&marker);
        let mut env = env;
        env.extend([
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
        ]);
        let args = [
            "-c",
            "protocol.allow=never",
            "log",
            "-1",
            "--format=%h",
            "HEAD",
            "--",
        ];
        let _ = proc::run(&Spec {
            program: OsStr::new("git"),
            args: args.iter().map(OsStr::new).collect(),
            cwd: &victim,
            env,
            env_remove: vec!["GIT_*"],
            timeout: std::time::Duration::from_secs(10),
            max_stdout: 1 << 20,
        });
        marker.exists()
    };
    // The setup is live: without Kodare's environment the repository's transport runs.
    assert!(ran(vec![]), "the control did not run the transport");
    let without_lazy_fetch_off: Vec<(&str, &str)> = git::ENV
        .iter()
        .copied()
        .filter(|(k, _)| *k != "GIT_NO_LAZY_FETCH")
        .collect();
    assert!(
        !ran(without_lazy_fetch_off),
        "a transport ran despite GIT_ALLOW_PROTOCOL"
    );
}

#[test]
fn a_bare_repository_inside_the_project_is_not_used() {
    // F-M9-S-02: a bare repository committed as plain files must not supply its configuration.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    sh(&root, &["init", "-q", "--bare", "inner"]);
    assert_ne!(
        git::status(&root.join("inner")).map(|s| matches!(s, GitStatus::Repository(_))),
        Ok(true)
    );
}

// --- T-INV-14 (WA-01, DEC-000014): a Git older than 2.45 ---

/// A stand-in for an old Git: `--version` names `version`, `--no-lazy-fetch` is refused as a Git before 2.45 refuses
/// it, and everything else runs the real Git without the protections an old one lacks (`GIT_NO_LAZY_FETCH` unset,
/// `safe.bareRepository` as if unknown).
#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
fn old_git(version: &str) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("git");
    let real = git::find_git().expect("git on PATH for the tests");
    let script = format!(
        "#!/bin/sh\n\
         if [ \"$1\" = --version ]; then echo 'git version {version}'; exit 0; fi\n\
         for a in \"$@\"; do\n\
         \tshift\n\
         \tcase \"$a\" in\n\
         \t--no-lazy-fetch) echo 'unknown option: --no-lazy-fetch' >&2; exit 129 ;;\n\
         \tsafe.bareRepository=*) a=safe.bareRepository=all ;;\n\
         \tesac\n\
         \tset -- \"$@\" \"$a\"\n\
         done\n\
         unset GIT_NO_LAZY_FETCH\n\
         exec '{}' \"$@\"\n",
        real.display()
    );
    support::write_program(&path, &script);
    (dir, path)
}

#[test]
fn the_git_version_is_read_from_its_version_line_and_picks_the_flags() {
    use git::GitVersion as V;
    for (text, want) in [
        ("git version 2.34.1\n", Some(V(2, 34, 1))),
        ("git version 2.39.5", Some(V(2, 39, 5))),
        ("git version 2.45.0.rc1", Some(V(2, 45, 0))),
        ("git version 2.39.3 (Apple Git-146)", Some(V(2, 39, 3))),
        ("git version 2.47.1.windows.1", Some(V(2, 47, 1))),
        ("git version 2.45", Some(V(2, 45, 0))),
        ("git version x.y", None),
        ("hub version 2.14.2", None),
        ("", None),
    ] {
        assert_eq!(git::parse_version(text), want, "{text:?}");
    }
    let lazy = |v: Option<V>| git::safe_flags(v).contains(&"--no-lazy-fetch");
    assert!(lazy(Some(V(2, 45, 0))) && lazy(Some(V(2, 56, 1))));
    assert!(!lazy(Some(V(2, 44, 9))) && !lazy(Some(V(2, 34, 1))) && !lazy(None));
    // Every other protection is there for any version.
    for v in [None, Some(V(2, 34, 1))] {
        let flags = git::safe_flags(v);
        for f in [
            "protocol.allow=never",
            "safe.bareRepository=explicit",
            "core.hooksPath=/dev/null",
        ] {
            assert!(flags.contains(&f), "{f} for {v:?}");
        }
    }
}

#[test]
fn the_old_git_check_by_version() {
    use git::GitVersion as V;
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    let real = git::find_git().unwrap();
    let run = |args: &[&OsStr]| {
        proc::run(&Spec {
            program: real.as_os_str(),
            args: args.to_vec(),
            cwd: &root,
            env: vec![],
            env_remove: vec!["GIT_*"],
            timeout: std::time::Duration::from_secs(5),
            max_stdout: 1 << 20,
        })
    };
    let never = |_: &[&OsStr]| -> Result<proc::Output, ProcError> { panic!("git ran") };
    let check = |v, objects| git::old_git_check(v, &root, objects, run);
    assert_eq!(
        git::old_git_check(Some(V(2, 20, 1)), &root, true, never)
            .unwrap_err()
            .0,
        "Git 2.25.0 or newer is needed, found 2.20.1"
    );
    assert_eq!(check(Some(V(2, 34, 1)), true), Ok(()));
    assert_eq!(check(None, true), Ok(()));
    assert_eq!(
        git::old_git_check(Some(V(2, 45, 0)), &root, true, never),
        Ok(())
    );
    // A promisor remote (any of the keys) makes it a partial clone for an older Git.
    for key in [
        "extensions.partialClone",
        "remote.origin.promisor",
        "remote.Up.partialCloneFilter",
    ] {
        sh(&root, &["config", key, "true"]);
        for v in [Some(V(2, 34, 1)), Some(V(2, 44, 0)), None] {
            let e = check(v, true).unwrap_err().0;
            assert!(e.contains("partial clone") && e.contains("2.45.0"), "{e}");
        }
        // Reading the configuration alone fetches nothing; a new Git needs no check.
        assert_eq!(check(Some(V(2, 34, 1)), false), Ok(()));
        assert_eq!(
            git::old_git_check(Some(V(2, 45, 0)), &root, true, never),
            Ok(())
        );
        sh(&root, &["config", "--unset", key]);
    }
    assert_eq!(check(Some(V(2, 34, 1)), true), Ok(()));
}

#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
#[test]
fn an_old_git_reads_a_repository_without_the_flag_it_lacks() {
    let (_g, old) = old_git("2.34.1");
    let (_d, root) = repo();
    commit(&root, "a.txt", "one\n", "First");
    fs::write(root.join("a.txt"), "two\n").unwrap();
    match git::status_using(old.as_os_str(), &root).unwrap() {
        GitStatus::Repository(s) => {
            assert_eq!(s.branch.as_deref(), Some("main"));
            assert_eq!(s.unstaged, 1);
            assert_eq!(s.last_commit.unwrap().subject, "First");
        }
        other => panic!("{other:?}"),
    }
    let log = git::log_using(old.as_os_str(), &root, git::LogRange::Last(5)).unwrap();
    assert_eq!(commits(log).0, ["First"]);
    match git::diff_using(old.as_os_str(), &root, Path::new("a.txt"), DiffScope::All).unwrap() {
        git::FileDiff::Diff { text, .. } => assert!(text.contains("+two")),
        other => panic!("{other:?}"),
    }
    assert!(matches!(
        git::blame_using(old.as_os_str(), &root, Path::new("a.txt")).unwrap(),
        git::FileBlame::Blame { .. }
    ));
    let plain = tempfile::tempdir().unwrap();
    assert_eq!(
        git::status_using(old.as_os_str(), &plain.path().canonical().unwrap()).unwrap(),
        GitStatus::NotRepository
    );
}

#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
#[test]
fn an_old_git_refuses_a_partial_clone_and_runs_no_transport() {
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    let (_v, victim) = posing_partial_clone(&marker);
    fs::write(victim.join("a.txt"), "a\n").unwrap();
    let (_g, old) = old_git("2.39.5");
    let e = git::status_using(old.as_os_str(), &victim).unwrap_err().0;
    assert!(e.contains("partial clone") && e.contains("2.39.5"), "{e}");
    assert!(git::log_using(old.as_os_str(), &victim, git::LogRange::Last(5)).is_err());
    assert!(git::diff_using(old.as_os_str(), &victim, Path::new("a.txt"), DiffScope::All).is_err());
    assert!(git::blame_using(old.as_os_str(), &victim, Path::new("a.txt")).is_err());
    assert!(!marker.exists(), "a transport from .git/config ran");
    // The stand-in is a real threat: without the check, its `log` fetches and runs the configured transport.
    let _ = Command::new(&old)
        .args(["-c", "protocol.allow=never", "log", "-1"])
        .current_dir(&victim)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(marker.exists(), "the stand-in did not fetch");
}

#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
#[test]
fn an_old_git_refuses_a_bare_repository_found_by_discovery() {
    // F-M9-S-02 for a Git without `safe.bareRepository` (before 2.38).
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    sh(&root, &["init", "-q", "--bare", "inner"]);
    let inner = root.join("inner");
    assert_eq!(git::implicit_bare_repository(&inner), Some(inner.clone()));
    assert_eq!(
        git::implicit_bare_repository(&inner.join("refs/heads")),
        Some(inner.clone())
    );
    let (_g, old) = old_git("2.37.9");
    let e = git::status_using(old.as_os_str(), &inner).unwrap_err().0;
    assert!(
        e.contains("bare Git repository") && e.contains("2.37.9"),
        "{e}"
    );
    // A work tree, its `.git` folder and a worktree's `.git` file are not bare.
    let (_d, repo_root) = repo();
    commit(&repo_root, "a.txt", "a\n", "one");
    assert_eq!(git::implicit_bare_repository(&repo_root), None);
    assert_eq!(
        git::implicit_bare_repository(&repo_root.join(".git/refs")),
        None
    );
    let wt = repo_root.join("wt");
    sh(&repo_root, &["worktree", "add", "-q", "wt"]);
    assert!(wt.join(".git").is_file());
    assert_eq!(git::implicit_bare_repository(&wt), None);
    assert!(matches!(
        git::status_using(old.as_os_str(), &wt).unwrap(),
        GitStatus::Repository(_)
    ));
}

#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
#[test]
fn too_old_a_git_gets_one_message_everywhere() {
    let (_g, old) = old_git("2.20.1");
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    let want = "Git 2.25.0 or newer is needed, found 2.20.1";
    let p = old.as_os_str();
    assert_eq!(git::status_using(p, &root).unwrap_err().0, want);
    assert_eq!(
        git::log_using(p, &root, git::LogRange::SinceTag(5))
            .unwrap_err()
            .0,
        want
    );
    assert_eq!(
        git::diff_using(p, &root, Path::new("a.txt"), DiffScope::All)
            .unwrap_err()
            .0,
        want
    );
    assert_eq!(
        git::blame_using(p, &root, Path::new("a.txt"))
            .unwrap_err()
            .0,
        want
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
    let plain = dir.path().canonical().unwrap();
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

// --- T-INV-44: release ranges, tags and one commit ---

/// A commit dated `epoch` (author and committer), so tag order does not depend on the clock.
fn commit_at(root: &Path, file: &str, text: &str, message: &str, epoch: i64) {
    fs::write(root.join(file), text).unwrap();
    sh(root, &["add", "--", file]);
    let date = format!("@{epoch} +0000");
    let out = Command::new("git")
        .args(["-c", "user.name=Test", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgSign=false", "commit", "-q", "-m", message])
        .current_dir(root)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_DATE", &date)
        .env("GIT_COMMITTER_DATE", &date)
        .output()
        .unwrap();
    assert!(out.status.success(), "{out:?}");
}

#[test]
fn a_release_lists_its_commits_since_the_tag_before_it() {
    let (_d, root) = repo();
    commit_at(&root, "a.txt", "1", "first", 1_700_000_000);
    sh(&root, &["tag", "v1"]);
    commit_at(&root, "a.txt", "2", "second", 1_700_000_100);
    commit_at(&root, "a.txt", "3", "third", 1_700_000_200);
    sh(&root, &["tag", "-a", "-m", "release two", "v2"]);
    commit_at(&root, "a.txt", "4", "fourth", 1_700_000_300);
    // A tag on another branch is neither a release of HEAD nor offered.
    sh(&root, &["checkout", "-q", "-b", "side"]);
    commit_at(&root, "b.txt", "x", "side work", 1_700_000_400);
    sh(&root, &["tag", "side-tag"]);
    sh(&root, &["checkout", "-q", "main"]);

    let release = |t: &str| git::log(&root, git::LogRange::Release(t, 200));
    assert_eq!(
        commits(git::log(&root, git::LogRange::SinceTag(200)).unwrap()),
        (vec!["fourth".to_owned()], false, Some("v2".to_owned()))
    );
    assert_eq!(
        commits(release("v2").unwrap()),
        (
            vec!["third".to_owned(), "second".to_owned()],
            false,
            Some("v1".to_owned())
        )
    );
    // The first release: its whole history.
    assert_eq!(
        commits(release("v1").unwrap()),
        (vec!["first".to_owned()], false, None)
    );
    // Bounded as the other ranges are.
    assert_eq!(
        commits(git::log(&root, git::LogRange::Release("v2", 1)).unwrap()),
        (vec!["third".to_owned()], true, Some("v1".to_owned()))
    );
    // A tag that is gone, or a name Git would read as an expression, is an error.
    assert!(release("v9").unwrap_err().0.contains("v9 was not found"));
    assert!(release("v2^").is_err());
    assert!(release("--all").is_err());

    let tags: Vec<String> = git::tags(&root, 10)
        .unwrap()
        .into_iter()
        .map(|t| t.name)
        .collect();
    assert_eq!(tags, vec!["v2", "v1"]);
    let first = git::tags(&root, 1).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].name, "v2");
    assert!(first[0].time > 1_700_000_000);

    // The Changelog's view of a release names it and offers the tags.
    let v = kodare_lib::changelog::view(&root, Some("v2"), Some("o/n".into())).unwrap();
    assert_eq!(v.release.as_deref(), Some("v2"));
    assert_eq!(v.tags.len(), 2);
    assert_eq!(v.github.as_deref(), Some("o/n"));
    assert!(kodare_lib::changelog::view(&root, Some("gone"), None).is_err());
}

#[test]
fn no_tags_before_the_first_commit_or_without_a_repository() {
    let (_d, root) = repo();
    assert_eq!(git::tags(&root, 10).unwrap(), vec![]);
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().canonical().unwrap();
    assert_eq!(git::tags(&plain, 10).unwrap(), vec![]);
    assert_eq!(
        git::tags_using(OsStr::new("/nonexistent/git"), &plain, 10).unwrap(),
        vec![]
    );
}

#[test]
fn tag_names_kodare_passes_to_git() {
    for ok in ["v1", "v26.4.0373", "release/2026-11", "a-b_c+d"] {
        assert!(git::usable_tag(ok), "{ok}");
    }
    for bad in [
        "", "-x", ".x", "/x", "x/", "x.", "x.lock", "a..b", "a@{1}", "a//b", "@", "a b", "a\tb",
        "a^", "a~1", "a:b", "a?", "a*", "a[", "a\\b",
    ] {
        assert!(!git::usable_tag(bad), "{bad:?}");
    }
    assert!(!git::usable_tag(&"x".repeat(256)));
    let parsed = git::parse_tags(
        b"refs/tags/v2\x001700000100\nrefs/tags/bad^\x001\nrefs/heads/main\x001\nrefs/tags/v1\x00x\n",
    );
    assert_eq!(
        parsed,
        vec![
            git::Tag {
                name: "v2".into(),
                time: 1_700_000_100
            },
            git::Tag {
                name: "v1".into(),
                time: 0
            },
        ]
    );
}

#[test]
fn a_commit_names_its_message_and_files_with_the_project_paths() {
    let (_d, root) = repo();
    fs::create_dir_all(root.join("sub")).unwrap();
    commit(&root, "a.txt", "a\n", "first");
    commit(&root, "sub/b.txt", "b\nb\nb\nb\n", "second");
    let first = sh(&root, &["rev-list", "--max-parents=0", "HEAD"])
        .trim()
        .to_owned();
    sh(&root, &["mv", "sub/b.txt", "sub/c.txt"]);
    fs::write(root.join("a.txt"), "a2\n").unwrap();
    sh(&root, &["add", "a.txt"]);
    sh(
        &root,
        &["commit", "-q", "-m", "Move b\n\nThe body says why."],
    );
    let head = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let project = root.join("sub");

    match git::commit(&project, &head[..7]).unwrap() {
        git::CommitDetail::Commit(info) => {
            assert_eq!(info.hash, head);
            assert_eq!(info.message, "Move b\n\nThe body says why.");
            assert!(!info.more);
            // T-INV-36: author, time, parents (the committer is the author here).
            assert_eq!(
                (info.author.as_str(), info.email.as_str()),
                ("Test", "t@example.com")
            );
            assert!(info.time > 0 && info.commit_time > 0);
            assert_eq!(info.committer, None);
            assert_eq!(
                info.parents,
                vec![sh(&root, &["rev-parse", "HEAD^"]).trim().to_owned()]
            );
            assert_eq!(info.github, None);
            assert_eq!(
                info.files,
                vec![
                    // Outside the project (sub/): shown, not openable.
                    git::CommitFile {
                        code: "M".into(),
                        display: "a.txt".into(),
                        path: None,
                        from: None,
                        repo_path: "a.txt".into(),
                        repo_from: None,
                    },
                    git::CommitFile {
                        code: "R".into(),
                        display: "sub/c.txt".into(),
                        path: Some("c.txt".into()),
                        from: Some("sub/b.txt".into()),
                        repo_path: "sub/c.txt".into(),
                        repo_from: Some("sub/b.txt".into()),
                    },
                ]
            );
        }
        other => panic!("{other:?}"),
    }
    // The root commit: its files against nothing, no parent.
    match git::commit(&root, &first).unwrap() {
        git::CommitDetail::Commit(info) => {
            let git::CommitInfo {
                files,
                message,
                parents,
                ..
            } = *info;
            assert!(parents.is_empty());
            assert_eq!(message, "first");
            assert_eq!(files.len(), 1);
            assert_eq!(
                (files[0].code.as_str(), files[0].path.as_deref()),
                ("A", Some("a.txt"))
            );
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        git::commit(&root, "deadbeefdeadbeef").unwrap(),
        git::CommitDetail::NotFound
    );
    assert!(git::commit(&root, "HEAD").is_err());
    assert!(git::commit(&root, "--all").is_err());
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().canonical().unwrap();
    assert_eq!(
        git::commit(&plain, "abcd").unwrap(),
        git::CommitDetail::NotRepository
    );
    assert_eq!(
        git::commit_using(OsStr::new("/nonexistent/git"), &plain, "abcd").unwrap(),
        git::CommitDetail::GitMissing
    );
}

#[test]
fn name_status_output_is_parsed_with_renames_and_copies() {
    let files = git::parse_name_status(
        b"M\0p/a.txt\0R087\0p/old\0p/new\0C100\0x\0p/copy\0D\0q/gone\0",
        Path::new("p"),
    );
    let got: Vec<(&str, &str, Option<&str>, Option<&str>)> = files
        .iter()
        .map(|f| {
            (
                f.code.as_str(),
                f.display.as_str(),
                f.path.as_deref(),
                f.from.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        got,
        vec![
            ("M", "p/a.txt", Some("a.txt"), None),
            ("R", "p/new", Some("new"), Some("p/old")),
            ("C", "p/copy", Some("copy"), Some("x")),
            ("D", "q/gone", None, None),
        ]
    );
}

// --- T-INV-36: the commit document, a file's or folder's history, unpushed commits and stashes ---

fn commit_diff_text(root: &Path, hash: &str, file: &str, from: Option<&str>) -> String {
    match git::commit_diff(root, hash, Path::new(file), from.map(Path::new)).unwrap() {
        git::CommitDiff::Diff { text, truncated } => {
            assert!(!truncated);
            text
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_commit_shows_each_files_change_against_its_first_parent() {
    let (_d, root) = repo();
    fs::create_dir_all(root.join("sub")).unwrap();
    commit(&root, "top.txt", "top\n", "first");
    let first = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    commit(&root, "sub/x.txt", "a\nb\nc\nd\ne\n", "second");
    sh(&root, &["mv", "sub/x.txt", "sub/y.txt"]);
    fs::write(root.join("sub/y.txt"), "a\nb\nC\nd\ne\n").unwrap();
    fs::write(root.join("top.txt"), "top 2\n").unwrap();
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "third"]);
    let head = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let project = root.join("sub");

    // A rename with its origin: one change, from the project in a subfolder too (paths are the repository's).
    let text = commit_diff_text(&project, &head[..8], "sub/y.txt", Some("sub/x.txt"));
    assert!(text.contains("rename from sub/x.txt"), "{text}");
    assert!(text.contains("-c\n+C\n"), "{text}");
    // A file outside the project is still a file of the commit.
    let text = commit_diff_text(&project, &head, "top.txt", None);
    assert!(text.contains("-top\n+top 2\n"), "{text}");
    // A file the commit did not change: nothing.
    assert_eq!(commit_diff_text(&root, &head, "nothing.txt", None), "");
    // The root commit: against nothing.
    let text = commit_diff_text(&root, &first, "top.txt", None);
    assert!(
        text.contains("new file mode") && text.contains("+top\n"),
        "{text}"
    );
    // A name that looks like a pathspec is taken literally (Unix: `*` cannot be in a Windows file name).
    #[cfg(unix)]
    {
        commit(&root, "*.txt", "star\n", "star");
        let star = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
        let text = commit_diff_text(&root, &star, "*.txt", None);
        assert!(text.contains("+star") && !text.contains("top"), "{text}");
    }

    assert_eq!(
        git::commit_diff(&root, "deadbeefdeadbeef", Path::new("a"), None).unwrap(),
        git::CommitDiff::NotFound
    );
    for bad in ["../x", "/etc/passwd", "", "a/../b", "./a"] {
        assert!(
            git::commit_diff(&root, &head, Path::new(bad), None).is_err(),
            "{bad}"
        );
        assert!(
            git::commit_diff(&root, &head, Path::new("a"), Some(Path::new(bad))).is_err(),
            "from {bad}"
        );
    }
    for bad in ["HEAD", "--all", "abc", "main"] {
        assert!(
            git::commit_diff(&root, bad, Path::new("a"), None).is_err(),
            "{bad}"
        );
    }
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().canonical().unwrap();
    assert_eq!(
        git::commit_diff(&plain, "abcd", Path::new("a"), None).unwrap(),
        git::CommitDiff::NotRepository
    );
    assert_eq!(
        git::commit_diff_using(
            OsStr::new("/nonexistent/git"),
            &plain,
            "abcd",
            Path::new("a"),
            None
        )
        .unwrap(),
        git::CommitDiff::GitMissing
    );
}

#[test]
fn a_commit_names_a_committer_who_is_not_the_author() {
    let (_d, root) = repo();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    sh(&root, &["add", "a.txt"]);
    sh(
        &root,
        &[
            "-c",
            "user.name=Committer",
            "-c",
            "user.email=c@example.com",
            "commit",
            "-q",
            "--author=Writer <w@example.com>",
            "-m",
            "by two",
        ],
    );
    let head = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    match git::commit(&root, &head).unwrap() {
        git::CommitDetail::Commit(info) => {
            assert_eq!(
                (info.author.as_str(), info.email.as_str()),
                ("Writer", "w@example.com")
            );
            assert_eq!(info.committer.as_deref(), Some("Committer <c@example.com>"));
        }
        other => panic!("{other:?}"),
    }
}

fn history_of(root: &Path, rel: &str) -> Vec<String> {
    commits(git::history(root, Path::new(rel)).unwrap()).0
}

#[test]
fn a_files_history_follows_renames_and_a_folders_lists_its_commits() {
    let (_d, root) = repo();
    fs::create_dir_all(root.join("src")).unwrap();
    commit(&root, "src/a.txt", "a\nb\nc\nd\ne\n", "add a");
    commit(&root, "other.txt", "o\n", "other");
    sh(&root, &["mv", "src/a.txt", "src/b.txt"]);
    sh(&root, &["commit", "-q", "-m", "rename a to b"]);
    commit(&root, "src/b.txt", "a\nb\nc\nd\nE\n", "change b");
    // A file: its commits, newest first, past its rename.
    assert_eq!(
        history_of(&root, "src/b.txt"),
        vec!["change b", "rename a to b", "add a"]
    );
    // A folder, and the project folder.
    assert_eq!(
        history_of(&root, "src"),
        vec!["change b", "rename a to b", "add a"]
    );
    assert_eq!(
        history_of(&root, ""),
        vec!["change b", "rename a to b", "other", "add a"]
    );
    // A deleted path still has its history.
    assert_eq!(
        history_of(&root, "src/a.txt"),
        vec!["rename a to b", "add a"]
    );
    // A project in a subfolder: paths are the project's.
    assert_eq!(history_of(&root.join("src"), "b.txt").len(), 3);
    assert_eq!(history_of(&root.join("src"), "").len(), 3);
    // A name that looks like a pathspec is taken literally (Unix: `*` cannot be in a Windows file name).
    #[cfg(unix)]
    {
        commit(&root, "*.txt", "star\n", "star");
        assert_eq!(history_of(&root, "*.txt"), vec!["star"]);
    }

    // Only paths in the project.
    for bad in ["../x", "/etc", "a/../b"] {
        assert!(git::history(&root, Path::new(bad)).is_err(), "{bad}");
    }
    let outside = tempfile::tempdir().unwrap();
    kodare_core::platform::os::symlink(outside.path(), root.join("out")).unwrap();
    assert!(git::history(&root, Path::new("out")).is_err());
    // Before the first commit, outside a repository, without Git.
    let (_e, empty) = repo();
    assert_eq!(history_of(&empty, ""), Vec::<String>::new());
    let dir = tempfile::tempdir().unwrap();
    let plain = dir.path().canonical().unwrap();
    assert_eq!(
        git::history(&plain, Path::new("")).unwrap(),
        git::GitLog::NotRepository
    );
    assert_eq!(
        git::history_using(OsStr::new("/nonexistent/git"), &plain, Path::new("")).unwrap(),
        git::GitLog::GitMissing
    );
}

#[test]
fn the_status_lists_the_unpushed_commits_and_the_stashes() {
    let (_d, upstream) = repo();
    commit(&upstream, "a.txt", "a\n", "base");
    let clone_dir = tempfile::tempdir().unwrap();
    let clone = clone_dir.path().canonical().unwrap().join("c");
    sh(
        clone_dir.path(),
        &[
            "clone",
            "-q",
            upstream.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    let s = status(&clone);
    assert_eq!(s.ahead, Some(0));
    assert!(s.unpushed.is_empty() && s.stashes.is_empty() && !s.more_stashes);
    commit(&clone, "c.txt", "c\n", "mine 1");
    commit(&clone, "d.txt", "d\n", "mine 2");
    fs::write(clone.join("a.txt"), "changed\n").unwrap();
    sh(&clone, &["stash", "push", "-q", "-m", "first stash"]);
    fs::write(clone.join("a.txt"), "changed again\n").unwrap();
    sh(&clone, &["stash", "push", "-q"]);
    let s = status(&clone);
    let subjects = |c: &[git::Commit]| c.iter().map(|c| c.subject.clone()).collect::<Vec<_>>();
    assert_eq!(subjects(&s.unpushed), vec!["mine 2", "mine 1"]);
    assert_eq!(s.ahead, Some(2));
    // stash@{0} first, each with its own subject; a stash entry is a commit the commit document can show.
    let stashes = subjects(&s.stashes);
    assert_eq!(stashes.len(), 2);
    assert!(stashes[0].starts_with("WIP on main:"), "{stashes:?}");
    assert_eq!(stashes[1], "On main: first stash");
    assert!(matches!(
        git::commit(&clone, &s.stashes[1].hash).unwrap(),
        git::CommitDetail::Commit(_)
    ));
    // No upstream: nothing is "unpushed".
    let (_e, alone) = repo();
    commit(&alone, "a.txt", "a\n", "a");
    let s = status(&alone);
    assert!(s.unpushed.is_empty() && s.stashes.is_empty());
}

// --- F14-12: one file's diff ---

fn diff_text(root: &Path, rel: &str) -> (String, bool, bool) {
    let (text, untracked, truncated, ..) = scoped(root, rel, DiffScope::All);
    (text, untracked, truncated)
}

/// (text, untracked, truncated, staged, unstaged) of one scope of the file's diff.
fn scoped(root: &Path, rel: &str, scope: DiffScope) -> (String, bool, bool, bool, bool) {
    match git::diff(root, Path::new(rel), scope).unwrap() {
        git::FileDiff::Diff {
            text,
            untracked,
            truncated,
            staged,
            unstaged,
        } => (text, untracked, truncated, staged, unstaged),
        other => panic!("not a diff: {other:?}"),
    }
}

#[test]
fn a_file_diff_separates_staged_and_unstaged_changes() {
    // T-INV-34 (WA-05, DOC-23): "All" is the work tree against HEAD, "Staged" the index against HEAD, "Unstaged" the
    // work tree against the index; the flags say which parts the file has.
    let (_d, root) = repo();
    commit(&root, "a.txt", "one\ntwo\n", "First");
    commit(&root, "b.txt", "b\n", "Second");
    commit(&root, "gone.txt", "bye\n", "Third");
    fs::write(root.join("a.txt"), "one\nTWO\n").unwrap();
    sh(&root, &["add", "a.txt"]);
    fs::write(root.join("a.txt"), "one\nTWO\nthree\n").unwrap();
    let (all, _, _, staged, unstaged) = scoped(&root, "a.txt", DiffScope::All);
    assert!(staged && unstaged);
    assert!(
        all.contains("-two") && all.contains("+TWO") && all.contains("+three"),
        "{all}"
    );
    let (text, ..) = scoped(&root, "a.txt", DiffScope::Staged);
    assert!(
        text.contains("-two") && text.contains("+TWO") && !text.contains("three"),
        "{text}"
    );
    let (text, ..) = scoped(&root, "a.txt", DiffScope::Unstaged);
    assert!(
        text.contains("+three") && !text.contains("-two") && !text.contains("+TWO"),
        "{text}"
    );
    // Only unstaged, only staged.
    fs::write(root.join("b.txt"), "b2\n").unwrap();
    let (_, _, _, staged, unstaged) = scoped(&root, "b.txt", DiffScope::All);
    assert!(!staged && unstaged);
    assert_eq!(scoped(&root, "b.txt", DiffScope::Staged).0, "");
    sh(&root, &["add", "b.txt"]);
    let (_, _, _, staged, unstaged) = scoped(&root, "b.txt", DiffScope::All);
    assert!(staged && !unstaged);
    assert_eq!(scoped(&root, "b.txt", DiffScope::Unstaged).0, "");
    assert!(scoped(&root, "b.txt", DiffScope::Staged).0.contains("+b2"));
    // A file removed with `git rm` is a staged deletion (it was "untracked" and failed before).
    sh(&root, &["rm", "-q", "gone.txt"]);
    let (text, untracked, _, staged, unstaged) = scoped(&root, "gone.txt", DiffScope::All);
    assert!(!untracked && staged && !unstaged);
    assert!(text.contains("-bye"), "{text}");
    assert!(scoped(&root, "gone.txt", DiffScope::Staged)
        .0
        .contains("-bye"));
    // An untracked file is neither, and shows whole whatever the scope.
    fs::write(root.join("new.txt"), "hello\n").unwrap();
    let (text, untracked, _, staged, unstaged) = scoped(&root, "new.txt", DiffScope::Staged);
    assert!(untracked && !staged && !unstaged);
    assert!(text.contains("+hello"), "{text}");
    // A staged move: "Staged" is the rename, "Unstaged" the later edit alone.
    commit(&root, "m.txt", "1\n2\n3\n4\n", "Fourth");
    sh(&root, &["mv", "m.txt", "moved.txt"]);
    fs::write(root.join("moved.txt"), "1\n2\n3\nFOUR\n").unwrap();
    let (text, _, _, staged, unstaged) = scoped(&root, "moved.txt", DiffScope::Staged);
    assert!(staged && unstaged);
    assert!(
        text.contains("rename from m.txt") && !text.contains("FOUR"),
        "{text}"
    );
    let (text, ..) = scoped(&root, "moved.txt", DiffScope::Unstaged);
    assert!(
        !text.contains("rename") && text.contains("-4") && text.contains("+FOUR"),
        "{text}"
    );
}

#[test]
fn before_the_first_commit_staged_and_unstaged_still_separate() {
    let (_d, root) = repo();
    fs::write(root.join("a.txt"), "one\n").unwrap();
    sh(&root, &["add", "a.txt"]);
    fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
    let (text, untracked, _, staged, unstaged) = scoped(&root, "a.txt", DiffScope::Staged);
    assert!(!untracked && staged && unstaged);
    assert!(text.contains("+one") && !text.contains("+two"), "{text}");
    let (text, ..) = scoped(&root, "a.txt", DiffScope::Unstaged);
    assert!(text.contains("+two") && !text.contains("+one"), "{text}");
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
fn a_staged_move_is_one_renamed_path_and_its_diff_is_a_rename() {
    // T-INV-33, WA-04: `git mv` was a delete plus an add in the status, and "everything added" in the diff.
    let (_d, root) = repo();
    commit(&root, "old name.txt", "one\ntwo\nthree\nfour\n", "First");
    commit(&root, "c.txt", "c\n", "Second");
    // The repository's own setting does not turn the renames off.
    sh(&root, &["config", "status.renames", "false"]);
    sh(&root, &["config", "diff.renames", "false"]);
    fs::create_dir(root.join("sub")).unwrap();
    sh(&root, &["mv", "old name.txt", "sub/new.txt"]);
    let s = status(&root);
    assert_eq!((s.staged, s.unstaged, s.untracked), (1, 0, 0));
    assert_eq!(s.paths.len(), 1, "{:?}", s.paths);
    let p = &s.paths[0];
    assert_eq!(p.code, "R.");
    assert_eq!(p.display, "sub/new.txt");
    assert_eq!(p.path.as_deref(), Some("sub/new.txt"));
    assert_eq!(p.from.as_deref(), Some("old name.txt"));
    let (text, untracked, _) = diff_text(&root, "sub/new.txt");
    assert!(!untracked);
    assert!(
        text.contains("rename from old name.txt") && text.contains("rename to sub/new.txt"),
        "{text}"
    );
    assert!(!text.contains("new file mode"), "{text}");
    // Changed after the move: the rename and the change.
    fs::write(root.join("sub/new.txt"), "one\ntwo\nthree\nFOUR\n").unwrap();
    let s = status(&root);
    assert_eq!(s.paths[0].code, "RM");
    let (text, ..) = diff_text(&root, "sub/new.txt");
    assert!(text.contains("rename from old name.txt"), "{text}");
    assert!(text.contains("-four") && text.contains("+FOUR"), "{text}");
    // An unrelated tracked file keeps its plain diff; a deleted one is still a deletion.
    fs::write(root.join("c.txt"), "c2\n").unwrap();
    let (text, ..) = diff_text(&root, "c.txt");
    assert!(
        text.contains("-c\n+c2") && !text.contains("rename"),
        "{text}"
    );
    // Committed: no change left for either.
    sh(&root, &["commit", "-qam", "Moved"]);
    assert_eq!(diff_text(&root, "sub/new.txt").0, "");
}

#[test]
fn renames_are_read_from_name_status_output() {
    let out = b"M\0a.txt\0R087\0old\0new dir/x\0C100\0c\0d\0D\0gone\0";
    assert_eq!(
        git::parse_renames(out),
        vec![(b"old".to_vec(), b"new dir/x".to_vec())]
    );
    assert!(git::parse_renames(b"R100\0only-one\0").is_empty());
    assert!(git::parse_renames(b"").is_empty());
}

#[test]
fn a_file_diff_runs_no_filter_or_external_program_and_takes_only_project_paths() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    let marker = root.join("ran");
    let cmd = format!("touch {}", sh_path(&marker));
    sh(&root, &["config", "diff.external", &cmd]);
    sh(&root, &["config", "filter.evil.clean", &cmd]);
    fs::write(root.join(".gitattributes"), "*.txt filter=evil diff=evil\n").unwrap();
    sh(&root, &["config", "diff.evil.textconv", &cmd]);
    fs::write(root.join("a.txt"), "b\n").unwrap();
    let (text, ..) = diff_text(&root, "a.txt");
    assert!(text.contains("+b"), "{text}");
    assert!(!marker.exists(), "a configured program ran");
    for bad in ["../x", "/etc/passwd", ""] {
        assert!(
            git::diff(&root, Path::new(bad), DiffScope::All).is_err(),
            "{bad}"
        );
    }
    // A pathspec-looking name is taken literally (Unix: `*` cannot be in a Windows file name).
    #[cfg(unix)]
    {
        fs::write(root.join("*.txt"), "star\n").unwrap();
        assert!(diff_text(&root, "*.txt").0.contains("+star"));
    }
    let plain = tempfile::tempdir().unwrap();
    assert_eq!(
        git::diff(
            &plain.path().canonical().unwrap(),
            Path::new("x"),
            DiffScope::All
        )
        .unwrap(),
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
    kodare_core::platform::os::symlink(outside.path(), root.join("link")).unwrap();
    kodare_core::platform::os::symlink(outside.path().join("secret"), root.join("file-link"))
        .unwrap();
    for bad in ["link/secret", "file-link", "link"] {
        match git::diff(&root, Path::new(bad), DiffScope::All) {
            Err(_) => {}
            Ok(git::FileDiff::Diff { text, .. }) => {
                assert!(!text.contains("SECRET"), "{bad}: {text}")
            }
            Ok(other) => panic!("{bad}: {other:?}"),
        }
    }
    // A FIFO (Unix: Windows has none in its file system; Git for Windows' `mkfifo` makes a plain file).
    #[cfg(unix)]
    {
        let fifo = root.join("pipe");
        assert!(Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success());
        let started = std::time::Instant::now();
        assert!(git::diff(&root, Path::new("pipe"), DiffScope::All).is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }
    // A link to a file inside is diffed as that file.
    kodare_core::platform::os::symlink(root.join("a.txt"), root.join("inner")).unwrap();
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
    let plain = plain.path().canonical().unwrap();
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
    let cmd = format!("touch {}", sh_path(&marker));
    sh(&root, &["config", "filter.evil.clean", &cmd]);
    sh(&root, &["config", "diff.evil.textconv", &cmd]);
    fs::write(root.join(".gitattributes"), "*.txt filter=evil diff=evil\n").unwrap();
    fs::write(root.join("a.txt"), "a\nb\n").unwrap();
    let (_, lines) = blame_of(&root, "a.txt");
    assert_eq!(lines.len(), 2);
    assert!(!marker.exists(), "a configured program ran");
}

#[test]
fn no_call_rewrites_the_index_or_runs_a_configured_hook() {
    // T-INV-09: `git diff` of a file whose content is unchanged but whose stat data is not rewrote the index (its
    // auto refresh ignores `--no-optional-locks`) and so ran the repository's `post-index-change` hook from
    // `hook.<name>.command` (git 2.5x config hooks, which `core.hooksPath` does not cover).
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    sh(&root, &["tag", "v1"]);
    commit(&root, "b.txt", "b\n", "Second");
    // T-INV-36: an upstream HEAD is ahead of (a local branch) and a stash, so the status reads both lists.
    sh(&root, &["branch", "base", "v1"]);
    sh(&root, &["branch", "--set-upstream-to=base"]);
    fs::write(root.join("b.txt"), "stashed\n").unwrap();
    sh(&root, &["stash", "push", "-q"]);
    let head = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    for event in [
        "post-index-change",
        "reference-transaction",
        "post-checkout",
    ] {
        sh(
            &root,
            &["config", &format!("hook.evil-{event}.event"), event],
        );
        sh(
            &root,
            &[
                "config",
                &format!("hook.evil-{event}.command"),
                &format!("touch {}", sh_path(&marker)),
            ],
        );
    }
    // Same content, newer stat data (Git has to look at the content to see that nothing changed).
    fs::File::options()
        .write(true)
        .open(root.join("a.txt"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5))
        .unwrap();
    let before = snapshot(&root.join(".git"));
    assert_eq!(diff_text(&root, "a.txt"), (String::new(), false, false));
    // Only the stat data differs: neither staged nor unstaged (T-INV-34), and no scope writes the index either.
    assert_eq!(
        scoped(&root, "a.txt", DiffScope::Unstaged),
        (String::new(), false, false, false, false)
    );
    assert_eq!(scoped(&root, "a.txt", DiffScope::Staged).0, "");
    let s = status(&root);
    assert_eq!(s.unstaged, 0);
    assert_eq!((s.unpushed.len(), s.stashes.len()), (1, 1));
    assert_eq!(blame_of(&root, "a.txt").1.len(), 1);
    // T-INV-36: the commit document, a file's change in a commit, the history of a file and of the project.
    assert!(matches!(
        git::commit(&root, &head).unwrap(),
        git::CommitDetail::Commit(_)
    ));
    assert!(commit_diff_text(&root, &head, "b.txt", None).contains("+b"));
    assert!(matches!(
        git::commit(&root, &s.stashes[0].hash).unwrap(),
        git::CommitDetail::Commit(_)
    ));
    assert_eq!(history_of(&root, "a.txt").len(), 1);
    assert_eq!(history_of(&root, "").len(), 2);
    assert_eq!(
        commits(git::log(&root, git::LogRange::SinceTag(10)).unwrap())
            .0
            .len(),
        1
    );
    assert_eq!(git::remote_urls(&root), Vec::<String>::new());
    assert!(!marker.exists(), "a configured hook ran");
    assert!(!root.join(".git/index.lock").exists());
    assert_eq!(snapshot(&root.join(".git")), before, ".git changed");
}

#[test]
fn a_commit_diff_runs_no_external_diff_or_textconv_program() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    commit(&root, "a.txt", "b\n", "Second");
    let marker = root.join("ran");
    let cmd = format!("touch {}", sh_path(&marker));
    sh(&root, &["config", "diff.external", &cmd]);
    sh(&root, &["config", "diff.evil.textconv", &cmd]);
    sh(&root, &["config", "diff.evil.command", &cmd]);
    fs::write(root.join(".gitattributes"), "*.txt diff=evil\n").unwrap();
    let head = sh(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let text = commit_diff_text(&root, &head, "a.txt", None);
    assert!(text.contains("-a\n+b"), "{text}");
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

#[test]
fn configuration_entries_booleans_and_the_repositorys_own_caches() {
    let entries = git::parse_config_entries(
        b"filter.lfs.clean\ngit-lfs clean -- %f\0core.fsmonitor\0core.untrackedcache\nfalse\0core.untrackedcache\nKeep\0",
    );
    assert_eq!(
        entries[0],
        (
            "filter.lfs.clean".to_owned(),
            Some("git-lfs clean -- %f".to_owned())
        )
    );
    assert_eq!(entries[1], ("core.fsmonitor".to_owned(), None));
    for (value, b) in [
        (None, Some(true)),
        (Some("yes"), Some(true)),
        (Some("On"), Some(true)),
        (Some("1"), Some(true)),
        (Some(""), Some(false)),
        (Some("off"), Some(false)),
        (Some("/usr/bin/watchman-hook"), None),
    ] {
        assert_eq!(git::git_bool(value), b, "{value:?}");
    }
    // `core.fsmonitor` without a value is true; the last untracked-cache value wins.
    assert_eq!(
        git::cache_overrides(&entries, || true),
        [
            "-c",
            "core.untrackedCache=keep",
            "-c",
            "core.fsmonitor=true"
        ]
    );
    // A daemon that is not running is not started: fsmonitor stays off.
    assert_eq!(
        git::cache_overrides(&entries, || false),
        ["-c", "core.untrackedCache=keep"]
    );
    // A hook program is never run, whether or not something listens; the daemon is not even asked about then.
    let hook =
        git::parse_config_entries(b"core.fsmonitor\ntouch /tmp/x\0core.untrackedcache\ntrue\0");
    assert_eq!(
        git::cache_overrides(&hook, || panic!("asked for a hook")),
        ["-c", "core.untrackedCache=true"]
    );
    assert!(git::cache_overrides(&[], || true).is_empty());
}

#[test]
fn the_repositorys_caches_are_used_without_starting_a_daemon_or_writing_the_repository() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    sh(&root, &["config", "core.untrackedCache", "true"]);
    sh(&root, &["config", "core.fsmonitor", "true"]);
    fs::write(root.join("new.txt"), "n\n").unwrap();
    fs::write(root.join("a.txt"), "changed\n").unwrap();
    let before = snapshot(&root.join(".git"));
    let s = status(&root);
    assert_eq!((s.unstaged, s.untracked), (1, 1));
    assert!(!s.slow && !s.untracked_skipped);
    // No daemon was started for the repository (its socket would be in the Git directory), nothing written.
    assert!(!root.join(".git/fsmonitor--daemon.ipc").exists());
    assert_eq!(snapshot(&root.join(".git")), before, ".git changed");
}

/// A git that takes `secs` seconds to list untracked files (`--untracked-files=normal`) and is the real one otherwise.
#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
fn slow_untracked_git(secs: u32) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("git");
    let real = git::find_git().expect("git on PATH for the tests");
    let script = format!(
        "#!/bin/sh\n\
         for a in \"$@\"; do [ \"$a\" = --untracked-files=normal ] && sleep {secs}; done\n\
         exec '{}' \"$@\"\n",
        real.display()
    );
    support::write_program(&path, &script);
    (dir, path)
}

#[cfg(unix)] // a fake git: a `#!/bin/sh` script, which Windows cannot start as a program
#[test]
fn a_status_out_of_time_listing_untracked_files_leaves_them_out_for_a_while() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    fs::write(root.join("a.txt"), "changed\n").unwrap();
    fs::write(root.join("new.txt"), "n\n").unwrap();
    let (_g, slow_git) = slow_untracked_git(10);
    let limits = git::StatusLimits {
        timeout: std::time::Duration::from_secs(2),
        slow: std::time::Duration::from_secs(1),
    };
    let read = || match git::status_limited(slow_git.as_os_str(), &root, limits).unwrap() {
        GitStatus::Repository(r) => *r,
        other => panic!("{other:?}"),
    };
    let started = std::time::Instant::now();
    let s = read();
    // The changes are there, the untracked file is not counted, and the repository is slow.
    assert_eq!((s.unstaged, s.untracked), (1, 0));
    assert!(s.untracked_skipped && s.slow);
    assert!(started.elapsed() < std::time::Duration::from_secs(8));
    // The next read leaves them out at once, without waiting for the limit again.
    let started = std::time::Instant::now();
    let s = read();
    assert!(s.untracked_skipped && s.slow);
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
    // A quick status (another repository, the real git) is neither slow nor skipping.
    let (_d2, other) = repo();
    commit(&other, "a.txt", "a\n", "one");
    fs::write(other.join("new.txt"), "n\n").unwrap();
    let s = status(&other);
    assert_eq!(s.untracked, 1);
    assert!(!s.slow && !s.untracked_skipped);
}

#[test]
fn a_running_fsmonitor_daemon_answers_the_status() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    sh(&root, &["config", "core.fsmonitor", "true"]);
    let started = sh(&root, &["fsmonitor--daemon", "start"]);
    if !root.join(".git/fsmonitor--daemon.ipc").exists() {
        // A Git or file system without the built-in daemon: nothing to check.
        eprintln!("no fsmonitor daemon here: {started}");
        return;
    }
    // Stopped whatever the assertions say.
    struct Stop<'a>(&'a Path);
    impl Drop for Stop<'_> {
        fn drop(&mut self) {
            sh(self.0, &["fsmonitor--daemon", "stop"]);
        }
    }
    let _stop = Stop(&root);
    sh(&root, &["status"]);
    fs::write(root.join("a.txt"), "changed\n").unwrap();
    fs::write(root.join("new.txt"), "n\n").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(300));
    let s = status(&root);
    assert_eq!((s.unstaged, s.untracked), (1, 1));
}
