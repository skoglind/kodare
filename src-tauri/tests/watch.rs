//! Targeted watching (T-M4-02, AC-M4-01, ADR-0005, D-051): changes in watched directories arrive as batches of
//! root-relative paths within 1 s; reads do not count; Kodare's own `.kodare/project.json` is ignored; a directory that
//! goes away stops being watched and is watched again when it comes back; links are reported under the frontend's
//! names; removed projects stop.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::fs::watch::{resolve_watch_set, WatchBatch, WatchCore};

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    core: WatchCore,
    seen: Arc<Mutex<Vec<WatchBatch>>>,
}

fn wires(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

/// A new core; an inotify refusal is retried for up to 2 s (the desktop may use most of the per-user instances, and
/// tests running in parallel each hold one while another test's dropped cores are being closed).
fn new_core(sink: impl Fn(WatchBatch) + Send + Sync + Clone + 'static) -> WatchCore {
    let started = Instant::now();
    loop {
        match WatchCore::new(sink.clone()) {
            Ok(core) => return core,
            Err(e) if started.elapsed() > Duration::from_secs(2) => panic!("no watcher: {e}"),
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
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
    let core = new_core(move |b| sink.lock().unwrap().push(b));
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

/// Waits up to 1 s for `path` of project `id` to be reported.
fn reported_for(f: &Fixture, id: &str, path: &str) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(1) {
        if all_paths(f, id).iter().any(|x| x == path) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn reported(f: &Fixture, path: &str) -> bool {
    reported_for(f, "p1", path)
}

fn settle(f: &Fixture) {
    std::thread::sleep(Duration::from_millis(300));
    f.seen.lock().unwrap().clear();
}

fn quiet(f: &Fixture) -> bool {
    std::thread::sleep(Duration::from_millis(400));
    f.seen.lock().unwrap().is_empty()
}

#[test]
fn an_open_document_changing_in_place_atomically_or_deleted_is_reported_within_a_second() {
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
fn reading_a_file_or_listing_a_folder_is_not_a_change() {
    let f = fixture();
    std::fs::write(f.root.join(".kodare/settings.json"), "{}").unwrap();
    settle(&f);
    let _ = std::fs::read(f.root.join("src/a.txt")).unwrap();
    let _ = std::fs::read_dir(f.root.join("src")).unwrap().count();
    let _ = std::fs::read(f.root.join(".kodare/settings.json")).unwrap();
    assert!(quiet(&f), "{:?}", f.seen.lock().unwrap());
}

#[test]
fn entries_created_renamed_or_removed_in_a_watched_directory_are_reported() {
    let f = fixture();
    settle(&f);
    std::fs::write(f.root.join("src/new.rs"), "").unwrap();
    assert!(reported(&f, "src/new.rs"), "create");
    // Both names of a rename, the old one too: a tab on it learns that it went away (F-M4-T-03).
    settle(&f);
    std::fs::rename(f.root.join("src/new.rs"), f.root.join("src/renamed.rs")).unwrap();
    assert!(reported(&f, "src/renamed.rs"), "rename: new name");
    assert!(reported(&f, "src/new.rs"), "rename: old name");
    std::fs::create_dir(f.root.join("dir")).unwrap();
    assert!(reported(&f, "dir"), "directory in the root");
    settle(&f);
    std::fs::rename(f.root.join("dir"), f.root.join("dir2")).unwrap();
    assert!(reported(&f, "dir2"), "directory renamed: new name");
    assert!(reported(&f, "dir"), "directory renamed: old name");
    settle(&f);
    std::fs::remove_dir(f.root.join("dir2")).unwrap();
    assert!(reported(&f, "dir2"), "directory removed");
}

#[test]
fn a_file_renamed_away_is_reported_under_its_old_name() {
    let f = fixture();
    settle(&f);
    std::fs::rename(f.root.join("src/a.txt"), f.root.join("src/b.txt")).unwrap();
    assert!(reported(&f, "src/a.txt"), "the old name");
}

#[test]
fn a_watched_folder_deleted_and_created_again_is_watched_again() {
    let f = fixture();
    settle(&f);
    std::fs::remove_dir_all(f.root.join("src")).unwrap();
    assert!(reported(&f, "src"), "deleted");
    std::fs::create_dir(f.root.join("src")).unwrap();
    assert!(reported(&f, "src"), "created again");
    std::thread::sleep(Duration::from_millis(200));
    settle(&f);
    std::fs::write(f.root.join("src/b.txt"), "").unwrap();
    assert!(reported(&f, "src/b.txt"), "a file in the recreated folder");
}

#[test]
fn a_watched_folder_moved_away_is_not_reported_from_its_new_place() {
    let f = fixture();
    // Only `src` and its parent... watch `src` alone (as for an open document whose folder's parent is collapsed).
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["src"]), &[]),
    );
    settle(&f);
    let outside = f._dir.path().join("outside");
    std::fs::rename(f.root.join("src"), &outside).unwrap();
    std::thread::sleep(Duration::from_millis(400));
    settle(&f);
    std::fs::write(outside.join("secret-name.txt"), "").unwrap();
    assert!(quiet(&f), "{:?}", f.seen.lock().unwrap());
}

#[test]
fn kodare_own_files_are_ignored_but_project_settings_are_reported() {
    let f = fixture();
    settle(&f);
    std::fs::write(f.root.join(".kodare/project.json"), "{}").unwrap();
    std::fs::write(f.root.join(".kodare/settings.json"), "{}").unwrap();
    assert!(reported(&f, ".kodare/settings.json"));
    // The shared config.json too (a `git pull` changes it; the frontend reads the settings again, D-147).
    settle(&f);
    std::fs::write(f.root.join(".kodare/config.json"), "{}").unwrap();
    assert!(reported(&f, ".kodare/config.json"));
    assert!(!all_paths(&f, "p1")
        .iter()
        .any(|p| p == ".kodare/project.json"));
    // The Kodare layout's folders (TASK-000078) are reported; Kodare's own records are not.
    settle(&f);
    std::fs::write(f.root.join(".kodare/lock"), "").unwrap();
    std::fs::write(f.root.join(".kodare/activity.jsonl"), "").unwrap();
    std::fs::create_dir(f.root.join(".kodare/tasks")).unwrap();
    assert!(reported(&f, ".kodare/tasks"));
    let all = all_paths(&f, "p1");
    assert!(
        !all.iter()
            .any(|p| p == ".kodare/lock" || p == ".kodare/activity.jsonl"),
        "{all:?}"
    );
}

#[test]
fn the_global_settings_file_sets_its_flag() {
    let f = fixture();
    let global = f._dir.path().join("config");
    std::fs::create_dir(&global).unwrap();
    f.core.watch_global(&global);
    settle(&f);
    std::fs::write(global.join("settings.json"), "{}").unwrap();
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(1)
        && !f.seen.lock().unwrap().iter().any(|b| b.global_settings)
    {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(f.seen.lock().unwrap().iter().any(|b| b.global_settings));
}

// F-T-M4-05-02: a global settings file that is a link (dotfiles) is followed to its target.
#[test]
fn a_linked_global_settings_file_is_followed_to_its_target() {
    let f = fixture();
    let global = f._dir.path().join("config");
    let dotfiles = f._dir.path().join("dotfiles");
    std::fs::create_dir(&global).unwrap();
    std::fs::create_dir(&dotfiles).unwrap();
    std::fs::write(dotfiles.join("kodare.json"), "{}").unwrap();
    kodare_core::platform::os::symlink(dotfiles.join("kodare.json"), global.join("settings.json"))
        .unwrap();
    f.core.watch_global(&global);
    settle(&f);
    f.seen.lock().unwrap().clear();
    std::fs::write(dotfiles.join("kodare.json"), r#"{"terminal":{}}"#).unwrap();
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(1)
        && !f.seen.lock().unwrap().iter().any(|b| b.global_settings)
    {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(f.seen.lock().unwrap().iter().any(|b| b.global_settings));
}

#[test]
fn a_folder_or_document_reached_through_a_link_is_reported_under_the_link() {
    let f = fixture();
    std::fs::create_dir(f.root.join("real")).unwrap();
    kodare_core::platform::os::symlink("real", f.root.join("link")).unwrap();
    std::fs::write(f.root.join("real/t.txt"), "").unwrap();
    kodare_core::platform::os::symlink("real/t.txt", f.root.join("doc.txt")).unwrap();
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "link"]), &wires(&["doc.txt"])),
    );
    settle(&f);
    std::fs::write(f.root.join("real/t.txt"), "changed").unwrap();
    assert!(reported(&f, "link/t.txt"), "{:?}", all_paths(&f, "p1"));
    assert!(reported(&f, "doc.txt"), "{:?}", all_paths(&f, "p1"));
}

#[test]
fn nested_projects_only_hear_about_folders_they_watch() {
    let f = fixture();
    let sub = f.root.join("src");
    std::fs::create_dir(sub.join(".kodare")).unwrap();
    f.core
        .set("p2", &sub, resolve_watch_set(&sub, &wires(&[""]), &[]));
    settle(&f);
    std::fs::write(sub.join(".kodare/project.json"), "{}").unwrap();
    std::thread::sleep(Duration::from_millis(400));
    assert!(
        !all_paths(&f, "p1").iter().any(|p| p.contains(".kodare")),
        "{:?}",
        all_paths(&f, "p1")
    );
}

#[test]
fn removed_projects_and_folders_stop_being_watched_and_shared_folders_stay() {
    let f = fixture();
    assert!(f.core.watched().contains(&f.root.join("src")));
    let sub = f.root.join("src");
    f.core
        .set("p2", &sub, resolve_watch_set(&sub, &wires(&[""]), &[]));
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&[""]), &[]),
    );
    assert!(f.core.watched().contains(&sub), "still used by p2");
    f.core.remove("p2");
    assert!(!f.core.watched().contains(&sub));
    f.core.remove("p1");
    assert!(f.core.watched().is_empty(), "{:?}", f.core.watched());
    settle(&f);
    std::fs::write(f.root.join("late.txt"), "").unwrap();
    assert!(quiet(&f));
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
fn git_state_files_are_reported_and_the_rest_of_git_is_not() {
    // REQ-GIT-04, AC-M9-12 (T-M9-03): HEAD, the index, branch refs and operation markers; not objects, logs or locks.
    let f = fixture();
    std::fs::create_dir_all(f.root.join(".git/refs/heads")).unwrap();
    std::fs::create_dir_all(f.root.join(".git/objects")).unwrap();
    // The set is sent again once `.git` exists (as the frontend does on every change of its set).
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "src"]), &[]),
    );
    settle(&f);
    std::fs::write(f.root.join(".git/index.lock"), "x").unwrap();
    std::fs::rename(f.root.join(".git/index.lock"), f.root.join(".git/index")).unwrap();
    assert!(reported(&f, ".git/index"));
    std::fs::write(f.root.join(".git/refs/heads/main"), "abc\n").unwrap();
    assert!(reported(&f, ".git/refs/heads/main"));
    std::fs::write(f.root.join(".git/MERGE_HEAD"), "abc\n").unwrap();
    assert!(reported(&f, ".git/MERGE_HEAD"));
    settle(&f);
    std::fs::write(f.root.join(".git/FETCH_HEAD"), "x").unwrap();
    std::fs::write(f.root.join(".git/refs/heads/main.lock"), "x").unwrap();
    std::fs::write(f.root.join(".git/objects/ab"), "x").unwrap();
    assert!(
        !all_paths(&f, "p1").iter().any(|p| p.starts_with(".git")) && quiet_git(&f),
        "{:?}",
        all_paths(&f, "p1")
    );
}

