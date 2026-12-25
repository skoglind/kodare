#[cfg(target_os = "linux")]
use crate::support;

use kodare_core::platform::os::symlink;
#[cfg(target_os = "linux")]
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::fs::ops::{create_dir, create_file, move_entry, rename};
use kodare_lib::fs::read::{read_file, FileContent};
use kodare_lib::fs::write::{write_file, ExpectedBaseline, WriteOutcome};
use kodare_lib::platform::trash::trash;
#[cfg(target_os = "linux")]
use kodare_lib::platform::trash::{topdir_trash, trash_to, Target};

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    base: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    std::fs::create_dir_all(root.join("sub/deep")).unwrap();
    std::fs::create_dir_all(root.join("other")).unwrap();
    std::fs::write(root.join("a.md"), "a\n").unwrap();
    std::fs::write(root.join("sub/b.txt"), "b\n").unwrap();
    std::fs::create_dir_all(base.join("outside")).unwrap();
    std::fs::write(base.join("outside/secret"), "secret\n").unwrap();
    Tree {
        _tmp: tmp,
        root,
        base,
    }
}

fn kind<T: std::fmt::Debug>(r: Result<T, AppError>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.kind(),
    }
}

fn p(s: &str) -> &Path {
    Path::new(s)
}

fn copy(root: &Path, rel: &Path, to_dir: &Path) -> Result<String, AppError> {
    let copied = kodare_lib::fs::ops::copy(root, rel, to_dir)?;
    assert!(copied.left_out.is_empty());
    Ok(copied.path)
}

/// A copy beside the original.
fn duplicate(root: &Path, rel: &Path) -> Result<String, AppError> {
    copy(root, rel, rel.parent().unwrap_or(p("")))
}

fn expected_of(root: &Path, rel: &str) -> ExpectedBaseline {
    match read_file(root, p(rel)).unwrap() {
        FileContent::Text { baseline, .. } => ExpectedBaseline {
            mtime_ns: baseline.mtime_ns,
            size: baseline.size,
            sha256: baseline.sha256,
        },
        other => panic!("{other:?}"),
    }
}

#[test]
fn creating_replaces_nothing_and_stays_inside() {
    let t = tree();
    create_file(&t.root, p("sub"), "new.md").unwrap();
    for bad in ["", ".", "..", "a/b", "a\0b"] {
        assert_eq!(kind(create_file(&t.root, p("sub"), bad)), "InvalidName");
        assert_eq!(kind(create_dir(&t.root, p("sub"), bad)), "InvalidName");
    }
    // A dangling link at the name is an existing entry: never followed out of the root.
    symlink(t.base.join("outside/new"), t.root.join("trap")).unwrap();
    for taken in ["a.md", "trap"] {
        assert_eq!(kind(create_file(&t.root, p(""), taken)), "AlreadyExists");
        assert_eq!(kind(create_dir(&t.root, p(""), taken)), "AlreadyExists");
    }
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"a\n");
    assert!(!t.base.join("outside/new").exists());
    assert_eq!(kind(create_file(&t.root, p(".."), "x")), "OutsideRoot");
}

