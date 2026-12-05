//! T-UX-02 — the project repository's worktrees: `git worktree list --porcelain` parsed (with and without `-z`;
//! locked, prunable, detached, bare), described relative to the project, and the outside-worktree guard.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use kodare_core::platform::os::Canonical;
use kodare_lib::worktrees::{
    self, claims_worktree, describe, outside_worktree, parse_porcelain, Record, WorktreeList,
    MAX_WORKTREES,
};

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
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr)
}

const PORCELAIN: &str = "worktree /repo/main
HEAD 1111111111111111111111111111111111111111
branch refs/heads/main

worktree /repo/feature
HEAD 2222222222222222222222222222222222222222
branch refs/heads/feature/x
locked

worktree /elsewhere/detached
HEAD 3333333333333333333333333333333333333333
detached
locked waiting for review

worktree /gone
HEAD 4444444444444444444444444444444444444444
detached
prunable gitdir file points to non-existent location

";

#[test]
fn porcelain_records_with_branch_detached_locked_and_prunable() {
    let r = parse_porcelain(PORCELAIN.as_bytes(), false);
    assert_eq!(r.len(), 4);
    assert_eq!(r[0].path, PathBuf::from("/repo/main"));
    assert_eq!(r[0].branch.as_deref(), Some("refs/heads/main"));
    assert_eq!(r[0].head.as_deref().map(str::len), Some(40));
    assert!(!r[0].detached && !r[0].bare && r[0].locked.is_none() && r[0].prunable.is_none());
    assert_eq!(r[1].branch.as_deref(), Some("refs/heads/feature/x"));
    assert_eq!(r[1].locked.as_deref(), Some(""), "locked without a reason");
    assert!(r[2].detached && r[2].branch.is_none());
    assert_eq!(r[2].locked.as_deref(), Some("waiting for review"));
    assert_eq!(
        r[3].prunable.as_deref(),
        Some("gitdir file points to non-existent location")
    );
}

#[test]
fn porcelain_with_z_keeps_newlines_and_a_bare_main() {
    let out = b"worktree /srv/bare.git\0bare\0\0worktree /srv/a\nb\0HEAD 5555\0branch refs/heads/x\0locked two\nlines\0\0";
    let r = parse_porcelain(out, true);
    assert_eq!(r.len(), 2);
    assert!(r[0].bare && r[0].head.is_none() && r[0].branch.is_none());
    assert_eq!(r[1].path, PathBuf::from("/srv/a\nb"));
    assert_eq!(r[1].locked.as_deref(), Some("two\nlines"));
    // No trailing empty field: the last record still counts; unknown fields and fields before a record are skipped.
    let r = parse_porcelain(b"HEAD x\nworktree /a\nfuture-field yes\nHEAD 6666", false);
    assert_eq!(
        r,
        vec![Record {
            path: "/a".into(),
            head: Some("6666".into()),
            ..Record::default()
        }]
    );
    assert!(parse_porcelain(b"", false).is_empty());
}

#[test]
fn porcelain_is_bounded() {
    let mut out = String::new();
    for i in 0..MAX_WORKTREES + 50 {
        out.push_str(&format!("worktree /w/{i}\nHEAD {i}\ndetached\n\n"));
    }
    assert_eq!(
        parse_porcelain(out.as_bytes(), false).len(),
        MAX_WORKTREES + 1
    );
}