#[test]
fn worktree_records_are_reported_when_added_removed_or_locked() {
    // T-UX-02: `git worktree add/remove/lock` change `.git/worktrees`; the Files tab's group follows.
    let f = fixture();
    std::fs::create_dir_all(f.root.join(".git/refs/heads")).unwrap();
    std::fs::write(f.root.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "src"]), &[]),
    );
    settle(&f);
    // The records' folder appears in the git directory (the first `git worktree add`).
    std::fs::create_dir(f.root.join(".git/worktrees")).unwrap();
    assert!(reported(&f, ".git/worktrees"));
    // Sent again (as the frontend does on that path): the folder and each record are watched.
    std::fs::create_dir(f.root.join(".git/worktrees/one")).unwrap();
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "src"]), &[]),
    );
    settle(&f);
    std::fs::create_dir(f.root.join(".git/worktrees/two")).unwrap();
    assert!(reported(&f, ".git/worktrees/two"));
    std::fs::write(f.root.join(".git/worktrees/one/locked"), "busy").unwrap();
    assert!(reported(&f, ".git/worktrees/one/locked"));
    settle(&f);
    // The rest of a record (its index, logs) is noise.
    std::fs::write(f.root.join(".git/worktrees/one/index"), "x").unwrap();
    assert!(quiet_git(&f), "{:?}", all_paths(&f, "p1"));
    std::fs::remove_dir_all(f.root.join(".git/worktrees/two")).unwrap();
    assert!(reported(&f, ".git/worktrees/two"));
}

