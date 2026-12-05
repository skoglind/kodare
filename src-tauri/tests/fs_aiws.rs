//! T-M5-02 — the path guard per root (D-114): the AC-M3-01/02 traversal and link table run once for the project root
//! and once for an AI workspace outside it (a sibling folder); the AI workspace is usable only in a usable, confirmed
//! state (D-112, D-125); its `.kodare/` is refused like the project's; move / copy between the roots is refused
//! (D-116); backups and watches are kept per root.

use kodare_core::platform::os::symlink;
#[cfg(unix)]
use std::ffi::OsStr;
use std::fs;
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::aiws::{confirm_at, resolve_at, AiwsStatus};
use kodare_lib::error::AppError;
use kodare_lib::fs::backup::{project_scope, Store};
use kodare_lib::fs::commands::same_root;
use kodare_lib::fs::exclude::Exclude;
use kodare_lib::fs::guard::{resolve_in_root, select_root, Access, RootKind};
use kodare_lib::fs::list::list_dir;
use kodare_lib::fs::ops;
use kodare_lib::fs::read::{read_file, read_image, stat, FileContent};
#[cfg(unix)]
use kodare_lib::fs::relpath;
use kodare_lib::fs::watch::{resolve_watch_set, WatchBatch, WatchCore};
use kodare_lib::fs::write::write_file_backed_up;
#[cfg(target_os = "linux")]
use kodare_lib::platform::trash::{trash_to, Target};

const KINDS: [RootKind; 2] = [RootKind::Project, RootKind::AiWorkspace];

/// `<tmp>/proj` (the project, its settings name `../ai`) next to `<tmp>/ai` (the AI workspace outside it),
/// `<tmp>/outside` and `<tmp>/proj2`; both roots hold the same small tree.
struct Fixture {
    _dir: tempfile::TempDir,
    base: PathBuf,
    root: PathBuf,
    ai: PathBuf,
    config: PathBuf,
    home: PathBuf,
    id: uuid::Uuid,
}

impl Fixture {
    /// The fixture with the AI workspace confirmed.
    fn new() -> Self {
        let f = Self::unconfirmed();
        f.confirm();
        f
    }

    fn unconfirmed() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonical().unwrap();
        let root = base.join("proj");
        let ai = base.join("ai");
        for r in [&root, &ai] {
            fs::create_dir_all(r.join("sub/deep")).unwrap();
            fs::create_dir_all(r.join(".kodare")).unwrap();
            // The root's own name, not its path: the separators differ per platform.
            let name = r.file_name().unwrap().to_str().unwrap();
            fs::write(r.join("a.txt"), format!("a in {name}\n")).unwrap();
            fs::write(r.join("sub/b.txt"), "b\n").unwrap();
        }
        fs::create_dir_all(base.join("outside/dir")).unwrap();
        fs::write(base.join("outside/secret"), "secret\n").unwrap();
        fs::write(base.join("outside/dir/passwd"), "x\n").unwrap();
        fs::create_dir_all(base.join("proj2")).unwrap();
        fs::write(base.join("proj2/x"), "x\n").unwrap();
        let config = base.join("config");
        let home = base.join("home");
        fs::create_dir_all(&config).unwrap();
        fs::create_dir_all(&home).unwrap();
        let f = Self {
            _dir: dir,
            base,
            root,
            ai,
            config,
            home,
            id: uuid::Uuid::new_v4(),
        };
        f.set_aiws("../ai");
        f
    }

    fn set_aiws(&self, value: &str) {
        let json = serde_json::json!({ "aiWorkspace": { "directory": value } }).to_string();
        fs::write(self.root.join(".kodare/settings.json"), json).unwrap();
    }

    fn status(&self) -> AiwsStatus {
        resolve_at(&self.root, &self.id, Some(&self.config), Some(&self.home))
    }

    fn confirm(&self) -> AiwsStatus {
        confirm_at(
            &self.root,
            &self.id,
            &self.status().path,
            Some(&self.config),
            Some(&self.home),
        )
        .unwrap()
    }

    /// The root `kind` names, as the fs commands select it.
    fn root_of(&self, kind: RootKind, access: Access) -> Result<PathBuf, AppError> {
        select_root(&self.root, kind, access, || self.status())
    }

    /// The other root of the fixture (the one `kind` must not reach).
    fn other(&self, kind: RootKind) -> &Path {
        match kind {
            RootKind::Project => &self.ai,
            RootKind::AiWorkspace | RootKind::Prompts => &self.root,
        }
    }
}

fn kind(r: Result<impl std::fmt::Debug, AppError>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.kind(),
    }
}

