//! External drops (AC-M3-30): tokens, position conversion, import rules.

use kodare_core::platform::os::symlink;
use kodare_core::platform::sys::AsFd;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::fs::drop::{css_point, import, DropTokens, Drops, Point, TOKEN_TTL};
use kodare_lib::fs::ops::{copy_tree_with, Budget, CopyError, MAX_COPY_ENTRIES};

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    let outside = base.join("dolphin");
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::create_dir_all(outside.join("folder/sub")).unwrap();
    std::fs::write(outside.join("a.txt"), "a").unwrap();
    std::fs::write(outside.join("folder/sub/b.txt"), "b").unwrap();
    std::fs::write(base.join("secret"), "secret").unwrap();
    symlink(base.join("secret"), outside.join("folder/link")).unwrap();
    Tree {
        _tmp: tmp,
        root,
        outside,
    }
}

fn kind<T: std::fmt::Debug>(r: Result<T, kodare_lib::error::AppError>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.kind(),
    }
}

#[test]
fn tokens_are_single_use_and_expire() {
    let mut tokens = DropTokens::default();
    let now = Instant::now();
    let paths = vec![PathBuf::from("/x/a.txt")];
    let token = tokens.record(paths.clone(), now);
    assert_eq!(token.len(), 32);
    // Forged tokens are refused and do not spend the real one.
    assert_eq!(
        kind(tokens.take("0123456789abcdef0123456789abcdef", now)),
        "Invalid"
    );
    assert_eq!(tokens.take(&token, now).unwrap(), paths);
    assert_eq!(kind(tokens.take(&token, now)), "Invalid"); // used
    let late = tokens.record(paths.clone(), now);
    assert_eq!(
        kind(tokens.take(&late, now + TOKEN_TTL + Duration::from_secs(1))),
        "Invalid"
    );
    // A new drop replaces an unused older one; a discarded token is gone.
    let old = tokens.record(paths.clone(), now);
    let new = tokens.record(paths.clone(), now);
    assert_eq!(kind(tokens.take(&old, now)), "Invalid");
    tokens.discard(&new);
    assert_eq!(kind(tokens.take(&new, now)), "Invalid");
    // Two random tokens differ.
    assert_ne!(tokens.record(vec![], now), tokens.record(vec![], now));
}

// F-T-M3-03-02: GTK reports widget coordinates, already CSS pixels at any scale factor.
#[test]
fn positions_are_css_pixels() {
    assert_eq!(css_point(100.0, 50.0), Point { x: 100.0, y: 50.0 });
}

// F-T-M3-03-01: while a drag started in our own webview is in progress, drops are not taken.
#[test]
fn internal_drags_are_flagged() {
    let drops = Drops::default();
    assert!(!drops.internal_drag());
    drops.set_internal_drag(true);
    assert!(drops.internal_drag());
    drops.set_internal_drag(false);
    assert!(!drops.internal_drag());
}

#[test]
fn import_copies_without_following_links_or_overwriting() {
    let t = tree();
    std::fs::write(t.root.join("docs/a.txt"), "mine").unwrap();
    let mut calls = Vec::new();
    let result = import(
        &t.root,
        Path::new("docs"),
        &[t.outside.join("a.txt"), t.outside.join("folder")],
        &mut |copied, total| calls.push((copied, total)),
    )
    .unwrap();
    assert_eq!(std::fs::read(t.root.join("docs/a.txt")).unwrap(), b"mine");
    // Windows: Kodare makes no symbolic links (`beneath::symlink_at`), so the folder holding one is copied in part,
    // and the link is neither copied nor followed (TASK-000132).
    #[cfg(windows)]
    {
        assert!(result.copied.is_empty(), "{result:?}");
        assert_eq!(result.failed[0], "a.txt: already exists");
        assert!(
            result.failed[1].starts_with("folder: ")
                && result.failed[1].contains("an incomplete copy was left"),
            "{result:?}"
        );
        assert!(std::fs::symlink_metadata(t.root.join("docs/folder/link")).is_err());
        let _ = calls;
    }
    #[cfg(unix)]
    {
        assert_eq!(result.copied, ["docs/folder"]);
        assert_eq!(result.failed, ["a.txt: already exists"]);
        assert_eq!(
            std::fs::read(t.root.join("docs/folder/sub/b.txt")).unwrap(),
            b"b"
        );
        let link = t.root.join("docs/folder/link");
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        // Progress ends at the total (a.txt was counted but not copied).
        let (copied, total) = *calls.last().unwrap();
        assert_eq!(total, 5);
        assert_eq!(copied, 4);
    }
    // Sources stay where they were (copy, never move).
    assert!(t.outside.join("a.txt").exists() && t.outside.join("folder/sub/b.txt").exists());
}

// TASK-000084: a drop is a copy: into the AI workspace's folders in `.kodare/`, not into `.kodare/` itself or its
// `prompts/`, also through a link.
#[test]
fn a_drop_goes_into_the_kodare_folders_not_into_kodare_itself() {
    let t = tree();
    std::fs::create_dir_all(t.root.join(".kodare/workspace")).unwrap();
    std::fs::create_dir_all(t.root.join(".kodare/prompts")).unwrap();
    symlink(".", t.root.join("self")).unwrap();
    let none = &mut |_: u64, _: u64| {};
    let a = [t.outside.join("a.txt")];
    for to in [".kodare", ".kodare/prompts", "self/.kodare"] {
        assert_eq!(
            kind(import(&t.root, Path::new(to), &a, none)),
            "Invalid",
            "{to}"
        );
    }
    assert!(!t.root.join(".kodare/a.txt").exists());
    let result = import(&t.root, Path::new(".kodare/workspace"), &a, none).unwrap();
    assert_eq!(result.copied, [".kodare/workspace/a.txt"]);
}