fn quiet_git(f: &Fixture) -> bool {
    std::thread::sleep(Duration::from_millis(400));
    !all_paths(f, "p1").iter().any(|p| p.starts_with(".git"))
}

#[test]
fn an_expanded_git_folder_reports_all_its_entries() {
    // F-M9-R-08: the filter applies to `.git` watched for the Git source only, not to one the user expanded.
    let f = fixture();
    std::fs::create_dir_all(f.root.join(".git/refs/heads")).unwrap();
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "src", ".git"]), &[]),
    );
    settle(&f);
    std::fs::write(f.root.join(".git/description"), "x").unwrap();
    assert!(reported(&f, ".git/description"));
}

#[test]
fn a_linked_git_refs_folder_is_not_watched() {
    // F-M9-S-04: `.git/refs` linked outside the project gives no watch there.
    let f = fixture();
    let outside = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(outside.path().join("heads")).unwrap();
    std::fs::create_dir(f.root.join(".git")).unwrap();
    kodare_core::platform::os::symlink(outside.path(), f.root.join(".git/refs")).unwrap();
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "src"]), &[]),
    );
    settle(&f);
    std::fs::write(outside.path().join("heads/main"), "x").unwrap();
    assert!(quiet_git(&f), "{:?}", all_paths(&f, "p1"));
}

