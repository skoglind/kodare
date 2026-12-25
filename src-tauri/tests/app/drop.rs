//! External drops: tokens and import rules.

use kodare_core::platform::os::symlink;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppResult;
use kodare_lib::files::drop::{import_protected, DropTokens, Drops, ImportResult};
use tauri::{DragDropEvent, PhysicalPosition};

use crate::support;

use kodare_core::decisions::protect::Protected;

/// Into a project without a decisions folder.
fn import(
    root: &Path,
    to_dir: &Path,
    sources: &[PathBuf],
    progress: &mut dyn FnMut(u64, u64),
) -> AppResult<ImportResult> {
    import_protected(root, to_dir, sources, &Protected::none(), progress)
}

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
                                                           // It lives for 60 s.
    for (seconds, want) in [(59, "ok"), (61, "Invalid")] {
        let token = tokens.record(paths.clone(), now);
        let taken = tokens.take(&token, now + Duration::from_secs(seconds));
        assert_eq!(kind(taken), want, "after {seconds} s");
    }
}

// Else a page script could get a token for a file that the user never dropped.
#[test]
fn a_drag_that_started_in_the_page_tells_nothing_and_gives_no_token() {
    let drops = Drops::default();
    let (page, seen) = support::recorder();
    drops.listen(page);
    let position = PhysicalPosition::new(100.0, 50.0);
    let paths = vec![PathBuf::from("/x/a.txt")];
    let events = [
        DragDropEvent::Enter {
            paths: paths.clone(),
            position,
        },
        DragDropEvent::Over { position },
        DragDropEvent::Drop {
            paths: paths.clone(),
            position,
        },
    ];
    let all = || events.iter().for_each(|e| drops.on_event(e));
    drops.set_internal_drag(true);
    all();
    assert!(seen.lock().unwrap().is_empty());
    drops.set_internal_drag(false);
    all();
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    let drop = &seen[2]["drop"];
    assert_eq!(drop["names"], serde_json::json!(["a.txt"]));
    // As GTK gives it: CSS pixels already.
    assert_eq!(
        drop["position"],
        serde_json::json!({ "x": 100.0, "y": 50.0 })
    );
    let token = drop["token"].as_str().unwrap();
    assert_eq!(drops.take(token).unwrap(), paths);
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
    assert_eq!(result.copied, ["docs/folder"]);
    assert_eq!(result.failed, ["a.txt: already exists"]);
    assert_eq!(
        std::fs::read(t.root.join("docs/folder/sub/b.txt")).unwrap(),
        b"b"
    );
    let link = std::fs::symlink_metadata(t.root.join("docs/folder/link"));
    // Windows: Kodare makes no links (`beneath::symlink_at`).
    if cfg!(windows) {
        assert!(link.is_err());
        assert_eq!(result.left_out, ["folder\\link"]);
    } else {
        assert!(link.unwrap().file_type().is_symlink());
        assert!(result.left_out.is_empty());
    }
}

// Into the AI workspace's folders in `.kodare/`, not into `.kodare/` itself or its `prompts/`, also
// through a link.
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

// Links as links at the top level, special files refused, the byte cap.
#[test]
fn import_sources_of_every_kind() {
    let t = tree();
    let none = &mut |_: u64, _: u64| {};
    let link = t.outside.join("link-to-secret");
    symlink(t.outside.join("a.txt"), &link).unwrap();
    // Windows has none in the file system.
    #[cfg(unix)]
    let sources = {
        let fifo = t.outside.join("pipe");
        kodare_testkit::fifo(&fifo);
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
