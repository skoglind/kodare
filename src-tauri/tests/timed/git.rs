//! The read-only Git source against temporary repositories.
//! The `#[cfg(unix)]` tests run a fake git, a `#!/bin/sh` script, which Windows cannot start as a
//! program.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
#[cfg(target_os = "linux")]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;

use kodare_core::platform::os::Canonical;
use kodare_lib::git::{self, DiffScope, GitStatus, Operation, RepoStatus};
use kodare_testkit::{git, git_output};

#[cfg(unix)]
use crate::support;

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
    git(&root, &["init", "-q"]);
    (dir, root)
}

fn commit(root: &Path, file: &str, text: &str, message: &str) {
    fs::write(root.join(file), text).unwrap();
    git(root, &["add", "--", file]);
    git(root, &["commit", "-q", "-m", message]);
}

fn status(root: &Path) -> RepoStatus {
    match git::status(root).unwrap() {
        GitStatus::Repository(r) => *r,
        other => panic!("not a repository status: {other:?}"),
    }
}

type Said = Result<String, String>;

/// Everything Kodare reads of a repository, with `program` as Git; `each` gets the name and the answer as text. The tests
/// of what a hostile repository or an old Git may do run all of them, so a new read goes here.
fn every_read(
    program: &OsStr,
    root: &Path,
    file: &str,
    hash: &str,
    mut each: impl FnMut(&str, Said),
) {
    fn said<T: std::fmt::Debug>(answer: Result<T, git::GitError>) -> Said {
        answer.map(|a| format!("{a:?}")).map_err(|e| e.0)
    }
    let path = Path::new(file);
    let diff = |scope| said(git::diff_using(program, root, path, scope));
    each("status", said(git::status_using(program, root)));
    each("commit", said(git::commit_using(program, root, hash)));
    let commit_diff = git::commit_diff_using(program, root, hash, path, None);
    each("commit_diff", said(commit_diff));
    each("history", said(git::history_using(program, root, path)));
    each("diff", diff(DiffScope::All));
    each("diff staged", diff(DiffScope::Staged));
    each("diff unstaged", diff(DiffScope::Unstaged));
    each("blame", said(git::blame_using(program, root, path)));
    each("remotes", said(git::read_remotes_using(program, root)));
    let worktrees = kodare_lib::worktrees::worktrees_using(program, root);
    each("worktrees", said(worktrees));
    // It takes no other Git than the one on `PATH`.
    if git::find_git().is_some_and(|real| real == program) {
        each("changes", said(git::changes(root)));
    }
}

/// A new one would else be tried against no hostile repository.
#[test]
fn every_git_command_of_the_page_is_among_the_reads() {
    let (_d, root) = repo();
    let real = git::find_git().unwrap();
    let mut reads = Vec::new();
    every_read(real.as_os_str(), &root, "a", "abcd", |name, _| {
        reads.push(name.to_owned());
    });
    let commands = include_str!("../../src/git/commands.rs");
    let named = commands.split("pub async fn git_").skip(1);
    let named: Vec<_> = named.map(|rest| rest.split('(').next()).collect();
    assert!(named.len() >= 7, "{named:?}");
    for name in named {
        assert!(reads.iter().any(|read| Some(&**read) == name), "{name:?}");
    }
}

