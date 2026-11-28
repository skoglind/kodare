//! Writing and file operations on temporary trees (AC-M3-03, -04, -05, -08, -28, -29; D-029, D-035).

use std::ffi::OsStr;
use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

use kodare_lib::error::AppError;
use kodare_lib::fs::ops::MAX_COPY_ENTRIES;
use kodare_lib::fs::ops::{
    copy, create_dir, create_file, duplicate, duplicate_name, move_entry, rename,
};
use kodare_lib::fs::read::{read_file, FileContent};
use kodare_lib::fs::trash::{topdir_trash, trash, trash_info, trash_to, Target};
use kodare_lib::fs::write::{write_file, ExpectedBaseline, WriteOutcome};

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    base: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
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

// AC-M3-03
#[test]
fn create_files_and_directories() {
    let t = tree();
    assert_eq!(
        create_file(&t.root, p("sub"), "new.md").unwrap(),
        "sub/new.md"
    );
    assert_eq!(std::fs::read(t.root.join("sub/new.md")).unwrap(), b"");
    assert_eq!(create_dir(&t.root, p(""), "docs").unwrap(), "docs");
    assert!(t.root.join("docs").is_dir());
    for bad in ["", ".", "..", "a/b", "a\0b"] {
        assert_eq!(
            kind(create_file(&t.root, p("sub"), bad)),
            "InvalidName",
            "{bad:?}"
        );
        assert_eq!(
            kind(create_dir(&t.root, p("sub"), bad)),
            "InvalidName",
            "{bad:?}"
        );
    }
    // Existing names are refused, the file is untouched.
    assert_eq!(kind(create_file(&t.root, p(""), "a.md")), "AlreadyExists");
    assert_eq!(kind(create_dir(&t.root, p(""), "a.md")), "AlreadyExists");
    assert_eq!(kind(create_file(&t.root, p(""), "sub")), "AlreadyExists");
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"a\n");
    // A dangling link at the name is an existing entry: never followed out of the root.
    symlink(t.base.join("outside/new"), t.root.join("trap")).unwrap();
    assert_eq!(kind(create_file(&t.root, p(""), "trap")), "AlreadyExists");
    assert!(!t.base.join("outside/new").exists());
    assert_eq!(kind(create_file(&t.root, p(".."), "x")), "OutsideRoot");
    assert_eq!(kind(create_file(&t.root, p("a.md"), "x")), "NotADirectory");
}

// AC-M3-04
#[test]
fn rename_within_a_directory() {
    let t = tree();
    assert_eq!(rename(&t.root, p("a.md"), "a.txt").unwrap(), "a.txt");
    assert!(t.root.join("a.txt").exists() && !t.root.join("a.md").exists());
    assert_eq!(rename(&t.root, p("sub"), "src").unwrap(), "src");
    assert_eq!(
        rename(&t.root, p("src/b.txt"), "c.txt").unwrap(),
        "src/c.txt"
    );
    // Same name: nothing to do.
    assert_eq!(rename(&t.root, p("a.txt"), "a.txt").unwrap(), "a.txt");
    for bad in ["", ".", "..", "x/y", "../a"] {
        assert_eq!(
            kind(rename(&t.root, p("a.txt"), bad)),
            "InvalidName",
            "{bad:?}"
        );
    }
    std::fs::write(t.root.join("taken"), "keep").unwrap();
    assert_eq!(kind(rename(&t.root, p("a.txt"), "taken")), "AlreadyExists");
    assert_eq!(std::fs::read(t.root.join("taken")).unwrap(), b"keep");
    assert_eq!(kind(rename(&t.root, p(""), "x")), "Invalid");
    assert_eq!(
        kind(rename(&t.root, p("../outside/secret"), "x")),
        "OutsideRoot"
    );
    assert_eq!(kind(rename(&t.root, p("missing"), "x")), "NotFound");
}

