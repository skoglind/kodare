//! TASK-000031 — the GitHub widget across several repositories: the Git repositories under a project folder (bounded,
//! no symbolic link followed, heavy folders and the project's exclude patterns left out), their github.com
//! repositories for the settings, and which of them the widget asks for (`workspace.github.repos`). A fake `gh` and
//! fake remote readers only: nothing reaches GitHub.

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};

use kodare_lib::fs::exclude::Exclude;
use kodare_lib::git::{GitError, RemoteList};
#[cfg(unix)] // used by the fake-`gh` test only
use kodare_lib::github::GithubInbox;
use kodare_lib::github::{self, SshHostname};
use kodare_lib::github_repos::{self as repos, Asked, Found, GithubRepos, RepoChoice};

mod support;

const NO_SSH: SshHostname = &|_| None;

fn no_exclude() -> Exclude {
    Exclude::new::<&str>(&[])
}

/// A folder `rel` under `root` holding a `.git` folder.
fn repo_dir(root: &Path, rel: &str) {
    fs::create_dir_all(root.join(rel).join(".git")).unwrap();
}

/// The folders found, `/`-separated (Windows joins them with `\`).
fn rels(found: &Found) -> Vec<String> {
    found
        .folders
        .iter()
        .map(|p| {
            let names: Vec<_> = p
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect();
            names.join("/")
        })
        .collect()
}

#[test]
fn repositories_are_found_below_the_project_but_not_in_heavy_hidden_excluded_or_linked_folders() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("project");
    repo_dir(&root, "");
    repo_dir(&root, "app");
    repo_dir(&root, "libs/core");
    // A worktree or submodule: `.git` is a file.
    fs::create_dir_all(root.join("libs/sub")).unwrap();
    fs::write(
        root.join("libs/sub/.git"),
        "gitdir: ../../.git/modules/sub\n",
    )
    .unwrap();
    repo_dir(&root, "a/b/c/deep");
    repo_dir(&root, "a/b/c/d/too-deep");
    repo_dir(&root, "node_modules/pkg");
    repo_dir(&root, "app/target/x");
    repo_dir(&root, ".claude/worktrees/agent");
    repo_dir(&root, "generated/thing");
    // A link to a repository outside the project, and a link to one inside: neither is followed.
    repo_dir(t.path(), "outside");
    kodare_core::platform::os::symlink(t.path().join("outside"), root.join("link-out")).unwrap();
    kodare_core::platform::os::symlink(root.join("app"), root.join("link-in")).unwrap();

    let found = repos::find_repositories(&root, &Exclude::new(&["generated"]));
    assert_eq!(
        rels(&found),
        ["", "app", "libs/core", "libs/sub", "a/b/c/deep"],
        "breadth first, by name; at most {} folders deep",
        repos::MAX_DEPTH
    );
    assert!(!found.truncated);
}

#[test]
fn the_search_stops_at_its_bounds_and_says_so() {
    let t = tempfile::tempdir().unwrap();
    for i in 0..repos::MAX_FOUND + 5 {
        repo_dir(t.path(), &format!("r{i:03}"));
    }
    let found = repos::find_repositories(t.path(), &no_exclude());
    assert_eq!(
        found.folders.len(),
        repos::MAX_FOUND,
        "the project folder counts"
    );
    assert!(found.truncated);
}