/// Staged, unstaged, both, renamed, in conflict, untracked, outside the project, and names that Git would quote.
#[test]
fn the_status_reads_each_kind_of_change() {
    let (_d, root) = repo();
    fs::create_dir(root.join("sub")).unwrap();
    for name in ["f.txt", "sub/a.txt", "sub/b.txt", "sub/old name.txt"] {
        commit(&root, name, &format!("{name}\n2\n3\n"), name);
    }
    git(&root, &["checkout", "-q", "-b", "other"]);
    commit(&root, "f.txt", "other\n", "other");
    git(&root, &["checkout", "-q", "main"]);
    commit(&root, "f.txt", "main\n", "main");
    // The repository's own setting does not turn the renames off.
    git(&root, &["config", "status.renames", "false"]);
    let conflict = git_output(&root, &["merge", "other"]);
    assert_eq!(conflict.status.code(), Some(1));
    fs::write(root.join("sub/a.txt"), "a2\n").unwrap();
    fs::write(root.join("sub/b.txt"), "b2\n").unwrap();
    git(&root, &["add", "sub/b.txt"]);
    fs::write(root.join("sub/b.txt"), "b3\n").unwrap();
    git(&root, &["mv", "sub/old name.txt", "sub/new.txt"]);
    fs::write(root.join("sub/with space.txt"), "x").unwrap();
    let s = status(&root.join("sub"));
    assert_eq!(s.operation, Some(Operation::Merge));
    let seen: Vec<_> = s
        .paths
        .iter()
        .map(|p| (p.code.as_str(), p.state, p.path.as_deref()))
        .collect();
    for change in [
        ("UU", "conflicted", None),
        (".M", "unstaged", Some("a.txt")),
        ("MM", "both", Some("b.txt")),
        ("R.", "staged", Some("new.txt")),
        ("??", "untracked", Some("with space.txt")),
    ] {
        assert!(seen.contains(&change), "{change:?}: {seen:?}");
    }
    assert_eq!(seen.len(), 5);
    let from = s.paths.iter().find_map(|p| p.from.as_deref());
    assert_eq!(from, Some("sub/old name.txt"));
}

/// Linux: macOS and Windows refuse such a name.
#[cfg(target_os = "linux")]
#[test]
fn a_name_that_is_not_utf8_keeps_its_bytes_so_that_it_opens() {
    let (_d, root) = repo();
    fs::write(root.join(OsStr::from_bytes(b"bad\xff\n.txt")), "x").unwrap();
    let path = status(&root).paths[0].path.clone();
    assert_eq!(path.as_deref(), Some("\u{0}626164ff0a2e747874"));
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

/// A hostile `.git`: every key by which a call of `git/` could be made to run a program of the
/// repository's, each running `touch marker`. The attributes are in `.git/info/attributes`, so the
/// work tree is unchanged: `*.txt` and `*.md` use them. Returns the marker's folder (outside the
/// repository) and the marker, which must not exist after any call.
fn hostile_git_folder(root: &Path) -> (tempfile::TempDir, PathBuf) {
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned-marker");
    let m = format!("touch {}", sh_path(&marker));
    let hooks = root.join(".git/evil-hooks");
    fs::create_dir(&hooks).unwrap();
    // `gpg.program` is a path, not a command line, so it needs a program of its own too.
    for hook in [
        "post-index-change",
        "reference-transaction",
        "post-checkout",
        "gpg",
    ] {
        // Runnable at once: a hook that is "Text file busy" would not run either, and prove nothing (Unix; Windows
        // has no such race, and Git for Windows runs a hook through its `sh` whatever its mode).
        #[cfg(unix)]
        support::write_program(&hooks.join(hook), &format!("#!/bin/sh\n{m}\n"));
        #[cfg(windows)]
        fs::write(hooks.join(hook), format!("#!/bin/sh\n{m}\n")).unwrap();
    }
    let mut config = fs::read(root.join(".git/config")).unwrap();
    config.extend_from_slice(
        format!(
            "[core]\n\tfsmonitor = {m}\n\thooksPath = {h}\n\tpager = {m}\n[alias]\n\tstatus = !{m}\n\
             [log]\n\tshowSignature = true\n[gpg]\n\tprogram = {h}/gpg\n\
             [filter \"evil\"]\n\tclean = {m}; cat\n\tsmudge = cat\n\trequired = true\n\
             [filter \"other\"]\n\tprocess = {m}\n\
             [diff]\n\texternal = {m}\n[diff \"evil\"]\n\ttextconv = {m}\n\tcommand = {m}\n",
            h = sh_path(&hooks),
        )
        .as_bytes(),
    );
    for event in [
        "post-index-change",
        "reference-transaction",
        "post-checkout",
    ] {
        config.extend_from_slice(
            format!("[hook \"evil-{event}\"]\n\tevent = {event}\n\tcommand = {m}\n").as_bytes(),
        );
    }
    let attributes = "*.txt filter=evil diff=evil\n*.md filter=other\n";
    fs::write(root.join(".git/config"), config).unwrap();
    fs::create_dir_all(root.join(".git/info")).unwrap();
    fs::write(root.join(".git/info/attributes"), attributes).unwrap();
    (elsewhere, marker)
}

/// HEAD's objects are missing, and the promisor remote's transport (`sshCommand`, `uploadpack`)
/// touches `marker`; the repository allows ssh itself (`protocol.ssh.allow=always`).
fn posing_partial_clone(marker: &Path) -> (tempfile::TempDir, PathBuf) {
    let (_s, src) = repo();
    commit(&src, "a.txt", "a\n", "one");
    let head = git(&src, &["rev-parse", "HEAD"]).trim().to_owned();
    let (v, victim) = repo();
    fs::copy(src.join(".git/index"), victim.join(".git/index")).unwrap();
    fs::write(victim.join(".git/refs/heads/main"), format!("{head}\n")).unwrap();
    git(&victim, &["symbolic-ref", "HEAD", "refs/heads/main"]);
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
        git(&victim, &["config", k, &v]);
    }
    (v, victim)
}