// AC-M3-04: a link is renamed itself, also when it points outside.
#[test]
fn renaming_a_link_renames_the_link() {
    let t = tree();
    symlink(t.base.join("outside/secret"), t.root.join("out")).unwrap();
    symlink("sub", t.root.join("in")).unwrap();
    assert_eq!(rename(&t.root, p("out"), "out2").unwrap(), "out2");
    assert!(std::fs::symlink_metadata(t.root.join("out2"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert!(t.base.join("outside/secret").exists());
    assert_eq!(rename(&t.root, p("in"), "in2").unwrap(), "in2");
    assert!(t.root.join("sub").is_dir());
    // Inside a linked directory the entry's own parent is used.
    assert_eq!(
        rename(&t.root, p("in2/b.txt"), "c.txt").unwrap(),
        "in2/c.txt"
    );
    assert!(t.root.join("sub/c.txt").exists());
}

// AC-M3-28
#[test]
fn move_into_another_directory() {
    let t = tree();
    assert_eq!(
        move_entry(&t.root, p("a.md"), p("sub")).unwrap(),
        "sub/a.md"
    );
    assert!(t.root.join("sub/a.md").exists());
    assert_eq!(
        move_entry(&t.root, p("sub/deep"), p("other")).unwrap(),
        "other/deep"
    );
    // Clash: nothing changes.
    std::fs::write(t.root.join("other/b.txt"), "other").unwrap();
    assert_eq!(
        kind(move_entry(&t.root, p("sub/b.txt"), p("other"))),
        "AlreadyExists"
    );
    assert_eq!(std::fs::read(t.root.join("other/b.txt")).unwrap(), b"other");
    assert!(t.root.join("sub/b.txt").exists());
    // Into itself / its own subtree, the root, outside.
    assert_eq!(kind(move_entry(&t.root, p("other"), p("other"))), "Invalid");
    assert_eq!(
        kind(move_entry(&t.root, p("other"), p("other/deep"))),
        "Invalid"
    );
    assert_eq!(kind(move_entry(&t.root, p(""), p("sub"))), "Invalid");
    assert_eq!(
        kind(move_entry(&t.root, p("sub/b.txt"), p(".."))),
        "OutsideRoot"
    );
    assert_eq!(
        kind(move_entry(&t.root, p("../outside/secret"), p("sub"))),
        "OutsideRoot"
    );
    assert_eq!(
        kind(move_entry(&t.root, p("sub/b.txt"), p("sub/a.md"))),
        "NotADirectory"
    );
    // Same directory: nothing to do.
    assert_eq!(
        move_entry(&t.root, p("sub/b.txt"), p("sub")).unwrap(),
        "sub/b.txt"
    );
}

// AC-M3-28: links move as links, also a link to a directory into that directory.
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

// AC-M3-29 / D-035
#[test]
fn duplicate_names() {
    let n = |name: &str, i: usize, dir: bool| {
        duplicate_name(OsStr::new(name), i, dir)
            .into_string()
            .unwrap()
    };
    assert_eq!(n("a.txt", 1, false), "a copy.txt");
    assert_eq!(n("a.txt", 2, false), "a copy 2.txt");
    assert_eq!(n("a.tar.gz", 1, false), "a.tar copy.gz");
    assert_eq!(n("Makefile", 1, false), "Makefile copy");
    assert_eq!(n(".env", 1, false), ".env copy");
    assert_eq!(n("src", 1, true), "src copy");
    assert_eq!(n("v1.2", 3, true), "v1.2 copy 3");
}

// AC-M3-29
#[test]
fn copy_and_duplicate_never_overwrite() {
    let t = tree();
    assert_eq!(duplicate(&t.root, p("a.md")).unwrap(), "a copy.md");
    assert_eq!(duplicate(&t.root, p("a.md")).unwrap(), "a copy 2.md");
    assert_eq!(std::fs::read(t.root.join("a copy 2.md")).unwrap(), b"a\n");
    assert_eq!(duplicate(&t.root, p("sub")).unwrap(), "sub copy");
    assert_eq!(
        std::fs::read(t.root.join("sub copy/b.txt")).unwrap(),
        b"b\n"
    );
    assert!(t.root.join("sub copy/deep").is_dir());
    // Copy into its own folder uses the duplicate name; elsewhere the name is kept, a clash refused.
    assert_eq!(
        copy(&t.root, p("sub/b.txt"), p("sub")).unwrap(),
        "sub/b copy.txt"
    );
    assert_eq!(
        copy(&t.root, p("sub/b.txt"), p("other")).unwrap(),
        "other/b.txt"
    );
    std::fs::write(t.root.join("other/b.txt"), "changed").unwrap();
    assert_eq!(
        kind(copy(&t.root, p("sub/b.txt"), p("other"))),
        "AlreadyExists"
    );
    assert_eq!(
        std::fs::read(t.root.join("other/b.txt")).unwrap(),
        b"changed"
    );
    // A folder into its own subtree is refused; the root and outside paths too.
    assert_eq!(kind(copy(&t.root, p("sub"), p("sub/deep"))), "Invalid");
    assert_eq!(
        kind(copy(&t.root, p("../outside/secret"), p("sub"))),
        "OutsideRoot"
    );
    assert_eq!(kind(copy(&t.root, p("a.md"), p(".."))), "OutsideRoot");
    assert_eq!(kind(duplicate(&t.root, p(""))), "Invalid");
}

// AC-M3-29: links are copied as links, never followed; modes are kept.
#[test]
fn copies_keep_links_and_modes() {
    let t = tree();
    std::fs::create_dir(t.root.join("pkg")).unwrap();
    symlink(t.base.join("outside/secret"), t.root.join("pkg/out")).unwrap();
    symlink(t.base.join("outside"), t.root.join("pkg/out-dir")).unwrap();
    std::fs::write(t.root.join("pkg/run.sh"), "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(
        t.root.join("pkg/run.sh"),
        std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    assert_eq!(duplicate(&t.root, p("pkg")).unwrap(), "pkg copy");
    let copied = t.root.join("pkg copy");
    assert_eq!(
        std::fs::read_link(copied.join("out")).unwrap(),
        t.base.join("outside/secret")
    );
    assert!(std::fs::symlink_metadata(copied.join("out-dir"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::metadata(copied.join("run.sh"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o755
    );
    // A link itself (to a file outside) is duplicated as a link.
    assert_eq!(duplicate(&t.root, p("pkg/out")).unwrap(), "pkg/out copy");
    assert!(std::fs::symlink_metadata(t.root.join("pkg/out copy"))
        .unwrap()
        .file_type()
        .is_symlink());
}

// AC-M3-05 / D-029: trashed into an isolated XDG_DATA_HOME, restorable, never deleted.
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
    // Folders and links (the link itself, not its target).
    trash(&t.root, p("sub"), &data).unwrap();
    assert!(data.join("Trash/files/sub/b.txt").exists());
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
    // The root and outside paths are refused.
    assert_eq!(kind(trash(&t.root, p(""), &data)), "Invalid");
    assert_eq!(kind(trash(&t.root, p("."), &data)), "Invalid");
    assert_eq!(
        kind(trash(&t.root, p("../outside/secret"), &data)),
        "OutsideRoot"
    );
    assert!(t.root.is_dir());
}

#[test]
fn trash_info_encodes_the_path() {
    let info = trash_info(Path::new("/home/u/my dir/å%.txt"), "2026-11-25T20:00:00");
    assert_eq!(
        info,
        "[Trash Info]\nPath=/home/u/my%20dir/%C3%A5%25.txt\nDeletionDate=2026-11-25T20:00:00\n"
    );
}

// AC-M3-08
#[test]
fn write_with_a_matching_baseline() {
    let t = tree();
    std::fs::set_permissions(t.root.join("a.md"), std::fs::Permissions::from_mode(0o640)).unwrap();
    let expected = expected_of(&t.root, "a.md");
    let ino_before = std::fs::metadata(t.root.join("a.md")).unwrap().ino();
    let baseline = match write_file(&t.root, p("a.md"), "new\n", Some(&expected), false).unwrap() {
        WriteOutcome::Saved { baseline } => baseline,
        other => panic!("{other:?}"),
    };
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"new\n");
    // Atomic: a new inode replaced the old one; mode kept; baseline describes the new content.
    let meta = std::fs::metadata(t.root.join("a.md")).unwrap();
    assert_ne!(meta.ino(), ino_before);
    assert_eq!(meta.permissions().mode() & 0o777, 0o640);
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

// AC-M3-08 / ADR-0004: a changed or deleted file is a conflict, disk untouched; force overrides.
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
    // Only a touch (same content, new mtime) is no conflict.
    let expected = expected_of(&t.root, "a.md");
    std::fs::write(t.root.join("a.md"), "back\n").unwrap();
    assert!(matches!(
        write_file(&t.root, p("a.md"), "v2\n", Some(&expected), false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
}

// AC-M3-08: through a link to its target, the link stays; never outside the root.
#[test]
fn write_through_links() {
    let t = tree();
    symlink("sub/b.txt", t.root.join("link.txt")).unwrap();
    std::fs::set_permissions(
        t.root.join("sub/b.txt"),
        std::fs::Permissions::from_mode(0o640),
    )
    .unwrap();
    let expected = expected_of(&t.root, "link.txt");
    assert!(matches!(
        write_file(&t.root, p("link.txt"), "via link\n", Some(&expected), false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    assert_eq!(
        std::fs::metadata(t.root.join("sub/b.txt"))
            .unwrap()
            .permissions()
            .mode()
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
    // A missing directory is not created; a directory is not a file.
    assert_eq!(
        kind(write_file(&t.root, p("nope/x.md"), "x", None, false)),
        "NotFound"
    );
    assert_eq!(
        kind(write_file(&t.root, p("sub"), "x", None, false)),
        "Invalid"
    );
}

// F-T-M3-02-05: without a baseline a save only creates; an existing file is a conflict. With a baseline + force a
// deleted file is recreated.
#[test]
fn a_save_without_baseline_never_overwrites() {
    let t = tree();
    match write_file(&t.root, p("a.md"), "x", None, false).unwrap() {
        WriteOutcome::Conflict { current: Some(c) } => assert_eq!(c.size, 2),
        other => panic!("{other:?}"),
    }
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"a\n");
    assert!(matches!(
        write_file(&t.root, p("sub/new.md"), "new", None, false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    let expected = expected_of(&t.root, "a.md");
    std::fs::remove_file(t.root.join("a.md")).unwrap();
    assert!(matches!(
        write_file(&t.root, p("a.md"), "again", Some(&expected), true).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"again");
    // The content limit.
    let huge = "a".repeat(50 * 1024 * 1024 + 1);
    assert_eq!(
        kind(write_file(&t.root, p("huge.txt"), &huge, None, false)),
        "TooLarge"
    );
}

// F-T-M3-02-04: recreating a file behind a dangling link inside the root keeps the link.
#[test]
fn recreating_through_a_dangling_link_keeps_the_link() {
    let t = tree();
    std::fs::create_dir(t.root.join("docs")).unwrap();
    symlink("docs/README.md", t.root.join("README.md")).unwrap();
    assert!(matches!(
        write_file(&t.root, p("README.md"), "hello", None, false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    assert!(std::fs::symlink_metadata(t.root.join("README.md"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::read(t.root.join("docs/README.md")).unwrap(),
        b"hello"
    );
}

// F-T-M3-02-09: long names can be saved (the temp name is short) and trashed (the trash name is shortened).
#[test]
fn long_names() {
    let t = tree();
    let name = format!("{}.md", "n".repeat(240));
    std::fs::write(t.root.join(&name), "x").unwrap();
    let expected = expected_of(&t.root, &name);
    assert!(matches!(
        write_file(&t.root, p(&name), "y", Some(&expected), false).unwrap(),
        WriteOutcome::Saved { .. }
    ));
    let data = t.base.join("data");
    std::fs::create_dir(&data).unwrap();
    trash(&t.root, p(&name), &data).unwrap();
    assert!(!t.root.join(&name).exists());
    let info = std::fs::read_dir(data.join("Trash/info"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap();
    assert!(std::fs::read_to_string(info.path())
        .unwrap()
        .contains(&name));
}

// F-T-M3-02-03: the clash is a dangling link — `exists()` would say false, only RENAME_NOREPLACE refuses it.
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

// F-T-M3-02-06/-07/-08/-11/-12
#[test]
fn copy_edge_cases() {
    let t = tree();
    // A special file is refused, nothing is created.
    let fifo = std::ffi::CString::new(t.root.join("pipe").as_os_str().as_encoded_bytes()).unwrap();
    // SAFETY: mkfifo with a valid NUL-terminated path.
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    assert_eq!(kind(duplicate(&t.root, p("pipe"))), "Invalid");
    assert!(!t.root.join("pipe copy").exists());
    // A partial copy is reported as such.
    std::fs::create_dir(t.root.join("locked")).unwrap();
    std::fs::write(t.root.join("locked/secret"), "x").unwrap();
    std::fs::set_permissions(
        t.root.join("locked/secret"),
        std::fs::Permissions::from_mode(0o000),
    )
    .unwrap();
    let err = duplicate(&t.root, p("locked")).unwrap_err();
    std::fs::set_permissions(
        t.root.join("locked/secret"),
        std::fs::Permissions::from_mode(0o600),
    )
    .unwrap();
    assert!(
        err.to_string()
            .contains("incomplete copy was left at locked copy"),
        "{err}"
    );
    // Too many entries are refused before anything is created.
    std::fs::create_dir(t.root.join("many")).unwrap();
    for i in 0..MAX_COPY_ENTRIES {
        std::fs::File::create(t.root.join(format!("many/{i}"))).unwrap();
    }
    assert_eq!(kind(duplicate(&t.root, p("many"))), "TooLarge");
    assert!(!t.root.join("many copy").exists());
    // A created entry's path never contains `.` / `..`.
    assert_eq!(create_file(&t.root, p("sub/.."), "x.md").unwrap(), "x.md");
    assert_eq!(create_dir(&t.root, p("./sub"), "y").unwrap(), "sub/y");
    // A link to a directory is named like a directory.
    std::fs::create_dir(t.root.join("v1.2-real")).unwrap();
    symlink("v1.2-real", t.root.join("v1.2")).unwrap();
    assert_eq!(duplicate(&t.root, p("v1.2")).unwrap(), "v1.2 copy");
}

// F-T-M3-02-01/-02: the trash of another file system (project at a drive's top): relative `Path=`, and a hostile
// `.Trash-$uid` committed in a repository is never followed.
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
        std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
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
    // A sticky shared `.Trash` is used; a non-sticky one is not.
    let top = t.base.join("top-shared");
    std::fs::create_dir_all(top.join(".Trash")).unwrap();
    std::fs::set_permissions(top.join(".Trash"), std::fs::Permissions::from_mode(0o1777)).unwrap();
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

    // A failed move into the trash removes the reserved info file and leaves the entry.
    let files = dir.join("files");
    std::fs::set_permissions(&files, std::fs::Permissions::from_mode(0o500)).unwrap();
    let result = trash_to(&t.root, p("sub/b.txt"), Target::Topdir(&t.base));
    std::fs::set_permissions(&files, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(result.is_err());
    assert!(t.root.join("sub/b.txt").exists());
    assert!(!dir.join("info/b.txt.trashinfo").exists());
}

// D-042: the project's own .kodare folder cannot be renamed, moved or trashed (a nested one can).
#[test]
fn the_kodare_folder_is_protected() {
    let t = tree();
    std::fs::create_dir(t.root.join(".kodare")).unwrap();
    std::fs::create_dir_all(t.root.join("sub/.kodare")).unwrap();
    let data = t.base.join("data");
    std::fs::create_dir(&data).unwrap();
    assert_eq!(kind(rename(&t.root, p(".kodare"), "x")), "Invalid");
    assert_eq!(kind(move_entry(&t.root, p(".kodare"), p("sub"))), "Invalid");
    assert_eq!(kind(trash(&t.root, p(".kodare"), &data)), "Invalid");
    assert!(t.root.join(".kodare").is_dir());
    assert_eq!(rename(&t.root, p("sub/.kodare"), "k").unwrap(), "sub/k");
    // Its files, and the folder reached through a link to the root (F-T-M3-06-03).
    std::fs::write(t.root.join(".kodare/project.json"), "{}").unwrap();
    assert_eq!(
        kind(trash(&t.root, p(".kodare/project.json"), &data)),
        "Invalid"
    );
    assert_eq!(
        kind(rename(&t.root, p(".kodare/project.json"), "x")),
        "Invalid"
    );
    symlink(".", t.root.join("self")).unwrap();
    assert_eq!(kind(trash(&t.root, p("self/.kodare"), &data)), "Invalid");
    assert_eq!(
        kind(move_entry(&t.root, p("self/.kodare"), p("sub"))),
        "Invalid"
    );
}

// REQ-DOC-25, AC-M4-24: the previous contents are backed up before a save replaces them; a backup that cannot be made
// stops the save; a new file needs none; a conflict writes nothing and backs up nothing.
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

    // A new file: nothing to back up.
    write_file_backed_up(&t.root, p("new.md"), "n\n", None, false, Some(&store)).unwrap();
    assert!(store.list(&scope, p("new.md")).unwrap().is_empty());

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
    // A distinct error (J15, D-144): the frontend offers "Save without backup" for it.
    let err = failed.unwrap_err();
    assert_eq!(err.kind(), "BackupFailed");
    assert!(
        err.to_string().contains("could not make a backup of a.md"),
        "{err}"
    );
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"new\n");

    // Saved without a backup once the user confirmed it: written, still against the baseline, no backup made.
    let without = write_file_backed_up(
        &t.root,
        p("a.md"),
        "confirmed\n",
        Some(&expected),
        false,
        None,
    );
    assert!(
        matches!(without, Ok(WriteOutcome::Saved { .. })),
        "{without:?}"
    );
    assert_eq!(std::fs::read(t.root.join("a.md")).unwrap(), b"confirmed\n");
    assert_eq!(store.list(&scope, p("a.md")).unwrap().len(), 1);
    // ... and a stale baseline is still a conflict without a backup.
    let stale = write_file_backed_up(&t.root, p("a.md"), "x\n", Some(&expected), false, None);
    assert!(matches!(stale, Ok(WriteOutcome::Conflict { .. })));
}