#[test]
fn described_relative_to_the_project_with_short_branches() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonical().unwrap();
    let project = base.join("project");
    let inner = project.join(".claude/worktrees/agent");
    let beside = base.join("beside");
    for d in [&inner, &beside] {
        fs::create_dir_all(d).unwrap();
    }
    fs::create_dir_all(project.join(".git/worktrees/agent")).unwrap();
    fs::create_dir_all(project.join(".git/worktrees/beside")).unwrap();
    fs::write(
        inner.join(".git"),
        "gitdir: ../../../.git/worktrees/agent\n",
    )
    .unwrap();
    fs::write(
        beside.join(".git"),
        format!(
            "gitdir: {}\n",
            project.join(".git/worktrees/beside").display()
        ),
    )
    .unwrap();
    let record = |p: &Path, branch: Option<&str>| Record {
        path: p.to_owned(),
        head: Some("abc".into()),
        branch: branch.map(Into::into),
        detached: branch.is_none(),
        ..Record::default()
    };
    let records = vec![
        record(&project, Some("refs/heads/main")),
        record(&inner, Some("refs/heads/feature/x")),
        record(&beside, None),
        Record {
            prunable: Some("gone".into()),
            ..record(&base.join("gone"), Some("refs/heads/old"))
        },
    ];
    let common = project.join(".git");
    let w = describe(records.clone(), &project, &common);
    assert_eq!(w[0].inside.as_deref(), Some(""));
    assert!(w[0].main && w[0].current && w[0].browsable);
    assert_eq!(w[1].branch.as_deref(), Some("feature/x"));
    assert_eq!(w[1].inside.as_deref(), Some(".claude/worktrees/agent"));
    assert!(!w[1].main && !w[1].current && w[1].browsable);
    assert!(w[2].inside.is_none() && w[2].detached && w[2].browsable);
    assert!(w[3].inside.is_none() && !w[3].browsable);
    // A project opened at the linked worktree inside the main one is in that worktree, not the main one.
    let w = describe(records, &inner, &common);
    assert!(!w[0].current && w[1].current);
    assert_eq!(w[1].inside.as_deref(), Some(""));
    assert!(
        w[0].inside.is_none(),
        "the main worktree is outside this project"
    );
}

#[test]
fn a_worktree_in_the_projects_kodare_folder_is_browsed_as_its_own() {
    // TASK-000082: the Kodare layout's `.kodare/worktrees/<task>` is not an address under the project (`.kodare/` is
    // hidden there); it is listed and browsed like a worktree outside.
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().canonical().unwrap().join("project");
    let agent = project.join(".kodare/worktrees/TASK-000001");
    fs::create_dir_all(&agent).unwrap();
    fs::create_dir_all(project.join(".git/worktrees/TASK-000001")).unwrap();
    fs::write(
        agent.join(".git"),
        "gitdir: ../../../.git/worktrees/TASK-000001\n",
    )
    .unwrap();
    let records = vec![
        Record {
            path: project.clone(),
            branch: Some("refs/heads/main".into()),
            ..Record::default()
        },
        Record {
            path: agent.clone(),
            branch: Some("refs/heads/task".into()),
            ..Record::default()
        },
    ];
    let w = describe(records, &project, &project.join(".git"));
    assert_eq!(w[0].inside.as_deref(), Some(""));
    assert!(w[1].inside.is_none(), "{:?}", w[1].inside);
    assert!(w[1].browsable);
}

#[test]
fn a_folder_is_a_worktree_only_by_its_own_dot_git() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonical().unwrap();
    let common = base.join("repo/.git");
    fs::create_dir_all(common.join("worktrees/wt")).unwrap();
    let main = base.join("repo");
    assert!(claims_worktree(&main, &common, true));
    assert!(!claims_worktree(&main, &common, false));
    // Any folder a record names is not one: its `.git` must point back to the repository's records.
    let other = base.join("secret");
    fs::create_dir_all(&other).unwrap();
    assert!(!claims_worktree(&other, &common, false));
    fs::write(other.join(".git"), "gitdir: /somewhere/else\n").unwrap();
    assert!(!claims_worktree(&other, &common, false));
    let wt = base.join("wt");
    fs::create_dir_all(&wt).unwrap();
    fs::write(wt.join(".git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();
    assert!(claims_worktree(&wt, &common, false));
    assert!(!claims_worktree(&wt, &common, true));
    // A link named `.git` is not followed for the main worktree.
    let linked = base.join("linked");
    fs::create_dir_all(&linked).unwrap();
    kodare_core::platform::os::symlink(&common, linked.join(".git")).unwrap();
    assert!(!claims_worktree(&linked, &common, true));
}

fn repo() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonical().unwrap();
    let root = base.join("project");
    fs::create_dir(&root).unwrap();
    sh(&root, &["init", "-q"]);
    fs::write(root.join("a.txt"), "a\n").unwrap();
    sh(&root, &["add", "a.txt"]);
    sh(&root, &["commit", "-q", "-m", "one"]);
    (dir, root)
}