#[test]
fn a_repository_posing_as_a_partial_clone_cannot_make_git_fetch_or_run_its_transport() {
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    let (_v, victim) = posing_partial_clone(&marker);
    let head = git(&victim, &["rev-parse", "HEAD"]).trim().to_owned();
    fs::write(victim.join("a.txt"), "a\n").unwrap();
    let real = git::find_git().unwrap();
    // The first runs `sshCommand`, the second `uploadpack`.
    for url in ["ssh://example.invalid/x", "/nonexistent/repo"] {
        git(&victim, &["config", "remote.origin.url", url]);
        every_read(real.as_os_str(), &victim, "a.txt", &head, |name, _| {
            // An error is fine (HEAD's objects are missing); running anything is not.
            assert!(
                !marker.exists(),
                "{name} ran a transport from .git/config, {url}"
            );
        });
    }
}

/// One committed as plain files must not supply its configuration; a Git before 2.38 cannot be told so.
#[cfg(unix)]
#[test]
fn a_bare_repository_inside_the_project_is_not_used() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    git(&root, &["init", "-q", "--bare", "inner"]);
    let inner = root.join("inner");
    assert!(!matches!(git::status(&inner), Ok(GitStatus::Repository(_))));
    let (_g, old) = old_git("2.37.9");
    let refused = git::status_using(old.as_os_str(), &inner).unwrap_err().0;
    assert!(refused.contains("bare Git repository"), "{refused}");
    // A worktree, whose `.git` is a file, is none.
    let (_d, work) = repo();
    commit(&work, "a.txt", "a\n", "one");
    git(&work, &["worktree", "add", "-q", "wt"]);
    let worktree = git::status_using(old.as_os_str(), &work.join("wt"));
    assert!(matches!(worktree, Ok(GitStatus::Repository(_))));
}

/// A stand-in for an old Git: `--version` names `version`, `--no-lazy-fetch` is refused as a Git before 2.45 refuses
/// it, and everything else runs the real Git without the protections an old one lacks (`GIT_NO_LAZY_FETCH` unset,
/// `safe.bareRepository` as if unknown).
#[cfg(unix)]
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
fn the_git_version_is_read_from_its_version_line() {
    use git::GitVersion as V;
    for (text, want) in [
        ("git version 2.34.1\n", Some(V(2, 34, 1))),
        ("git version 2.45.0.rc1", Some(V(2, 45, 0))),
        ("git version 2.39.3 (Apple Git-146)", Some(V(2, 39, 3))),
        ("git version 2.47.1.windows.1", Some(V(2, 47, 1))),
        ("git version x.y", None),
    ] {
        assert_eq!(git::parse_version(text), want, "{text:?}");
    }
}