fn no_exclude() -> Exclude {
    Exclude::new::<&str>(&[])
}

// The root selection itself: each kind gets its own root (swapping them fails here and in every table below).
#[test]
fn each_root_kind_selects_its_own_root() {
    let f = Fixture::new();
    for access in [Access::Read, Access::Write] {
        assert_eq!(f.root_of(RootKind::Project, access).unwrap(), f.root);
        assert_eq!(f.root_of(RootKind::AiWorkspace, access).unwrap(), f.ai);
    }
    // The default (an absent `root` argument) is the project.
    assert_eq!(RootKind::default(), RootKind::Project);
    let a = |kind: RootKind| match read_file(
        &f.root_of(kind, Access::Read).unwrap(),
        Path::new("a.txt"),
    ) {
        Ok(FileContent::Text { text, .. }) => text,
        other => panic!("{other:?}"),
    };
    assert!(a(RootKind::Project).contains(" proj\n"));
    assert!(a(RootKind::AiWorkspace).contains(" ai\n"));
}

// AC-M3-01 per root: `..` out of either root (into the other one and beyond) and absolute paths are refused.
#[test]
fn traversal_table_for_both_roots() {
    let f = Fixture::new();
    for k in KINDS {
        let root = f.root_of(k, Access::Read).unwrap();
        let other = f.other(k).file_name().unwrap().to_str().unwrap().to_owned();
        let into_other = format!("../{other}/a.txt");
        let through_other = format!("sub/../../{other}/a.txt");
        let abs_other = f.other(k).join("a.txt").to_str().unwrap().to_owned();
        let cases: Vec<(&str, &str)> = vec![
            ("", "ok"),
            (".", "ok"),
            ("a.txt", "ok"),
            ("sub/b.txt", "ok"),
            ("sub/../a.txt", "ok"),
            ("./sub/./deep", "ok"),
            ("..", "OutsideRoot"),
            ("../x", "OutsideRoot"),
            ("a/../../x", "OutsideRoot"),
            (&into_other, "OutsideRoot"),
            (&through_other, "OutsideRoot"),
            (&abs_other, "OutsideRoot"),
            ("../outside/secret", "OutsideRoot"),
            ("missing/../../x", "OutsideRoot"),
            ("/etc/passwd", "OutsideRoot"),
            ("/", "OutsideRoot"),
            ("missing.txt", "NotFound"),
            ("a.txt/below", "NotFound"),
        ];
        for (rel, want) in cases {
            assert_eq!(
                kind(resolve_in_root(&root, Path::new(rel))),
                want,
                "{k:?}: {rel:?}"
            );
            if want == "OutsideRoot" {
                assert_eq!(
                    kind(read_file(&root, Path::new(rel))),
                    want,
                    "{k:?}: {rel:?}"
                );
                assert_eq!(kind(stat(&root, Path::new(rel))), want, "{k:?}: {rel:?}");
            }
        }
        assert_eq!(
            resolve_in_root(&root, Path::new("sub/../a.txt")).unwrap(),
            root.join("a.txt")
        );
    }
}

