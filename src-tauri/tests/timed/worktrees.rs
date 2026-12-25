//! The worktrees of the project's repository: Git's list parsed, and the guard for one outside the project.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::worktrees::{self, outside_worktree, parse_porcelain, Record, WorktreeList};
use kodare_testkit::git;

#[test]
fn the_records_are_read_with_nul_and_with_line_endings() {
    let lines = "worktree /repo/feature
HEAD 2222
branch refs/heads/feature/x
locked

worktree /gone
HEAD 4444
detached
prunable gitdir file points to non-existent location

worktree /srv/bare.git
bare

worktree /a
future-field yes
HEAD 5555";
    let record = |path: &str, head: &str| Record {
        path: path.into(),
        head: (!head.is_empty()).then(|| head.to_owned()),
        ..Record::default()
    };
    let want = [
        Record {
            branch: Some("refs/heads/feature/x".into()),
            locked: Some(String::new()),
            ..record("/repo/feature", "2222")
        },
        Record {
            detached: true,
            prunable: Some("gitdir file points to non-existent location".into()),
            ..record("/gone", "4444")
        },
        Record {
            bare: true,
            ..record("/srv/bare.git", "")
        },
        // An unknown field is skipped, and the last record needs no end.
        record("/a", "5555"),
    ];
    assert_eq!(parse_porcelain(lines.as_bytes(), false), want);
    let with_nul = lines.replace('\n', "\0");
    assert_eq!(parse_porcelain(with_nul.as_bytes(), true), want);
    // Only with `-z` can a path hold a line ending.
    let odd = parse_porcelain(b"worktree /srv/a\nb\0\0", true);
    assert_eq!(odd, [record("/srv/a\nb", "")]);
}

fn repo() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().canonical().unwrap();
    let root = base.join("project");
    fs::create_dir(&root).unwrap();
    git(&root, &["init", "-q"]);
    fs::write(root.join("a.txt"), "a\n").unwrap();
    git(&root, &["add", "a.txt"]);
    git(&root, &["commit", "-q", "-m", "one"]);
    (dir, root)
}

/// One outside the project can be shown in the file manager: that and no other folder.
#[test]
fn only_a_worktree_outside_the_project_can_be_shown() {
    let (_d, root) = repo();
    let beside = root.parent().unwrap().join("beside");
    let path = beside.to_str().unwrap();
    git(&root, &["worktree", "add", "-q", "-b", "feature", path]);
    git(&root, &["worktree", "add", "-q", "--detach", "inner"]);
    let listed = |from: &Path| match worktrees::worktrees(from).unwrap() {
        WorktreeList::Worktrees { worktrees, .. } => worktrees,
        other => panic!("not a worktree list: {other:?}"),
    };
    let all = listed(&root);
    let inside: Vec<_> = all.iter().map(|w| w.inside.as_deref()).collect();
    assert_eq!(inside, [Some(""), None, Some("inner")]);
    assert!(all[0].main && all[0].current && all[1].browsable);
    let shown = outside_worktree(&root, &all[1].path).unwrap();
    assert_eq!(shown, beside.canonical().unwrap());
    assert!(outside_worktree(&root, &all[2].path).is_err());
    assert!(outside_worktree(&root, "/tmp").is_err());
    let current: Vec<_> = listed(&beside).iter().map(|w| w.current).collect();
    assert_eq!(current, [false, true, false]);
}

/// A crafted record, as an unpacked archive could bring: `.git/worktrees/x/gitdir` naming a repository elsewhere.
#[test]
fn a_record_naming_another_folder_does_not_make_it_listable() {
    let (_d, root) = repo();
    let other = root.parent().unwrap().join("private");
    fs::create_dir(&other).unwrap();
    git(&other, &["init", "-q"]);
    let record = root.join(".git/worktrees/x");
    fs::create_dir_all(&record).unwrap();
    fs::write(record.join("gitdir"), format!("{}/.git\n", other.display())).unwrap();
    fs::write(record.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(record.join("commondir"), "../..\n").unwrap();
    let WorktreeList::Worktrees { worktrees, .. } = worktrees::worktrees(&root).unwrap() else {
        panic!("not a worktree list");
    };
    assert!(Path::new(&worktrees[1].path).ends_with("private"));
    assert!(!worktrees[1].browsable);
    assert!(outside_worktree(&root, other.to_str().unwrap()).is_err());
}