#[cfg(unix)]
#[test]
fn an_old_git_reads_a_repository_without_the_flag_it_lacks() {
    let (_g, old) = old_git("2.34.1");
    let (_d, root) = repo();
    commit(&root, "a.txt", "one\n", "First");
    let head = git(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
    every_read(old.as_os_str(), &root, "a.txt", &head, |name, answer| {
        let said = answer.unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(!name.starts_with("diff") || name == "diff staged" || said.contains("+two"));
    });
}

#[cfg(unix)]
#[test]
fn an_old_git_refuses_a_partial_clone_and_runs_no_transport() {
    let elsewhere = tempfile::tempdir().unwrap();
    let marker = elsewhere.path().join("pwned");
    let (_v, victim) = posing_partial_clone(&marker);
    fs::write(victim.join("a.txt"), "a\n").unwrap();
    let (_g, old) = old_git("2.34.1");
    every_read(old.as_os_str(), &victim, "a.txt", "abcd", |name, answer| {
        match answer {
            // These two read no objects, so there is nothing to fetch.
            Ok(_) => assert!(["remotes", "worktrees"].contains(&name), "{name}"),
            Err(e) => assert!(
                e.contains("partial clone") && e.contains("2.34.1"),
                "{name}: {e}"
            ),
        }
        assert!(!marker.exists(), "{name} ran a transport from .git/config");
    });
    // The stand-in is a real threat: without the check, its `log` fetches and runs the configured transport.
    let _ = Command::new(&old)
        .args(["-c", "protocol.allow=never", "log", "-1"])
        .current_dir(&victim)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(marker.exists(), "the stand-in did not fetch");
}

fn commit_diff_text(root: &Path, hash: &str, file: &str, from: Option<&str>) -> String {
    match git::commit_diff(root, hash, Path::new(file), from.map(Path::new)).unwrap() {
        git::CommitDiff::Diff { text, truncated } => {
            assert!(!truncated);
            text
        }
        other => panic!("{other:?}"),
    }
}

/// The paths are the repository's, and the project may be a folder in it.
#[test]
fn a_rename_in_a_commit_is_one_change() {
    let (_d, root) = repo();
    fs::create_dir(root.join("sub")).unwrap();
    commit(&root, "top.txt", "top\n", "first");
    commit(&root, "sub/x.txt", "a\nb\nc\nd\ne\n", "second");
    git(&root, &["mv", "sub/x.txt", "sub/y.txt"]);
    fs::write(root.join("sub/y.txt"), "a\nb\nC\nd\ne\n").unwrap();
    fs::write(root.join("top.txt"), "top 2\n").unwrap();
    git(&root, &["commit", "-qam", "third"]);
    let head = git(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let project = root.join("sub");
    let git::CommitDetail::Commit(info) = git::commit(&project, &head).unwrap() else {
        panic!("no commit");
    };
    let files: Vec<_> = info
        .files
        .iter()
        .map(|f| (f.code.as_str(), f.path.as_deref(), f.repo_from.as_deref()))
        .collect();
    let renamed = ("R", Some("y.txt"), Some("sub/x.txt"));
    assert_eq!(files, [renamed, ("M", None, None)]);
    let text = commit_diff_text(&project, &head, "sub/y.txt", Some("sub/x.txt"));
    assert!(
        text.contains("rename from sub/x.txt") && text.contains("-c\n+C\n"),
        "{text}"
    );
}

/// Nothing outside the project is read, no hash is an option, and no name a pattern.
#[test]
fn only_paths_in_the_project_and_real_hashes_reach_git() {
    use kodare_core::platform::os::symlink;
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    let head = git(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let real = git::find_git().unwrap();
    for bad in ["../x", "/etc/passwd", "a/../b"] {
        every_read(real.as_os_str(), &root, bad, &head, |name, answer| {
            let takes_a_path = ["commit_diff", "history", "blame"].contains(&name);
            if takes_a_path || name.starts_with("diff") {
                assert!(answer.is_err(), "{name} of {bad}");
            }
        });
    }
    for bad in ["HEAD", "--all", "main"] {
        assert!(git::commit(&root, bad).is_err(), "{bad}");
        let diff = git::commit_diff(&root, bad, Path::new("a.txt"), None);
        assert!(diff.is_err(), "{bad}");
    }

    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret"), "SECRET\n").unwrap();
    symlink(outside.path(), root.join("link")).unwrap();
    symlink(outside.path().join("secret"), root.join("file-link")).unwrap();
    for bad in ["link/secret", "file-link", "link"] {
        let said = format!("{:?}", git::diff(&root, Path::new(bad), DiffScope::All));
        assert!(!said.contains("SECRET"), "{bad}: {said}");
    }
    #[cfg(unix)]
    {
        // It would wait for ever for a writer.
        kodare_testkit::fifo(&root.join("pipe"));
        assert!(git::diff(&root, Path::new("pipe"), DiffScope::All).is_err());
        fs::write(root.join("*.txt"), "star\n").unwrap();
        fs::write(root.join("a.txt"), "changed\n").unwrap();
        let text = diff_text(&root, "*.txt");
        assert!(
            text.contains("+star") && !text.contains("changed"),
            "{text}"
        );
    }
}

fn diff_text(root: &Path, rel: &str) -> String {
    scoped(root, rel, DiffScope::All).0
}

/// The text, and whether the file has staged and unstaged changes.
fn scoped(root: &Path, rel: &str, scope: DiffScope) -> (String, bool, bool) {
    match git::diff(root, Path::new(rel), scope).unwrap() {
        git::FileDiff::Diff {
            text,
            staged,
            unstaged,
            ..
        } => (text, staged, unstaged),
        other => panic!("not a diff: {other:?}"),
    }
}

#[test]
fn a_file_diff_separates_staged_and_unstaged_changes() {
    let (_d, root) = repo();
    commit(&root, "m.txt", "1\n2\n3\n4\n5\n6\n7\n8\n", "First");
    git(&root, &["mv", "m.txt", "moved.txt"]);
    fs::write(root.join("moved.txt"), "one\n2\n3\n4\n5\n6\n7\n8\n").unwrap();
    git(&root, &["add", "moved.txt"]);
    fs::write(root.join("moved.txt"), "one\n2\n3\n4\n5\n6\n7\nEIGHT\n").unwrap();
    // Which of the rename, the staged and the later edit each shows.
    for (scope, shows) in [
        (DiffScope::All, [true, true, true]),
        (DiffScope::Staged, [true, true, false]),
        (DiffScope::Unstaged, [false, false, true]),
    ] {
        let (text, staged, unstaged) = scoped(&root, "moved.txt", scope);
        assert!(staged && unstaged);
        let seen = ["rename from m.txt", "+one", "+EIGHT"].map(|part| text.contains(part));
        assert_eq!(seen, shows, "{text}");
    }
    // Deleted only in the work tree: not an untracked file.
    git(&root, &["commit", "-qam", "Second"]);
    fs::remove_file(root.join("moved.txt")).unwrap();
    let (text, staged, unstaged) = scoped(&root, "moved.txt", DiffScope::All);
    assert!(!staged && unstaged && text.contains("-EIGHT"), "{text}");
    // Before the first commit there is no HEAD to compare with.
    let (_d, new) = repo();
    fs::write(new.join("a.txt"), "one\n").unwrap();
    git(&new, &["add", "a.txt"]);
    let (text, staged, unstaged) = scoped(&new, "a.txt", DiffScope::Staged);
    assert!(staged && !unstaged && text.contains("+one"), "{text}");
}

#[test]
fn blame_names_the_commit_of_each_line_and_marks_uncommitted_lines() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "one\ntwo\n", "First");
    // An indented line: in Git's answer a tab stands before the content too.
    commit(&root, "a.txt", "one\n\tTWO\nthree\n", "Second");
    fs::write(root.join("a.txt"), "one\n\tTWO\nthree\nfour\n").unwrap();
    let blame = git::blame(&root, Path::new("a.txt")).unwrap();
    let git::FileBlame::Blame { commits, lines } = blame else {
        panic!("no blame");
    };
    let of = |line: usize| &commits[lines[line] as usize];
    let said = [0, 1, 2].map(|line| of(line).summary.as_str());
    assert_eq!(said, ["First", "Second", "Second"]);
    assert!(lines.len() == 4 && of(3).uncommitted);
}

#[test]
fn no_read_changes_the_repository_or_runs_a_program_it_names() {
    // Two kinds of file matter: one whose content changed (a text conversion or an external diff runs only then) and one
    // whose time alone did. Git has to look at the content of that one, through its filter, and `git diff` then rewrites
    // the index (its auto refresh ignores `--no-optional-locks`) and runs the hook in `hook.<name>.command`, which
    // `core.hooksPath` does not cover.
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "First");
    commit(&root, "same.txt", "s\n", "Second");
    commit(&root, "b.md", "b\n", "Third");
    // An upstream HEAD is ahead of (a local branch) and a stash, so the status reads both lists.
    git(&root, &["branch", "base"]);
    git(&root, &["branch", "--set-upstream-to=base"]);
    commit(&root, "a.txt", "a2\n", "Fourth");
    fs::write(root.join("a.txt"), "stashed\n").unwrap();
    git(&root, &["stash", "push", "-q"]);
    // HEAD is signed: `log.showSignature` runs `gpg.program` for a signed commit only.
    let signed = git(&root, &["cat-file", "commit", "HEAD"]).replacen(
        "\n\n",
        "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n -----END PGP SIGNATURE-----\n\n",
        1,
    );
    fs::write(root.join(".git/signed"), signed).unwrap();
    let signed = git(&root, &["hash-object", "-t", "commit", "-w", ".git/signed"]);
    git(&root, &["update-ref", "HEAD", signed.trim()]);
    let head = git(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let stash = git(&root, &["rev-parse", "stash@{0}"]).trim().to_owned();
    // Staged and changed again, so that both halves of its diff have something to show.
    fs::write(root.join("a.txt"), "staged\n").unwrap();
    git(&root, &["add", "a.txt"]);
    let (_elsewhere, marker) = hostile_git_folder(&root);
    fs::write(root.join("a.txt"), "changed\n").unwrap();
    fs::write(root.join("untracked.txt"), "u\n").unwrap();
    for touched in ["same.txt", "b.md"] {
        fs::File::options()
            .write(true)
            .open(root.join(touched))
            .unwrap()
            .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60))
            .unwrap();
    }
    let before = snapshot(&root.join(".git"));
    let real = git::find_git().unwrap();
    for (file, hash) in [
        ("a.txt", &head),
        ("same.txt", &head),
        ("b.md", &stash),
        ("untracked.txt", &stash),
    ] {
        every_read(real.as_os_str(), &root, file, hash, |name, answer| {
            answer.unwrap_or_else(|e| panic!("{name} of {file}: {e}"));
            assert!(
                !marker.exists(),
                "{name} of {file} ran a configured program"
            );
            assert!(!root.join(".git/index.lock").exists(), "{name} of {file}");
            assert_eq!(
                snapshot(&root.join(".git")),
                before,
                "{name} of {file} changed .git"
            );
        });
    }
    // And they read what is there.
    let s = status(&root);
    assert_eq!(
        (s.staged, s.unstaged, s.untracked),
        (1, 1, 1),
        "a new time is no change"
    );
    assert_eq!((s.unpushed.len(), s.stashes.len()), (1, 1));
    assert_eq!(diff_text(&root, "same.txt"), "");
    assert!(diff_text(&root, "a.txt").contains("+changed"));
    assert!(commit_diff_text(&root, &head, "a.txt", None).contains("+a2"));
}

