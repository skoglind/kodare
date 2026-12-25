//! Targeted watching: changes in watched directories arrive as batches of root-relative paths
//! soon; reads do not count; a directory that goes away is watched again when it comes back;
//! links are reported under the page's names.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::files::watch::{resolve_watch_set, WatchBatch, WatchCore};

use super::support;

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    core: WatchCore,
    seen: Arc<Mutex<Vec<WatchBatch>>>,
}

fn wires(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("p");
    std::fs::create_dir_all(root.join("src")).unwrap();
    let root = root.canonical().unwrap();
    std::fs::create_dir(root.join(".kodare")).unwrap();
    std::fs::write(root.join("src/a.txt"), "a\n").unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    let core = support::new_watch(move |b| sink.lock().unwrap().push(b));
    core.set(
        "p1",
        &root,
        resolve_watch_set(&root, &wires(&["", "src"]), &[]),
    );
    Fixture {
        _dir: dir,
        root,
        core,
        seen,
    }
}

fn all_paths(f: &Fixture, id: &str) -> Vec<String> {
    f.seen
        .lock()
        .unwrap()
        .iter()
        .flat_map(|b| {
            b.projects
                .iter()
                .filter(|p| p.id == id)
                .flat_map(|p| p.paths.clone())
        })
        .collect()
}

fn reported_for(f: &Fixture, id: &str, path: &str) -> bool {
    waited(|| all_paths(f, id).iter().any(|x| x == path))
}

/// For what must come; long, for a machine with much else to do.
fn waited(ok: impl Fn() -> bool) -> bool {
    let start = Instant::now();
    while !ok() {
        if start.elapsed() > Duration::from_secs(10) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    true
}

fn reported(f: &Fixture, path: &str) -> bool {
    reported_for(f, "p1", path)
}

static SYNCS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Waits until everything reported so far has arrived: a file written last in a watched folder `dir` ("" is the root)
/// of project `id` is reported after the events that came before it (one queue, in order), so its report means the
/// earlier ones have been delivered. Waits for that event, not for a time.
fn sync_for(f: &Fixture, id: &str, dir: &str) {
    let n = SYNCS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let name = format!("zz-sync-{n}.txt");
    let rel = if dir.is_empty() {
        name.clone()
    } else {
        format!("{dir}/{name}")
    };
    std::fs::write(f.root.join(&rel), "").unwrap();
    assert!(
        reported_for(f, id, &rel),
        "the sync file was never reported"
    );
}

/// Forgets what was reported until now, once it has all arrived.
fn settle(f: &Fixture) {
    settle_in(f, "");
}

fn settle_in(f: &Fixture, dir: &str) {
    sync_for(f, "p1", dir);
    f.seen.lock().unwrap().clear();
}

fn until(what: &str, ok: impl Fn() -> bool) {
    assert!(waited(ok), "{what}");
}

#[test]
fn an_open_document_changing_in_place_atomically_or_deleted_is_reported() {
    let f = fixture();
    settle(&f);
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(f.root.join("src/a.txt"))
        .unwrap();
    writeln!(file, "more").unwrap();
    drop(file);
    assert!(reported(&f, "src/a.txt"), "append");
    settle(&f);
    std::fs::write(f.root.join("src/.a.txt.tmp"), "new\n").unwrap();
    std::fs::rename(f.root.join("src/.a.txt.tmp"), f.root.join("src/a.txt")).unwrap();
    assert!(reported(&f, "src/a.txt"), "atomic replace");
    settle(&f);
    std::fs::remove_file(f.root.join("src/a.txt")).unwrap();
    assert!(reported(&f, "src/a.txt"), "deletion");
}

#[test]
fn a_watched_folder_deleted_and_created_again_is_watched_again() {
    let f = fixture();
    settle(&f);
    std::fs::remove_dir_all(f.root.join("src")).unwrap();
    assert!(reported(&f, "src"), "deleted");
    std::fs::create_dir(f.root.join("src")).unwrap();
    assert!(reported(&f, "src"), "created again");
    let src = f.root.join("src");
    until("watched again", || f.core.watched().contains(&src));
    settle(&f);
    std::fs::write(f.root.join("src/b.txt"), "").unwrap();
    assert!(reported(&f, "src/b.txt"), "a file in the recreated folder");
}

#[test]
fn the_requested_set_goes_through_the_guard() {
    let f = fixture();
    kodare_core::platform::os::symlink("/etc", f.root.join("out")).unwrap();
    let set = resolve_watch_set(
        &f.root,
        &wires(&["src", "../x", "/etc", "out", "missing", "a/../../x"]),
        &wires(&["../y/z.txt", "out/passwd", "src/a.txt"]),
    );
    let dirs: Vec<&Path> = set.dirs.keys().map(PathBuf::as_path).collect();
    assert_eq!(dirs, vec![f.root.join("src").as_path()], "{dirs:?}");
    assert!(set.link_targets.is_empty());
}

#[test]
fn a_dropped_core_releases_its_inotify_instance() {
    // A few hundred cores exceed the per-user inotify limit (128 by default) unless each is
    // released; a refusal is retried for 2 s by `support::new_watch`, but a leak never recovers.
    for _ in 0..300 {
        drop(support::new_watch(|_| {}));
    }
}