/// A fake remote reader: each folder (relative to `root`) has its answer; every read is recorded.
struct FakeGit {
    root: PathBuf,
    answers: Vec<(&'static str, Result<RemoteList, GitError>)>,
    reads: RefCell<Vec<String>>,
}

impl FakeGit {
    fn read(&self, dir: &Path) -> Result<RemoteList, GitError> {
        let rel = dir
            .strip_prefix(&self.root)
            .unwrap()
            .to_string_lossy()
            .into_owned();
        self.reads.borrow_mut().push(rel.clone());
        self.answers
            .iter()
            .find(|(r, _)| *r == rel)
            .map(|(_, a)| a.clone())
            .unwrap_or(Ok(RemoteList::NotRepository))
    }
}

fn remotes(list: &[(&str, &str)]) -> Result<RemoteList, GitError> {
    Ok(RemoteList::Remotes(
        list.iter()
            .map(|(n, u)| ((*n).to_owned(), (*u).to_owned()))
            .collect(),
    ))
}

fn found(folders: &[&str]) -> Found {
    Found {
        folders: folders.iter().map(PathBuf::from).collect(),
        truncated: false,
    }
}

fn fake(answers: Vec<(&'static str, Result<RemoteList, GitError>)>) -> FakeGit {
    FakeGit {
        root: PathBuf::from("/p"),
        answers,
        reads: RefCell::default(),
    }
}

#[test]
fn the_settings_list_each_github_repository_once_the_root_s_first() {
    let git = fake(vec![
        (
            "",
            remotes(&[
                ("upstream", "https://github.com/octo/hello"),
                ("origin", "git@github.com:me/hello.git"),
            ]),
        ),
        (
            "app",
            remotes(&[("origin", "https://github.com/octo/app.git")]),
        ),
        ("gitlab", remotes(&[("origin", "https://gitlab.com/a/b")])),
        ("broken", Err(GitError("git timed out".into()))),
        // A second clone of the root's repository (its name in another case).
        (
            "copy",
            remotes(&[("origin", "https://github.com/OCTO/Hello")]),
        ),
    ]);
    let listed = repos::repo_choices(
        &git.root,
        &found(&["", "app", "gitlab", "broken", "copy"]),
        &|d| git.read(d),
        NO_SSH,
    );
    let choice = |repo: &str, folders: &[&str], root: bool| RepoChoice {
        repo: repo.to_owned(),
        folders: folders.iter().map(|f| (*f).to_owned()).collect(),
        root,
    };
    assert_eq!(
        listed,
        GithubRepos::Found {
            repos: vec![
                choice("me/hello", &[""], true),
                choice("octo/hello", &["", "copy"], true),
                choice("octo/app", &["app"], false),
            ],
            truncated: false,
            unreadable: 1,
        }
    );
    let missing = fake(vec![("", Ok(RemoteList::GitMissing))]);
    assert_eq!(
        repos::repo_choices(&missing.root, &found(&[""]), &|d| missing.read(d), NO_SSH),
        GithubRepos::GitMissing
    );
}

#[test]
fn without_the_setting_the_root_s_remotes_are_asked_as_before() {
    let git = fake(vec![(
        "",
        remotes(&[("origin", "https://github.com/octo/hello")]),
    )]);
    let asked = repos::asked_using(&git.root, None, &no_exclude(), &|d| git.read(d), NO_SSH);
    assert_eq!(
        asked,
        Asked::Root(remotes(&[("origin", "https://github.com/octo/hello")]))
    );
    assert_eq!(*git.reads.borrow(), [""], "nothing below the root is read");
    assert_eq!(github::asked_repos(asked, NO_SSH), ["octo/hello"]);
}

#[test]
fn ticked_repositories_are_asked_only_when_found_under_the_project() {
    // A real folder tree (the search runs), with fake remotes.
    let t = tempfile::tempdir().unwrap();
    let root = t.path().to_path_buf();
    repo_dir(&root, "");
    repo_dir(&root, "app");
    repo_dir(&root, "lib");
    repo_dir(&root, "zzz");
    let git = FakeGit {
        root: root.clone(),
        answers: vec![
            ("", remotes(&[("origin", "https://github.com/octo/hello")])),
            ("app", remotes(&[("origin", "https://github.com/octo/app")])),
            ("lib", remotes(&[("origin", "https://github.com/octo/lib")])),
            ("zzz", remotes(&[("origin", "https://github.com/octo/zzz")])),
        ],
        reads: RefCell::default(),
    };
    let ticked = [
        "octo/lib".to_owned(),
        "OCTO/APP".to_owned(),
        "stranger/elsewhere".to_owned(),
    ];
    let asked = repos::asked_using(
        &root,
        Some(&ticked),
        &no_exclude(),
        &|d| git.read(d),
        NO_SSH,
    );
    assert_eq!(
        asked,
        Asked::Chosen(vec!["octo/app".to_owned(), "octo/lib".to_owned()]),
        "in the order found; a repository not under the project is never asked for (H9)"
    );
    assert_eq!(
        *git.reads.borrow(),
        ["", "app", "lib", "zzz"],
        "read on while a ticked one is missing"
    );

    git.reads.borrow_mut().clear();
    let both = ["octo/hello".to_owned(), "octo/app".to_owned()];
    let asked = repos::asked_using(&root, Some(&both), &no_exclude(), &|d| git.read(d), NO_SSH);
    assert_eq!(
        asked,
        Asked::Chosen(vec!["octo/hello".to_owned(), "octo/app".to_owned()])
    );
    assert_eq!(
        *git.reads.borrow(),
        ["", "app"],
        "no read once all are found"
    );
    assert_eq!(
        github::asked_repos(asked, NO_SSH),
        ["octo/hello", "octo/app"],
        "Mark all as read takes the ticked ones"
    );

    git.reads.borrow_mut().clear();
    assert_eq!(
        repos::asked_using(&root, Some(&[]), &no_exclude(), &|d| git.read(d), NO_SSH),
        Asked::Chosen(Vec::new())
    );
    assert!(git.reads.borrow().is_empty(), "none ticked: nothing read");

    let no_git = FakeGit {
        root: root.clone(),
        answers: vec![("", Ok(RemoteList::GitMissing))],
        reads: RefCell::default(),
    };
    assert_eq!(
        repos::asked_using(
            &root,
            Some(&both),
            &no_exclude(),
            &|d| no_git.read(d),
            NO_SSH
        ),
        Asked::GitMissing
    );
}

/// A fake `gh` recording its arguments in `dir/args`, answering every search and notification list empty.
#[cfg(unix)] // a fake `gh`: a `#!/bin/sh` script, which Windows cannot start as a program
fn empty_gh(dir: &Path) -> PathBuf {
    support::write_script(
        &dir.join("gh"),
        &format!(
            "for a in \"$@\"; do printf '%s\\n' \"$a\" >> '{log}'; done\necho -- >> '{log}'\n\
             case \"$*\" in *search/issues*) echo '{{\"total_count\":0,\"items\":[]}}';; *) echo '[]';; esac",
            log = dir.join("args").display()
        ),
    )
}

/// Runs `f` again while the fake script is "Text file busy" (as `tests/github.rs` does).
#[cfg(unix)] // a fake `gh`: a `#!/bin/sh` script, which Windows cannot start as a program
fn settled<T, E: std::fmt::Debug>(f: impl Fn() -> Result<T, E>) -> Result<T, E> {
    for _ in 0..50 {
        match f() {
            Err(e) if format!("{e:?}").contains("busy") => {
                std::thread::sleep(std::time::Duration::from_millis(20))
            }
            other => return other,
        }
    }
    f()
}

#[cfg(unix)] // a fake `gh`: a `#!/bin/sh` script, which Windows cannot start as a program
#[test]
fn the_widget_asks_for_the_ticked_repositories_and_says_when_none_is() {
    let dir = tempfile::tempdir().unwrap();
    let gh = empty_gh(dir.path());
    assert_eq!(
        github::inbox_for_asked(Asked::Chosen(Vec::new()), Some(&gh), NO_SSH).unwrap(),
        GithubInbox::NoneChosen
    );
    assert_eq!(
        github::inbox_for_asked(Asked::GitMissing, Some(&gh), NO_SSH).unwrap(),
        GithubInbox::GitMissing
    );
    assert!(
        fs::read_to_string(dir.path().join("args")).is_err(),
        "gh is not run"
    );
    let chosen = vec!["octo/hello".to_owned(), "octo/lib".to_owned()];
    match settled(|| github::inbox_for_asked(Asked::Chosen(chosen.clone()), Some(&gh), NO_SSH))
        .unwrap()
    {
        GithubInbox::Items { repos, .. } => assert_eq!(repos, chosen),
        other => panic!("{other:?}"),
    }
    let a = fs::read_to_string(dir.path().join("args")).unwrap();
    assert!(
        a.contains("q=is:open is:pr review-requested:@me repo:octo/hello repo:octo/lib\n"),
        "one search for both: {a}"
    );
    assert!(
        a.contains("repos/octo/hello/notifications?per_page=50\n"),
        "{a}"
    );
    assert!(
        a.contains("repos/octo/lib/notifications?per_page=50\n"),
        "{a}"
    );
}