#[test]
fn git_dirs_are_found_above_the_root_for_worktrees_and_nested_refs() {
    // T-M9-08 (F-M9-R-04): a project in a repository subfolder, nested branch and remote refs, a `.git` file.
    use kodare_lib::fs::watch::git_watch_dirs;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().canonical().unwrap().join("repo");
    for d in [
        ".git/refs/heads/feature/deep",
        ".git/refs/remotes/origin",
        "sub/project",
    ] {
        std::fs::create_dir_all(repo.join(d)).unwrap();
    }
    std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    let wires: Vec<String> = git_watch_dirs(&repo.join("sub/project"))
        .into_iter()
        .map(|(_, w)| w)
        .collect();
    for w in [
        ".git",
        ".git/refs/heads",
        ".git/refs/heads/feature",
        ".git/refs/heads/feature/deep",
        ".git/refs/remotes",
        ".git/refs/remotes/origin",
    ] {
        assert!(wires.contains(&w.to_owned()), "{w}: {wires:?}");
    }
    // A worktree: `.git` is a file naming its git directory, whose `commondir` is the main one.
    let wt_git = repo.join(".git/worktrees/wt");
    std::fs::create_dir_all(&wt_git).unwrap();
    std::fs::write(wt_git.join("HEAD"), "x\n").unwrap();
    std::fs::write(wt_git.join("commondir"), "../..\n").unwrap();
    let wt = dir.path().join("wt");
    std::fs::create_dir(&wt).unwrap();
    std::fs::write(wt.join(".git"), format!("gitdir: {}\n", wt_git.display())).unwrap();
    let found: Vec<PathBuf> = git_watch_dirs(&wt).into_iter().map(|(p, _)| p).collect();
    assert!(
        found.contains(&wt_git) && found.contains(&repo.join(".git")),
        "{found:?}"
    );
    // The worktree records (T-UX-02): the folder and each record, from the main repository.
    let wires: Vec<String> = git_watch_dirs(&repo).into_iter().map(|(_, w)| w).collect();
    for w in [".git/worktrees", ".git/worktrees/wt"] {
        assert!(wires.contains(&w.to_owned()), "{w}: {wires:?}");
    }
}

#[test]
fn a_commit_on_a_nested_branch_in_a_parent_repository_is_reported() {
    let f = fixture();
    // The fixture's root is the project; make its parent the repository.
    let repo = f.root.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(repo.join(".git/refs/heads/feature")).unwrap();
    std::fs::write(repo.join(".git/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &wires(&["", "src"]), &[]),
    );
    settle(&f);
    std::fs::write(repo.join(".git/refs/heads/feature/x"), "abc\n").unwrap();
    assert!(reported(&f, ".git/refs/heads/feature/x"));
}

#[test]
fn a_dropped_core_releases_its_inotify_instance() {
    // T-INV-87: the collector thread held the watcher strongly, so every WatchCore kept its inotify instance for the
    // life of the process; a few hundred cores exceed the per-user limit (128 by default) unless each is released
    // (a refusal is retried for 2 s by `new_core`: a leak never recovers).
    for _ in 0..300 {
        drop(new_core(|_| {}));
    }
}
