//! The file operations reach their files through descriptors opened beneath the root, with
//! `openat2(RESOLVE_BENEATH)` and with the component walk (forced, as on a kernel without it):
//! links inside the root keep working, links leading out are refused, and a directory swapped for a
//! link meanwhile never lets anything be read, listed, written or created outside.

use crate::support;

use kodare_core::platform::os::symlink;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::fs::beneath::{detect, with_resolver, Resolver};
use kodare_lib::fs::exclude::Exclude;
use kodare_lib::fs::list::list_dir;
use kodare_lib::fs::ops::{copy, create_dir, create_file, move_entry, rename};
use kodare_lib::fs::read::{read_file, FileContent};
use kodare_lib::fs::walk::list_files;
use kodare_lib::fs::write::{write_file, WriteOutcome};
use kodare_lib::search::{compile, run, Query, SearchMessage};

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    out: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    let out = base.join("out");
    std::fs::create_dir_all(root.join("a/b")).unwrap();
    std::fs::create_dir_all(out.join("b")).unwrap();
    std::fs::write(root.join("a/b/f.txt"), "in").unwrap();
    std::fs::write(out.join("b/f.txt"), "out").unwrap();
    Tree {
        _tmp: tmp,
        root,
        out,
    }
}

/// Runs `f` under both resolvers (`openat2` only where this kernel has it).
fn both(f: impl Fn(Resolver)) {
    let probe = || {
        let t = tempfile::tempdir().unwrap();
        with_resolver(Resolver::Openat2, || {
            kodare_lib::fs::beneath::open(
                t.path(),
                Path::new("."),
                kodare_lib::fs::beneath::O_PATH,
                0,
            )
            .map(drop)
        })
    };
    for r in [Resolver::Openat2, Resolver::Walk] {
        if r == Resolver::Openat2 && detect(probe).0 != Resolver::Openat2 {
            // Only Linux has `openat2`; there it must work (a container may forbid it).
            support::need_that(!cfg!(target_os = "linux"), "openat2");
            continue;
        }
        with_resolver(r, || f(r));
    }
}

fn text(c: FileContent) -> String {
    match c {
        FileContent::Text { text, .. } => text,
        other => panic!("not text: {other:?}"),
    }
}

#[test]
fn operations_follow_links_inside_and_refuse_links_out() {
    both(|r| {
        let t = tree();
        let root = &t.root;
        symlink("a/b", root.join("lb")).unwrap();
        symlink("../out/b", root.join("lout")).unwrap();
        symlink(t.out.join("b"), root.join("abs")).unwrap();
        // Inside the root, through a link.
        assert_eq!(
            text(read_file(root, Path::new("lb/f.txt")).unwrap()),
            "in",
            "{r:?}"
        );
        assert!(matches!(
            write_file(root, Path::new("lb/f.txt"), "in2", None, true).unwrap(),
            WriteOutcome::Saved { .. }
        ));
        assert_eq!(
            std::fs::read_to_string(root.join("a/b/f.txt")).unwrap(),
            "in2"
        );
        create_file(root, Path::new("lb"), "n.txt").unwrap();
        create_dir(root, Path::new("lb"), "d").unwrap();
        assert!(root.join("a/b/n.txt").is_file() && root.join("a/b/d").is_dir());
        rename(root, Path::new("a/b/n.txt"), "m.txt").unwrap();
        move_entry(root, Path::new("a/b/m.txt"), Path::new("a")).unwrap();
        copy(root, Path::new("a/b"), Path::new("")).unwrap();
        assert!(root.join("a/m.txt").is_file() && root.join("b/f.txt").is_file());
        // Leading out: refused, nothing outside touched.
        for rel in ["lout/f.txt", "abs/f.txt", "../out/b/f.txt"] {
            let e = read_file(root, Path::new(rel)).unwrap_err();
            assert!(matches!(e, AppError::OutsideRoot(_)), "{r:?} {rel}: {e:?}");
            let e = write_file(root, Path::new(rel), "x", None, true).unwrap_err();
            assert!(matches!(e, AppError::OutsideRoot(_)), "{r:?} {rel}: {e:?}");
        }
        assert!(matches!(
            create_file(root, Path::new("lout"), "x").unwrap_err(),
            AppError::OutsideRoot(_)
        ));
        assert!(matches!(
            copy(root, Path::new("a/m.txt"), Path::new("lout")).unwrap_err(),
            AppError::OutsideRoot(_)
        ));
        assert_eq!(
            std::fs::read_to_string(t.out.join("b/f.txt")).unwrap(),
            "out"
        );
        assert_eq!(std::fs::read_dir(t.out.join("b")).unwrap().count(), 1);
    });
}