#[test]
fn import_refusals() {
    let t = tree();
    let none = &mut |_: u64, _: u64| {};
    assert_eq!(
        kind(import(
            &t.root,
            Path::new(".."),
            &[t.outside.join("a.txt")],
            none
        )),
        "OutsideRoot"
    );
    assert_eq!(
        kind(import(
            &t.root,
            Path::new("missing"),
            &[t.outside.join("a.txt")],
            none
        )),
        "NotFound"
    );
    // The project folder dropped into itself is refused per item.
    let result = import(
        &t.root,
        Path::new("docs"),
        std::slice::from_ref(&t.root),
        none,
    )
    .unwrap();
    assert!(result.copied.is_empty());
    assert!(result.failed[0].contains("cannot be copied into itself"));
    // A relative or missing source is reported, not guessed.
    let result = import(
        &t.root,
        Path::new(""),
        &[PathBuf::from("rel.txt"), t.outside.join("gone")],
        none,
    )
    .unwrap();
    assert_eq!(result.failed.len(), 2);
    // Too many entries: nothing is copied.
    let many = t.outside.join("many");
    std::fs::create_dir(&many).unwrap();
    for i in 0..MAX_COPY_ENTRIES {
        std::fs::File::create(many.join(i.to_string())).unwrap();
    }
    assert_eq!(
        kind(import(&t.root, Path::new(""), &[many], none)),
        "TooLarge"
    );
    assert!(!t.root.join("many").exists());
}

// F-T-M3-03-05/-10: links as links at the top level, special files refused, the byte cap.
#[test]
fn import_sources_of_every_kind() {
    let t = tree();
    let none = &mut |_: u64, _: u64| {};
    let link = t.outside.join("link-to-secret");
    symlink(t.outside.join("a.txt"), &link).unwrap();
    // A FIFO (Unix; Windows has none in the file system).
    #[cfg(unix)]
    let sources = {
        let fifo = t.outside.join("pipe");
        let c = std::ffi::CString::new(fifo.as_os_str().as_encoded_bytes()).unwrap();
        // SAFETY: mkfifo with a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        [link, fifo]
    };
    #[cfg(windows)]
    let sources = [link];
    let result = import(&t.root, Path::new(""), &sources, none).unwrap();
    #[cfg(unix)]
    {
        assert_eq!(result.copied, ["link-to-secret"]);
        assert!(std::fs::symlink_metadata(t.root.join("link-to-secret"))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(result.failed, ["pipe: a special file cannot be copied"]);
        assert!(!t.root.join("pipe").exists());
    }
    // Windows: Kodare makes no symbolic links (`beneath::symlink_at`): the link is refused, never followed.
    #[cfg(windows)]
    {
        assert!(result.copied.is_empty(), "{result:?}");
        assert_eq!(result.failed.len(), 1, "{result:?}");
        assert!(
            result.failed[0].starts_with("link-to-secret: "),
            "{result:?}"
        );
        assert!(std::fs::symlink_metadata(t.root.join("link-to-secret")).is_err());
    }
    // More than 1 GiB (a sparse file): refused before anything is copied.
    let big = t.outside.join("big.bin");
    std::fs::File::create(&big)
        .unwrap()
        .set_len(1024 * 1024 * 1024 + 1)
        .unwrap();
    assert_eq!(
        kind(import(&t.root, Path::new(""), &[big], none)),
        "TooLarge"
    );
    assert!(!t.root.join("big.bin").exists());
}

fn dir(path: &Path) -> kodare_core::platform::sys::OwnedFd {
    kodare_lib::fs::beneath::open_path(
        path,
        kodare_lib::fs::beneath::O_PATH | kodare_core::platform::sys::O_DIRECTORY,
    )
    .unwrap()
}

// F-T-M3-03-03: the budget also stops a copy that turns out larger while copying.
#[test]
fn the_budget_stops_a_growing_copy() {
    let t = tree();
    let mut budget = Budget {
        entries: 2,
        bytes: 1024,
    };
    let result = copy_tree_with(
        dir(&t.outside).as_fd(),
        OsStr::new("folder"),
        dir(&t.root).as_fd(),
        OsStr::new("folder"),
        &mut budget,
        &mut || {},
    );
    assert!(matches!(result, Err(CopyError::Partial(_))), "{result:?}");
    let mut budget = Budget {
        entries: 100,
        bytes: 0,
    };
    std::fs::write(t.outside.join("one-byte"), "x").unwrap();
    let result = copy_tree_with(
        dir(&t.outside).as_fd(),
        OsStr::new("one-byte"),
        dir(&t.root).as_fd(),
        OsStr::new("one-byte"),
        &mut budget,
        &mut || {},
    );
    assert!(matches!(result, Err(CopyError::Partial(_))), "{result:?}");
}