// Also a link to a directory, into that directory.
#[test]
fn moving_a_link_moves_the_link() {
    let t = tree();
    symlink("sub", t.root.join("to-sub")).unwrap();
    symlink(t.base.join("outside"), t.root.join("out")).unwrap();
    assert_eq!(
        move_entry(&t.root, p("to-sub"), p("sub")).unwrap(),
        "sub/to-sub"
    );
    assert!(std::fs::symlink_metadata(t.root.join("sub/to-sub"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        move_entry(&t.root, p("out"), p("other")).unwrap(),
        "other/out"
    );
    assert!(t.base.join("outside/secret").exists());
    // But moving into a directory reached through a link outside is refused.
    assert_eq!(
        kind(move_entry(&t.root, p("a.md"), p("other/out"))),
        "OutsideRoot"
    );
}

#[test]
fn copy_and_duplicate_never_overwrite() {
    let t = tree();
    assert_eq!(duplicate(&t.root, p("a.md")).unwrap(), "a copy.md");
    assert_eq!(duplicate(&t.root, p("a.md")).unwrap(), "a copy 2.md");
    std::fs::write(t.root.join("other/b.txt"), "changed").unwrap();
    let onto = copy(&t.root, p("sub/b.txt"), p("other"));
    assert_eq!(kind(onto), "AlreadyExists");
    let kept = std::fs::read(t.root.join("other/b.txt")).unwrap();
    assert_eq!(kept, b"changed");
    // Into its own subtree it would never end.
    assert_eq!(kind(copy(&t.root, p("sub"), p("sub/deep"))), "Invalid");
}

// Into an isolated XDG_DATA_HOME; restorable, never deleted.
#[cfg(target_os = "linux")] // the freedesktop trash (macOS: the system's Trash, never touched by tests)
#[test]
fn trash_moves_to_the_desktop_trash() {
    let t = tree();
    let data = t.base.join("data");
    std::fs::create_dir(&data).unwrap();
    trash(&t.root, p("a.md"), &data).unwrap();
    assert!(!t.root.join("a.md").exists());
    assert_eq!(
        std::fs::read(data.join("Trash/files/a.md")).unwrap(),
        b"a\n"
    );
    let info = std::fs::read_to_string(data.join("Trash/info/a.md.trashinfo")).unwrap();
    assert!(info.starts_with(&format!(
        "[Trash Info]\nPath={}\nDeletionDate=",
        t.root.join("a.md").display()
    )));
    // A second item with the same name gets a free name.
    std::fs::write(t.root.join("a.md"), "again").unwrap();
    trash(&t.root, p("a.md"), &data).unwrap();
    assert_eq!(
        std::fs::read(data.join("Trash/files/a.md.2")).unwrap(),
        b"again"
    );
    assert!(data.join("Trash/info/a.md.2.trashinfo").exists());
    // The link itself, not its target.
    symlink(t.base.join("outside/secret"), t.root.join("out")).unwrap();
    trash(&t.root, p("out"), &data).unwrap();
    assert!(std::fs::symlink_metadata(data.join("Trash/files/out"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::read(t.base.join("outside/secret")).unwrap(),
        b"secret\n"
    );
    for (rel, want) in [
        ("", "Invalid"),
        (".", "Invalid"),
        ("../outside/secret", "OutsideRoot"),
    ] {
        assert_eq!(kind(trash(&t.root, p(rel), &data)), want, "{rel}");
    }
}

#[test]
fn write_with_a_matching_baseline() {
    let t = tree();
    let expected = expected_of(&t.root, "a.md");
    let ino_before = kodare_core::platform::os::identity(&t.root.join("a.md")).unwrap();
    let baseline = match write_file(&t.root, p("a.md"), "new\n", Some(&expected), false).unwrap() {
        WriteOutcome::Saved { baseline } => baseline,
        other => panic!("{other:?}"),
    };
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"new\n");
    // Atomic: a new inode replaced the old one.
    assert_ne!(
        kodare_core::platform::os::identity(&t.root.join("a.md")).unwrap(),
        ino_before
    );
    let reread = expected_of(&t.root, "a.md");
    assert_eq!(
        (baseline.mtime_ns, baseline.size, baseline.sha256),
        (reread.mtime_ns, reread.size, reread.sha256)
    );
    // No temp files left behind.
    let names: Vec<_> = std::fs::read_dir(&t.root)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert!(
        names.iter().all(|n| !n.to_string_lossy().contains(".tmp-")),
        "{names:?}"
    );
}

// A changed or deleted file is a conflict, disk untouched; force overrides.
#[test]
fn write_conflicts() {
    let t = tree();
    let expected = expected_of(&t.root, "a.md");
    std::fs::write(t.root.join("a.md"), "changed by claude\n").unwrap();
    match write_file(&t.root, p("a.md"), "mine\n", Some(&expected), false).unwrap() {
        WriteOutcome::Conflict { current: Some(c) } => assert_eq!(c.size, 18),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        std::fs::read(t.root.join("a.md")).unwrap(),
        b"changed by claude\n"
    );
    assert!(matches!(
        write_file(&t.root, p("a.md"), "mine\n", Some(&expected), true).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"mine\n");
    // Deleted on disk: conflict without a current baseline; saving without a baseline recreates it.
    let expected = expected_of(&t.root, "a.md");
    std::fs::remove_file(t.root.join("a.md")).unwrap();
    assert!(matches!(
        write_file(&t.root, p("a.md"), "x", Some(&expected), false).unwrap(),
        WriteOutcome::Conflict { current: None }
    ));
    assert!(matches!(
        write_file(&t.root, p("a.md"), "back\n", None, false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"back\n");
}

// To the target, and the link stays; never outside the root.
#[test]
fn write_through_links() {
    let t = tree();
    symlink("sub/b.txt", t.root.join("link.txt")).unwrap();
    kodare_core::platform::os::set_mode(t.root.join("sub/b.txt"), 0o640).unwrap();
    let expected = expected_of(&t.root, "link.txt");
    assert!(matches!(
        write_file(&t.root, p("link.txt"), "via link\n", Some(&expected), false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    #[cfg(unix)]
    assert_eq!(
        kodare_core::platform::os::mode_of(&std::fs::metadata(t.root.join("sub/b.txt")).unwrap())
            & 0o777,
        0o640
    );
    assert!(std::fs::symlink_metadata(t.root.join("link.txt"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::read(t.root.join("sub/b.txt")).unwrap(),
        b"via link\n"
    );
    symlink(t.base.join("outside/secret"), t.root.join("out")).unwrap();
    symlink(t.base.join("outside/new"), t.root.join("dangling-out")).unwrap();
    assert_eq!(
        kind(write_file(&t.root, p("out"), "x", None, true)),
        "OutsideRoot"
    );
    assert_eq!(
        kind(write_file(&t.root, p("dangling-out"), "x", None, true)),
        "OutsideRoot"
    );
    assert_eq!(
        kind(write_file(&t.root, p("../outside/secret"), "x", None, true)),
        "OutsideRoot"
    );
    assert_eq!(
        std::fs::read(t.base.join("outside/secret")).unwrap(),
        b"secret\n"
    );
    assert!(!t.base.join("outside/new").exists());
}

#[test]
fn a_save_without_baseline_never_overwrites() {
    let t = tree();
    match write_file(&t.root, p("a.md"), "x", None, false).unwrap() {
        WriteOutcome::Conflict { current: Some(c) } => assert_eq!(c.size, 2),
        other => panic!("{other:?}"),
    }
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"a\n");
}

// The clash is a dangling link: `exists()` would say false, only RENAME_NOREPLACE refuses it.
#[test]
fn renames_never_replace_a_dangling_link() {
    let t = tree();
    symlink("nowhere", t.root.join("taken")).unwrap();
    assert_eq!(kind(rename(&t.root, p("a.md"), "taken")), "AlreadyExists");
    symlink("nowhere", t.root.join("other/a.md")).unwrap();
    assert_eq!(
        kind(move_entry(&t.root, p("a.md"), p("other"))),
        "AlreadyExists"
    );
    assert!(std::fs::symlink_metadata(t.root.join("taken"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert!(t.root.join("a.md").exists());
}

// The trash of another file system (a project at a drive's top): a relative `Path=`, and a hostile
// `.Trash-$uid` committed in a repository is never followed.
#[cfg(target_os = "linux")] // the freedesktop trash
#[test]
fn file_system_trash() {
    let t = tree();
    // SAFETY: getuid never fails.
    let uid = unsafe { libc::getuid() };
    trash_to(&t.root, p("a.md"), Target::Topdir(&t.base)).unwrap();
    let dir = t.base.join(format!(".Trash-{uid}"));
    assert_eq!(std::fs::read(dir.join("files/a.md")).unwrap(), b"a\n");
    let info = std::fs::read_to_string(dir.join("info/a.md.trashinfo")).unwrap();
    assert!(info.contains("\nPath=proj/a.md\n"), "{info}");
    assert_eq!(
        kodare_core::platform::os::mode_of(&std::fs::metadata(&dir).unwrap()) & 0o777,
        0o700
    );

    // `.Trash-$uid` as a link: refused, nothing created at the link's target.
    let top = t.base.join("top-link");
    std::fs::create_dir_all(top.join("evil")).unwrap();
    symlink(top.join("evil"), top.join(format!(".Trash-{uid}"))).unwrap();
    assert!(topdir_trash(&top).is_err());
    assert!(!top.join("evil/files").exists());
    // `files/` as a link inside a real `.Trash-$uid`: refused.
    let top = t.base.join("top-files");
    std::fs::create_dir_all(top.join(format!(".Trash-{uid}/info"))).unwrap();
    std::fs::create_dir_all(top.join("autostart")).unwrap();
    symlink(
        top.join("autostart"),
        top.join(format!(".Trash-{uid}/files")),
    )
    .unwrap();
    assert!(topdir_trash(&top).is_err());
    // A shared `.Trash` is used only when it is sticky.
    let top = t.base.join("top-shared");
    std::fs::create_dir_all(top.join(".Trash")).unwrap();
    kodare_core::platform::os::set_mode(top.join(".Trash"), 0o1777).unwrap();
    assert_eq!(
        topdir_trash(&top).unwrap(),
        top.join(format!(".Trash/{uid}"))
    );
    let top = t.base.join("top-plain");
    std::fs::create_dir_all(top.join(".Trash")).unwrap();
    assert_eq!(
        topdir_trash(&top).unwrap(),
        top.join(format!(".Trash-{uid}"))
    );
}

// In the Kodare layout the AI workspace's folders live in `.kodare/`: what lies two or more levels
// below it is an ordinary entry; `.kodare/` itself, what lies directly in it and `prompts/` are
// not, also reached through links.
#[test]
fn entries_below_the_kodare_folders_can_be_changed() {
    let t = tree();
    let k = t.root.join(".kodare");
    for dir in ["tasks", "workspace/notes", "prompts"] {
        std::fs::create_dir_all(k.join(dir)).unwrap();
    }
    for file in [
        "project.json",
        "tasks/TASK-000001.md",
        "tasks/TASK-000002.md",
        "workspace/notes/a.md",
        "prompts/init.md",
    ] {
        std::fs::write(k.join(file), "x\n").unwrap();
    }
    symlink(".", t.root.join("self")).unwrap();
    // Other names for `.kodare/` and `prompts/` inside the root.
    symlink("..", k.join("workspace/up")).unwrap();
    symlink(".kodare/prompts", t.root.join("plink")).unwrap();
    let data = t.base.join("data");
    std::fs::create_dir(&data).unwrap();

    // Two or more levels down.
    let moved = move_entry(&t.root, p(".kodare/workspace/notes/a.md"), p("sub"));
    assert_eq!(moved.unwrap(), "sub/a.md");
    rename(&t.root, p(".kodare/tasks/TASK-000001.md"), "T1.md").unwrap();

    // Refused: `.kodare/`, what lies directly in it and `prompts/`, under each name.
    for rel in [
        ".kodare",
        ".kodare/project.json",
        ".kodare/tasks",
        ".kodare/prompts/init.md",
        "self/.kodare",
        "self/.kodare/project.json",
        "self/.kodare/prompts/init.md",
        ".kodare/workspace/up/project.json",
        ".kodare/workspace/up/prompts",
        "plink/init.md",
    ] {
        assert_eq!(kind(rename(&t.root, p(rel), "x")), "Invalid", "{rel}");
        assert_eq!(
            kind(move_entry(&t.root, p(rel), p("sub"))),
            "Invalid",
            "{rel}"
        );
        assert_eq!(kind(trash(&t.root, p(rel), &data)), "Invalid", "{rel}");
    }
    assert!(k.join("project.json").is_file() && k.join("prompts/init.md").is_file());
    assert!(k.join("tasks").is_dir() && k.join("workspace").is_dir());

    // Nothing goes directly into `.kodare/` or into `prompts/`, under any name; a duplicate there is such a copy.
    for to in [
        ".kodare",
        ".kodare/prompts",
        "self/.kodare",
        ".kodare/workspace/up",
        "plink",
    ] {
        assert_eq!(
            kind(move_entry(&t.root, p("a.md"), p(to))),
            "Invalid",
            "{to}"
        );
        assert_eq!(kind(copy(&t.root, p("a.md"), p(to))), "Invalid", "{to}");
    }
    assert!(t.root.join("a.md").is_file() && !k.join("a.md").exists());
}

// A conflict writes nothing and backs up nothing; a new file needs no backup.
#[test]
fn a_save_backs_up_what_it_replaces_and_stops_without_a_backup() {
    use kodare_lib::fs::backup::{project_scope, Store};
    use kodare_lib::fs::write::write_file_backed_up;
    let t = tree();
    let store = Store::at(t.base.join("backups"));
    let scope = project_scope(&t.root);
    let expected = expected_of(&t.root, "a.md");
    let saved = write_file_backed_up(
        &t.root,
        p("a.md"),
        "new\n",
        Some(&expected),
        false,
        Some(&store),
    );
    assert!(matches!(saved, Ok(WriteOutcome::Saved { .. })), "{saved:?}");
    let list = store.list(&scope, p("a.md")).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(
        store.read(&scope, p("a.md"), &list[0].name).unwrap(),
        b"a\n"
    );

    // A conflict: nothing written, no backup.
    let stale = write_file_backed_up(
        &t.root,
        p("a.md"),
        "x\n",
        Some(&expected),
        false,
        Some(&store),
    );
    assert!(matches!(stale, Ok(WriteOutcome::Conflict { .. })));
    assert_eq!(store.list(&scope, p("a.md")).unwrap().len(), 1);

    // The backup folder is unusable (a file where it should be): the save fails, the file is unchanged.
    let broken = Store::at(t.base.join("outside/secret"));
    let expected = expected_of(&t.root, "a.md");
    let failed = write_file_backed_up(
        &t.root,
        p("a.md"),
        "lost\n",
        Some(&expected),
        false,
        Some(&broken),
    );
    // A distinct error: the page offers "Save without backup" for it.
    let err = failed.unwrap_err();
    assert_eq!(err.kind(), "BackupFailed");
    assert!(
        err.to_string().contains("could not make a backup of a.md"),
        "{err}"
    );
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"new\n");
}

/// Two real ones: a folder on /dev/shm, a tmpfs, and one under the build folder.
#[cfg(target_os = "linux")]
fn two_file_systems() -> Option<[tempfile::TempDir; 2]> {
    use std::os::unix::fs::MetadataExt;
    let one = tempfile::Builder::new().tempdir_in("/dev/shm");
    if !support::need_that(one.is_ok(), "a writable /dev/shm") {
        return None;
    }
    let both = [
        one.unwrap(),
        tempfile::Builder::new()
            .tempdir_in(env!("CARGO_TARGET_TMPDIR"))
            .unwrap(),
    ];
    let [a, b] = both
        .each_ref()
        .map(|d| std::fs::metadata(d.path()).unwrap().dev());
    support::need_that(
        a != b,
        "/dev/shm and the build folder on different file systems",
    )
    .then_some(both)
}

// Never by a copy and a deletion, also where the file system has no rename that refuses to replace.
#[cfg(target_os = "linux")]
#[test]
fn a_move_to_another_file_system_is_refused_and_changes_neither_side() {
    use kodare_core::platform::sys::{AsFd, EXDEV, O_DIRECTORY};
    use kodare_lib::fs::beneath::{move_new, open_path, with_file_system, Lacks};
    let Some([here, there]) = two_file_systems() else {
        return;
    };
    std::fs::write(here.path().join("a.md"), "keep").unwrap();
    std::fs::create_dir(here.path().join("folder")).unwrap();
    std::fs::write(here.path().join("folder/b.md"), "keep too").unwrap();
    let [from, to] = [&here, &there].map(|d| open_path(d.path(), O_DIRECTORY).unwrap());
    for lacks in [Lacks::Nothing, Lacks::NoReplace, Lacks::NoReplaceAndLinks] {
        for name in ["a.md", "folder"].map(OsStr::new) {
            let moved = with_file_system(lacks, || move_new(from.as_fd(), name, to.as_fd(), name));
            let error = moved.unwrap_err();
            assert_eq!(error.raw_os_error(), Some(EXDEV), "{lacks:?} {name:?}");
        }
        let text = |rel: &str| std::fs::read_to_string(here.path().join(rel)).unwrap();
        assert_eq!(
            (text("a.md"), text("folder/b.md")),
            ("keep".into(), "keep too".into())
        );
        let left = std::fs::read_dir(there.path()).unwrap().count();
        assert_eq!(left, 0, "{lacks:?}");
    }
}

#[test]
fn backups_follow_the_files_of_a_moved_folder() {
    use kodare_lib::fs::backup::{project_scope, Store};
    let t = tree();
    let store = Store::at(t.base.join("backups"));
    let scope = project_scope(&t.root);
    for name in ["docs/x/n.md", "b.md", "c.md"] {
        let from = t.root.join("a.md");
        store.backup(&scope, p(name), &from).unwrap();
    }
    let kept = |name: &str| store.list(&scope, p(name)).unwrap().len();
    assert_eq!(store.follow_rename(&scope, p("docs"), p("archive/docs")), 1);
    assert_eq!((kept("archive/docs/x/n.md"), kept("docs/x/n.md")), (1, 0));
    // A name that already has backups keeps both sets apart.
    assert_eq!(store.follow_rename(&scope, p("b.md"), p("c.md")), 0);
    assert_eq!((kept("b.md"), kept("c.md")), (1, 1));
}

/// NFS and some FUSE file systems cannot rename without replacing; the rest of the program must not notice.
#[test]
fn moves_work_and_never_replace_where_the_file_system_lacks_a_rename_that_refuses() {
    use kodare_lib::fs::beneath::{with_file_system, Lacks};
    for lacks in [Lacks::NoReplace, Lacks::NoReplaceAndLinks] {
        let t = tree();
        with_file_system(lacks, || {
            assert_eq!(kind(rename(&t.root, p("a.md"), "b.md")), "ok", "{lacks:?}");
            assert_eq!(kind(rename(&t.root, p("sub"), "other")), "AlreadyExists");
            assert_eq!(kind(move_entry(&t.root, p("sub"), p("other"))), "ok");
            create_file(&t.root, p(""), "b.txt").unwrap();
            let onto = move_entry(&t.root, p("b.txt"), p("other/sub"));
            assert_eq!(kind(onto), "AlreadyExists");
            let new = |text: &str| write_file(&t.root, p("new.md"), text, None, false).unwrap();
            assert!(matches!(new("first"), WriteOutcome::Saved { .. }));
            assert!(matches!(new("second"), WriteOutcome::Conflict { .. }));
            #[cfg(target_os = "linux")]
            {
                let data = t.base.join("data");
                trash(&t.root, p("other"), &data).unwrap();
                trash(&t.root, p("b.md"), &data).unwrap();
                assert!(data.join("Trash/files/other/sub/b.txt").is_file());
                assert!(data.join("Trash/files/b.md").is_file());
            }
        });
        let text = |rel: &str| std::fs::read_to_string(t.root.join(rel)).unwrap();
        assert_eq!(
            (text("new.md"), text("b.txt")),
            ("first".into(), String::new())
        );
    }
}