// AC-M3-01/02 per root: links out of the root (to a file, a directory, beneath it, into the other root, dangling),
// links inside, loops and non-UTF-8 names.
#[test]
fn links_loops_and_odd_names_for_both_roots() {
    let f = Fixture::new();
    for k in KINDS {
        let root = f.root_of(k, Access::Read).unwrap();
        symlink(f.base.join("outside/secret"), root.join("file-out")).unwrap();
        symlink(f.base.join("outside/dir"), root.join("dir-out")).unwrap();
        symlink(f.base.join("proj2"), root.join("sibling")).unwrap();
        symlink(f.other(k), root.join("to-other")).unwrap();
        symlink(f.other(k).join("a.txt"), root.join("other-file")).unwrap();
        symlink(f.base.join("outside/missing"), root.join("dangling-out")).unwrap();
        symlink("dangling-out", root.join("chain")).unwrap();
        for rel in [
            "file-out",
            "dir-out",
            "dir-out/passwd",
            "dir-out/missing",
            "sibling/x",
            "to-other",
            "to-other/a.txt",
            "to-other/.kodare",
            "other-file",
            "dangling-out",
            "chain",
            "chain/below",
        ] {
            assert_eq!(
                kind(resolve_in_root(&root, Path::new(rel))),
                "OutsideRoot",
                "{k:?}: {rel}"
            );
        }
        // `..` after a link is resolved as the kernel does (`dir-out/..` is outside/); Windows reads `..` lexically,
        // before any link is followed: there the path names `<root>/secret`, which does not exist.
        assert_eq!(
            kind(resolve_in_root(&root, Path::new("dir-out/../secret"))),
            if cfg!(windows) {
                "NotFound"
            } else {
                "OutsideRoot"
            },
            "{k:?}"
        );
        assert_eq!(
            kind(read_file(&root, Path::new("other-file"))),
            "OutsideRoot"
        );
        assert_eq!(
            kind(list_dir(&root, Path::new("to-other"), &no_exclude(), true)),
            "OutsideRoot"
        );
        fs::write(f.base.join("outside/pic.png"), "png").unwrap();
        let _ = symlink(f.base.join("outside/pic.png"), root.join("pic.png"));
        assert_eq!(kind(read_image(&root, Path::new("pic.png"))), "OutsideRoot");
        // A write through a link out of the root is refused before anything is written.
        assert_eq!(
            kind(write_file_backed_up(
                &root,
                Path::new("dangling-out"),
                "x",
                None,
                true,
                None
            )),
            "OutsideRoot"
        );
        assert!(!f.base.join("outside/missing").exists());
        // Inside: links within the root, loops (fast), a non-UTF-8 name through its wire path.
        symlink("sub", root.join("to-sub")).unwrap();
        symlink("loop-b", root.join("loop-a")).unwrap();
        symlink("loop-a", root.join("loop-b")).unwrap();
        assert_eq!(
            resolve_in_root(&root, Path::new("to-sub/b.txt")).unwrap(),
            root.join("sub/b.txt")
        );
        let started = Instant::now();
        assert_eq!(kind(resolve_in_root(&root, Path::new("loop-a"))), "Invalid");
        assert_eq!(kind(read_file(&root, Path::new("loop-a/x"))), "Invalid");
        assert!(started.elapsed() < Duration::from_secs(2));
        // A name that is not UTF-8 (Unix; Windows' names are UTF-16).
        #[cfg(unix)]
        {
            let raw = OsStr::from_bytes(b"caf\xe9.txt");
            match fs::write(root.join("sub").join(raw), "latin-1\n") {
                // APFS (macOS) refuses a name that is not UTF-8: there is none to list (TASK-000023).
                Err(e) if e.raw_os_error() == Some(libc::EILSEQ) => continue,
                r => r.unwrap(),
            }
            let listing = list_dir(&root, Path::new("sub"), &no_exclude(), true).unwrap();
            let e = listing
                .entries
                .iter()
                .find(|e| e.name.starts_with("caf"))
                .unwrap();
            assert!(e.path.starts_with("sub/\0"));
            match read_file(&root, &relpath::decode(&e.path).unwrap()).unwrap() {
                FileContent::Text { text, .. } => assert_eq!(text, "latin-1\n"),
                other => panic!("{other:?}"),
            }
        }
    }
}

// The AI workspace's own `.kodare/` (owner marker, T-M5-03) cannot be renamed, moved or trashed, like the project's.
#[test]
fn the_kodare_folder_is_refused_under_both_roots() {
    let f = Fixture::new();
    for k in KINDS {
        let root = f.root_of(k, Access::Write).unwrap();
        fs::write(root.join(".kodare/owner.json"), "{}").unwrap();
        symlink(".", root.join("self")).unwrap();
        for rel in [".kodare", ".kodare/owner.json", "self/.kodare"] {
            assert_eq!(
                kind(ops::rename(&root, Path::new(rel), "x")),
                "Invalid",
                "{k:?}: {rel}"
            );
            assert_eq!(
                kind(ops::move_entry(&root, Path::new(rel), Path::new("sub"))),
                "Invalid",
                "{k:?}: {rel}"
            );
            #[cfg(target_os = "linux")]
            let trashed = trash_to(&root, Path::new(rel), Target::Topdir(&f.base));
            // macOS and Windows: the system's Trash or Recycle Bin; refused before it is touched (TASK-000023,
            // TASK-000132).
            #[cfg(any(target_os = "macos", windows))]
            let trashed = kodare_lib::platform::trash::trash(&root, Path::new(rel), &f.base);
            assert_eq!(kind(trashed), "Invalid", "{k:?}: {rel}");
        }
        assert!(root.join(".kodare/owner.json").is_file());
        // Ordinary entries can be changed under either root.
        assert_eq!(
            ops::rename(&root, Path::new("sub/b.txt"), "c.txt").unwrap(),
            "sub/c.txt"
        );
        assert_eq!(
            ops::create_file(&root, Path::new("sub"), "n.md").unwrap(),
            "sub/n.md"
        );
    }
}