#[test]
fn the_repository_worktrees_through_git() {
    let (_d, root) = repo();
    let beside = root.parent().unwrap().join("beside");
    sh(
        &root,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "feature",
            beside.to_str().unwrap(),
        ],
    );
    sh(
        &root,
        &["worktree", "add", "-q", "--detach", "inner", "HEAD"],
    );
    sh(&root, &["worktree", "lock", "--reason", "busy", "inner"]);
    let WorktreeList::Worktrees { worktrees, limited } = worktrees::worktrees(&root).unwrap()
    else {
        panic!("not a worktree list");
    };
    assert!(!limited);
    assert_eq!(worktrees.len(), 3, "{worktrees:?}");
    let by = |name: &str| {
        worktrees
            .iter()
            .find(|w| w.path.ends_with(name))
            .unwrap_or_else(|| panic!("{name}: {worktrees:?}"))
    };
    let main = by("/project");
    assert!(main.main && main.current && main.branch.as_deref() == Some("main"));
    let feature = by("/beside");
    assert!(feature.inside.is_none() && feature.browsable);
    assert_eq!(feature.branch.as_deref(), Some("feature"));
    let inner = by("/inner");
    assert_eq!(inner.inside.as_deref(), Some("inner"));
    assert!(inner.detached && inner.locked.is_some());
    // The outside one can be listed; the inside one and any other folder cannot.
    assert_eq!(
        outside_worktree(&root, &feature.path).unwrap(),
        beside.canonical().unwrap()
    );
    assert!(outside_worktree(&root, &inner.path).is_err());
    assert!(outside_worktree(&root, "/tmp").is_err());
    // From the linked worktree outside, the project's own repository is the same.
    let WorktreeList::Worktrees { worktrees, .. } = worktrees::worktrees(&beside).unwrap() else {
        panic!("not a worktree list");
    };
    assert!(worktrees
        .iter()
        .any(|w| w.current && w.path.ends_with("/beside")));
    // A removed worktree leaves the list.
    sh(
        &root,
        &["worktree", "remove", "--force", beside.to_str().unwrap()],
    );
    let WorktreeList::Worktrees { worktrees, .. } = worktrees::worktrees(&root).unwrap() else {
        panic!("not a worktree list");
    };
    assert_eq!(worktrees.len(), 2);
}

#[test]
fn a_record_naming_another_folder_does_not_make_it_listable() {
    let (_d, root) = repo();
    let other = root.parent().unwrap().join("private");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("key"), "k").unwrap();
    // A crafted record (as an unpacked archive could bring): `.git/worktrees/x/gitdir` naming the folder.
    let record = root.join(".git/worktrees/x");
    fs::create_dir_all(&record).unwrap();
    fs::write(record.join("gitdir"), format!("{}/.git\n", other.display())).unwrap();
    fs::write(record.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(record.join("commondir"), "../..\n").unwrap();
    let WorktreeList::Worktrees { worktrees, .. } = worktrees::worktrees(&root).unwrap() else {
        panic!("not a worktree list");
    };
    let listed = worktrees.iter().find(|w| w.path.ends_with("/private"));
    if let Some(w) = listed {
        assert!(!w.browsable, "{w:?}");
    }
    assert!(outside_worktree(&root, other.to_str().unwrap()).is_err());
}

#[test]
fn not_a_repository_is_a_state() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    assert_eq!(
        worktrees::worktrees(&root).unwrap(),
        WorktreeList::NotRepository
    );
}