/// A filter whose name is not UTF-8 cannot be turned off, so Kodare reads nothing of such a repository: the call fails
/// before Git starts, and no filter runs (status, diff and blame alike).
#[cfg(unix)]
#[test]
fn a_filter_with_a_name_that_is_not_utf8_is_not_run_by_status_diff_or_blame() {
    let (_d, root) = repo();
    commit(&root, "a.dat", "a\n", "First");
    let (_elsewhere, marker) = hostile_git_folder(&root);
    let mut config = fs::read(root.join(".git/config")).unwrap();
    config.extend_from_slice(b"[filter \"a\xffb\"]\n\tclean = ");
    config.extend_from_slice(format!("touch {}; cat\n", sh_path(&marker)).as_bytes());
    fs::write(root.join(".git/config"), config).unwrap();
    fs::write(root.join(".git/info/attributes"), b"*.dat filter=a\xffb\n").unwrap();
    fs::write(root.join("a.dat"), "a\nb\n").unwrap();
    let head = git(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let real = git::find_git().unwrap();
    every_read(real.as_os_str(), &root, "a.dat", &head, |name, answer| {
        // The others read no file of the work tree, so they need no filter.
        let refused = ["status", "changes", "blame"].contains(&name) || name.starts_with("diff");
        assert_eq!(answer.is_err(), refused, "{name}");
        assert!(!marker.exists(), "{name} ran a filter");
    });
}

#[cfg(unix)]
#[test]
fn a_status_out_of_time_listing_untracked_files_leaves_them_out_for_a_while() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    fs::write(root.join("a.txt"), "changed\n").unwrap();
    fs::write(root.join("new.txt"), "n\n").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let slow_git = dir.path().join("git");
    let script = format!(
        "for a in \"$@\"; do [ \"$a\" = --untracked-files=normal ] && sleep 20; done\nexec '{}' \"$@\"",
        git::find_git().unwrap().display()
    );
    support::write_script(&slow_git, &script);
    let read = |limit| {
        let limits = git::StatusLimits {
            timeout: std::time::Duration::from_secs(limit),
            slow: std::time::Duration::from_secs(1),
        };
        match git::status_limited(slow_git.as_os_str(), &root, limits).unwrap() {
            GitStatus::Repository(r) => (r.unstaged, r.untracked, r.untracked_skipped),
            other => panic!("{other:?}"),
        }
    };
    assert_eq!(read(1), (1, 0, true));
    // At once: it would else wait for this limit too.
    let started = std::time::Instant::now();
    assert_eq!(read(15), (1, 0, true));
    assert!(started.elapsed() < std::time::Duration::from_secs(10));
}

/// A prepared `.git` (a ref that links to `/dev/zero`) must not make Git use up the computer's memory.
#[cfg(target_os = "linux")]
#[test]
fn every_git_kodare_starts_has_the_memory_limit() {
    let (_d, root) = repo();
    commit(&root, "a.txt", "a\n", "one");
    let head = git(&root, &["rev-parse", "HEAD"]).trim().to_owned();
    let dir = tempfile::tempdir().unwrap();
    let noted = dir.path().join("limits");
    // `--version` reads no repository.
    let script = format!(
        "[ \"$1\" = --version ] || ulimit -S -d >> '{}'\nexec '{}' \"$@\"",
        noted.display(),
        git::find_git().unwrap().display()
    );
    let noting = dir.path().join("git");
    support::write_script(&noting, &script);
    let expected = (git::GIT_MEMORY_LIMIT / 1024).to_string();
    every_read(noting.as_os_str(), &root, "a.txt", &head, |name, answer| {
        answer.unwrap_or_else(|e| panic!("{name}: {e}"));
        let limits = fs::read_to_string(&noted).unwrap();
        assert!(limits.lines().all(|l| l == expected), "{name}: {limits}");
        fs::remove_file(&noted).unwrap();
    });
}