// D-112, D-125, REQ-AIW-04: an AI workspace that is not usable is refused with its state, for reading and writing.
#[test]
fn unusable_states_are_refused() {
    // Unconfirmed: nothing there is read, listed or written.
    let f = Fixture::unconfirmed();
    for access in [Access::Read, Access::Write] {
        let e = f.root_of(RootKind::AiWorkspace, access).unwrap_err();
        assert_eq!(e.kind(), "Unavailable");
        assert!(e.to_string().contains("not been confirmed"), "{e}");
        // The project root is not affected.
        assert_eq!(f.root_of(RootKind::Project, access).unwrap(), f.root);
    }
    // Missing (confirmed, then removed).
    let f = Fixture::new();
    fs::rename(&f.ai, f.base.join("ai-gone")).unwrap();
    let e = f.root_of(RootKind::AiWorkspace, Access::Read).unwrap_err();
    assert_eq!(e.kind(), "Unavailable");
    assert!(e.to_string().contains("does not exist"), "{e}");
    // Not a folder.
    fs::write(&f.ai, "file").unwrap();
    let e = f.root_of(RootKind::AiWorkspace, Access::Read).unwrap_err();
    assert!(e.to_string().contains("not a folder"), "{e}");
    fs::remove_file(&f.ai).unwrap();
    fs::rename(f.base.join("ai-gone"), &f.ai).unwrap();
    assert_eq!(
        f.root_of(RootKind::AiWorkspace, Access::Write).unwrap(),
        f.ai
    );
    // A confirmation is bound to the path: another outside value is unconfirmed again.
    fs::create_dir(f.base.join("ai2")).unwrap();
    f.set_aiws("../ai2");
    assert_eq!(
        kind(f.root_of(RootKind::AiWorkspace, Access::Read)),
        "Unavailable"
    );
    f.set_aiws("../ai");
    // Permissions (as root, everything is accessible: skipped; Windows has no permission bits).
    // SAFETY: geteuid has no preconditions.
    #[cfg(unix)]
    let skip = unsafe { libc::geteuid() } == 0;
    #[cfg(windows)]
    let skip = true;
    if skip {
        return;
    }
    kodare_core::platform::os::set_mode(&f.ai, 0o555).unwrap();
    assert_eq!(
        f.root_of(RootKind::AiWorkspace, Access::Read).unwrap(),
        f.ai
    );
    assert_eq!(
        kind(f.root_of(RootKind::AiWorkspace, Access::Write)),
        "NotWritable"
    );
    kodare_core::platform::os::set_mode(&f.ai, 0o000).unwrap();
    let e = f.root_of(RootKind::AiWorkspace, Access::Read).unwrap_err();
    kodare_core::platform::os::set_mode(&f.ai, 0o755).unwrap();
    assert_eq!(e.kind(), "Unavailable");
    assert!(e.to_string().contains("cannot be opened"), "{e}");
}

// One address per file: an AI workspace inside the project, one that leads into it through a link, or one that
// contains it is not a separate root.
#[test]
fn an_ai_workspace_overlapping_the_project_is_not_a_second_root() {
    let f = Fixture::new();
    // Inside (the built-in `workspace`).
    fs::create_dir(f.root.join("workspace")).unwrap();
    fs::remove_file(f.root.join(".kodare/settings.json")).unwrap();
    assert!(f.status().inside_root);
    assert_eq!(
        kind(f.root_of(RootKind::AiWorkspace, Access::Read)),
        "Invalid"
    );
    // An outside path that is a link into the project.
    symlink(f.root.join("workspace"), f.base.join("ws-link")).unwrap();
    f.set_aiws(f.base.join("ws-link").to_str().unwrap());
    f.confirm();
    assert_eq!(
        kind(f.root_of(RootKind::AiWorkspace, Access::Read)),
        "Invalid"
    );
    // A folder holding the project.
    f.set_aiws("..");
    f.confirm();
    assert_eq!(
        kind(f.root_of(RootKind::AiWorkspace, Access::Read)),
        "Invalid"
    );
    assert_eq!(f.root_of(RootKind::Project, Access::Write).unwrap(), f.root);
}

// D-116: no move or copy between the project and the AI workspace outside it.
#[test]
fn move_and_copy_between_the_roots_are_refused() {
    use RootKind::{AiWorkspace, Project};
    for (from, to, ok) in [
        (None, None, true),
        (Some(Project), None, true),
        (None, Some(Project), true),
        (Some(AiWorkspace), Some(AiWorkspace), true),
        (Some(AiWorkspace), None, false),
        (None, Some(AiWorkspace), false),
        (Some(Project), Some(AiWorkspace), false),
    ] {
        let r = same_root(from, to);
        assert_eq!(r.is_ok(), ok, "{from:?} -> {to:?}");
        if let Err(e) = r {
            assert_eq!(e.kind(), "Invalid");
            assert!(e.to_string().contains("AI workspace"), "{e}");
        }
    }
}