/// Swaps `root/a/b` between the real directory and a relative link to `out/b` until `stop`.
fn swapper(root: &Path, stop: Arc<AtomicBool>) -> std::thread::JoinHandle<()> {
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        let (dir, aside, link) = (
            root.join("a/b"),
            root.join("a/b.real"),
            root.join("a/b.link"),
        );
        symlink("../../out/b", &link).unwrap();
        while !stop.load(Ordering::Relaxed) {
            let _ = std::fs::rename(&dir, &aside);
            let _ = std::fs::rename(&link, &dir);
            let _ = std::fs::rename(&dir, &link);
            let _ = std::fs::rename(&aside, &dir);
        }
        // Leave the real directory in place.
        if root.join("a/b.real").is_dir() {
            let _ = std::fs::rename(&dir, &link);
            let _ = std::fs::rename(&aside, &dir);
        }
    })
}

// The race between the guard's check and the use, through the real operations.
#[test]
fn a_directory_swapped_for_a_link_never_carries_an_operation_out() {
    both(|r| {
        let t = tree();
        let root = &t.root;
        let stop = Arc::new(AtomicBool::new(false));
        let swap = swapper(root, stop.clone());
        let (mut read_inside, mut by_path) = (0, 0);
        for i in 0..3_000 {
            // What a plain open of the checked path reaches meanwhile: outside, at times.
            if std::fs::read_to_string(root.join("a/b/f.txt")).is_ok_and(|s| s == "out") {
                by_path += 1;
            }
            if let Ok(c) = read_file(root, Path::new("a/b/f.txt")) {
                assert_eq!(text(c), "in", "{r:?}: read outside the root");
                read_inside += 1;
            }
            let _ = write_file(root, Path::new("a/b/f.txt"), "in", None, true);
            let name = format!("n{i}");
            let _ = create_file(root, Path::new("a/b"), &name);
            let _ = create_dir(root, Path::new("a/b"), &format!("d{i}"));
            let _ = write_file(root, Path::new(&format!("a/b/w{i}")), "in", None, false);
            let _ = copy(root, Path::new("a/b/f.txt"), Path::new("a/b"));
        }
        stop.store(true, Ordering::Relaxed);
        swap.join().unwrap();
        assert!(read_inside > 0, "{r:?}");
        // The race was real: by path, the same reads left the root. On Windows a folder in use is
        // rarely renamed, so the swap may not show.
        #[cfg(unix)]
        assert!(by_path > 0, "{r:?}: the swap was never observed");
        #[cfg(windows)]
        let _ = by_path;
        // Outside: exactly what was there.
        assert_eq!(
            std::fs::read_to_string(t.out.join("b/f.txt")).unwrap(),
            "out",
            "{r:?}"
        );
        let names: Vec<_> = std::fs::read_dir(t.out.join("b"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["f.txt"], "{r:?}: created outside the root");
    });
}

// Listing, the Ctrl+P walk and search, under the same swap.
#[test]
fn listing_and_search_never_show_names_or_text_from_outside() {
    both(|r| {
        let t = tree();
        let root = &t.root;
        std::fs::write(root.join("a/b/inside.txt"), "needle-in\n").unwrap();
        std::fs::write(t.out.join("b/secret-out.txt"), "needle-out\n").unwrap();
        let none = Exclude::new::<&str>(&[]);
        let re = compile(&Query {
            text: "needle".into(),
            ..Query::default()
        })
        .unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let swap = swapper(root, stop.clone());
        let (mut listed_inside, mut found_inside, mut by_path) = (0, 0, 0);
        for _ in 0..1_500 {
            // What listing by path shows meanwhile: outside names, at times.
            if std::fs::read_dir(root.join("a/b"))
                .is_ok_and(|d| d.flatten().any(|e| e.file_name() == "secret-out.txt"))
            {
                by_path += 1;
            }
            // An error is fine: refused (OutsideRoot), or gone for that moment (the guard meets the rename half-way).
            if let Ok(listing) = list_dir(root, Path::new("a/b"), &none) {
                assert!(
                    listing.entries.iter().all(|e| e.name != "secret-out.txt"),
                    "{r:?}: listed a name outside the root"
                );
                listed_inside += 1;
            }
            let files = list_files(root, &none, 1_000);
            assert!(
                files.files.iter().all(|f| !f.contains("secret-out")),
                "{r:?}: Ctrl+P listed a file outside the root: {:?}",
                files.files
            );
            let cancel = AtomicBool::new(false);
            run(root, Path::new(""), &re, &none, &[], &cancel, &mut |m| {
                if let SearchMessage::Hits(hits) = m {
                    for hit in hits {
                        assert!(
                            !hit.snippet.contains("needle-out"),
                            "{r:?}: searched text outside the root ({})",
                            hit.path
                        );
                        found_inside += 1;
                    }
                }
            });
        }
        stop.store(true, Ordering::Relaxed);
        swap.join().unwrap();
        assert!(listed_inside > 0 && found_inside > 0, "{r:?}");
        assert!(by_path > 0, "{r:?}: the swap was never observed");
    });
}