// Backups are keyed by the canonical root actually used: the same relative path has a series per root.
#[test]
fn backups_are_kept_per_root() {
    let f = Fixture::new();
    let store = Store::at(f.base.join("backups"));
    for k in KINDS {
        let root = f.root_of(k, Access::Write).unwrap();
        write_file_backed_up(&root, Path::new("a.txt"), "new\n", None, true, Some(&store)).unwrap();
    }
    let series = |root: &Path| {
        let list = store
            .list(&project_scope(root), Path::new("a.txt"))
            .unwrap();
        assert_eq!(list.len(), 1);
        let bytes = store
            .read(&project_scope(root), Path::new("a.txt"), &list[0].name)
            .unwrap();
        String::from_utf8(bytes).unwrap()
    };
    assert!(series(&f.root).contains(" proj\n"));
    assert!(series(&f.ai).contains(" ai\n"));
}

// The watcher keeps a set per root: changes under the AI workspace are reported with its root, relative to it, and
// removing the project ends both sets.
#[test]
fn watch_sets_are_kept_per_root() {
    let f = Fixture::new();
    let seen: Arc<Mutex<Vec<WatchBatch>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    let core = WatchCore::new(move |b| sink.lock().unwrap().push(b)).unwrap();
    let wires = |l: &[&str]| l.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["sub"]), &[]),
    );
    core.set_root(
        "p1",
        RootKind::AiWorkspace,
        &f.ai,
        resolve_watch_set(&f.ai, &wires(&["sub"]), &[]),
    );
    // The AI workspace's set gets no `.kodare/` watch of its own.
    assert!(core.watched().contains(&f.ai.join("sub")));
    assert!(!core.watched().contains(&f.ai.join(".kodare")));
    std::thread::sleep(Duration::from_millis(200));
    fs::write(f.ai.join("sub/new.md"), "x").unwrap();
    let reported = |root: RootKind, path: &str| {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(2) {
            let hit = seen.lock().unwrap().iter().any(|b| {
                b.projects
                    .iter()
                    .any(|p| p.id == "p1" && p.root == root && p.paths.iter().any(|x| x == path))
            });
            if hit {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    };
    assert!(reported(RootKind::AiWorkspace, "sub/new.md"));
    assert!(!reported(RootKind::Project, "sub/new.md"));
    fs::write(f.root.join("sub/p.md"), "x").unwrap();
    assert!(reported(RootKind::Project, "sub/p.md"));
    assert!(!reported(RootKind::AiWorkspace, "sub/p.md"));
    core.remove("p1");
    assert!(!core.watched().contains(&f.ai.join("sub")));
    assert!(!core.watched().contains(&f.root.join("sub")));
}

// F-M9-Q-02: the "still current" checks run under the core's own lock; a set, a removal or a held folder the check
// refuses changes nothing.
#[test]
fn refused_checks_change_no_watches() {
    let f = Fixture::new();
    let core = WatchCore::new(|_| {}).unwrap();
    let wires = |l: &[&str]| l.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
    let set = |dirs: &[&str]| resolve_watch_set(&f.ai, &wires(dirs), &[]);
    assert_eq!(
        core.set_root_if("p1", RootKind::AiWorkspace, &f.ai, set(&["sub"]), || true),
        Some(0)
    );
    assert_eq!(
        core.set_root_if("p1", RootKind::AiWorkspace, &f.ai, set(&[]), || false),
        None
    );
    assert!(core.watched().contains(&f.ai.join("sub")));
    core.remove_root_if("p1", RootKind::AiWorkspace, || false);
    assert!(core.watched().contains(&f.ai.join("sub")));
    core.remove_root_if("p1", RootKind::AiWorkspace, || true);
    assert!(!core.watched().contains(&f.ai.join("sub")));
    fs::create_dir_all(f.root.join("held/decisions")).unwrap();
    let place = kodare_lib::fs::watch::DecisionsPlace {
        kind: RootKind::Project,
        root: f.root.clone(),
        aiws: PathBuf::from("held"),
    };
    let resolve: kodare_lib::fs::watch::DecisionsResolver = Arc::new(move || Some(place.clone()));
    core.hold_folder_if("p1", "decisions", Arc::clone(&resolve), || false);
    assert!(core.decisions_folder("p1").is_none());
    core.hold_folder_if("p1", "decisions", resolve, || true);
    assert_eq!(
        core.decisions_folder("p1"),
        Some(f.root.join("held/decisions"))
    );
}
