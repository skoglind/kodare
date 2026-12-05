//! T-DEC-06 — the backend-owned watch on `<aiws>/decisions/` (REQ-DEC-10, ADR-0005 addendum): changes there arrive
//! within 1 s independent of the frontend's sets, under the AI workspace's root; the folder appearing, going away and
//! coming back, a link inside the AI workspace, the AI workspace moving and the project closing; at most two watches.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::fs::guard::RootKind;
use kodare_lib::fs::watch::{
    resolve_watch_set, DecisionsChange, DecisionsPlace, WatchBatch, WatchCore,
};

struct Fixture {
    dir: tempfile::TempDir,
    root: PathBuf,
    core: WatchCore,
    seen: Arc<Mutex<Vec<WatchBatch>>>,
    heard: Arc<Mutex<Vec<DecisionsChange>>>,
    place: Arc<Mutex<Option<DecisionsPlace>>>,
}

/// A project `p` with an AI workspace folder `ai/`, no frontend set, the decisions watch held on `ai`.
fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("p");
    std::fs::create_dir_all(root.join("ai")).unwrap();
    std::fs::create_dir(root.join(".kodare")).unwrap();
    let root = root.canonical().unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    let core = WatchCore::new(move |b| sink.lock().unwrap().push(b)).unwrap();
    let place = Arc::new(Mutex::new(Some(DecisionsPlace {
        kind: RootKind::Project,
        root: root.clone(),
        aiws: PathBuf::from("ai"),
    })));
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hook_heard = Arc::clone(&heard);
    core.on_decisions(
        "p1",
        Arc::new(move |c: &DecisionsChange| hook_heard.lock().unwrap().push(c.clone())),
    );
    let resolver_place = Arc::clone(&place);
    core.hold_decisions(
        "p1",
        Arc::new(move || resolver_place.lock().unwrap().clone()),
    );
    Fixture {
        dir,
        root,
        core,
        seen,
        heard,
        place,
    }
}

fn paths(f: &Fixture, kind: RootKind) -> Vec<String> {
    f.seen
        .lock()
        .unwrap()
        .iter()
        .flat_map(|b| {
            b.projects
                .iter()
                .filter(|p| p.id == "p1" && p.root == kind)
                .flat_map(|p| p.paths.clone())
        })
        .collect()
}

fn reported_in(f: &Fixture, kind: RootKind, path: &str) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(1) {
        if paths(f, kind).iter().any(|x| x == path) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn reported(f: &Fixture, path: &str) -> bool {
    reported_in(f, RootKind::Project, path)
}

fn settle(f: &Fixture) {
    std::thread::sleep(Duration::from_millis(300));
    f.seen.lock().unwrap().clear();
    f.heard.lock().unwrap().clear();
}

fn quiet(f: &Fixture) -> bool {
    std::thread::sleep(Duration::from_millis(400));
    f.seen.lock().unwrap().is_empty()
}

fn write(path: &Path) {
    std::fs::write(path, "schema_version: 1\n").unwrap();
}

#[test]
fn with_no_frontend_set_a_new_decision_is_reported_and_heard() {
    let f = fixture();
    std::fs::create_dir(f.root.join("ai/decisions")).unwrap();
    assert!(reported(&f, "ai/decisions"), "the folder appearing");
    std::thread::sleep(Duration::from_millis(200));
    settle(&f);
    write(&f.root.join("ai/decisions/DEC-000001.decision.yaml"));
    assert!(reported(&f, "ai/decisions/DEC-000001.decision.yaml"));
    let heard = f.heard.lock().unwrap().clone();
    assert!(
        heard
            .iter()
            .any(|c| c.names == vec!["DEC-000001.decision.yaml".to_owned()]),
        "{heard:?}"
    );
    // Other entries of the AI workspace are not this watch's business.
    settle(&f);
    write(&f.root.join("ai/notes.md"));
    assert!(quiet(&f), "{:?}", f.seen.lock().unwrap());
}

#[test]
fn a_frontend_set_update_never_drops_it() {
    let f = fixture();
    std::fs::create_dir_all(f.root.join("ai/decisions")).unwrap();
    std::fs::create_dir(f.root.join("src")).unwrap();
    f.core.hold_decisions("p1", {
        let place = Arc::clone(&f.place);
        Arc::new(move || place.lock().unwrap().clone())
    });
    f.core.set(
        "p1",
        &f.root,
        resolve_watch_set(&f.root, &["src".to_owned()], &[]),
    );
    f.core
        .set("p1", &f.root, resolve_watch_set(&f.root, &[], &[]));
    f.core.clear();
    settle(&f);
    write(&f.root.join("ai/decisions/DEC-000002.decision.yaml"));
    assert!(reported(&f, "ai/decisions/DEC-000002.decision.yaml"));
}

#[test]
fn the_folder_deleted_and_created_again_is_watched_again() {
    let f = fixture();
    let decisions = f.root.join("ai/decisions");
    std::fs::create_dir(&decisions).unwrap();
    assert!(reported(&f, "ai/decisions"));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(f.core.decisions_folder("p1"), Some(decisions.clone()));
    settle(&f);
    std::fs::remove_dir(&decisions).unwrap();
    assert!(reported(&f, "ai/decisions"), "deleted");
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(f.core.decisions_folder("p1"), None);
    assert!(f.heard.lock().unwrap().iter().any(|c| c.folder));
    settle(&f);
    std::fs::create_dir(&decisions).unwrap();
    assert!(reported(&f, "ai/decisions"), "created again");
    std::thread::sleep(Duration::from_millis(200));
    settle(&f);
    write(&decisions.join("DEC-000003.answer.yaml"));
    assert!(reported(&f, "ai/decisions/DEC-000003.answer.yaml"));
}

#[test]
fn an_ai_workspace_outside_the_project_reports_under_its_root() {
    let f = fixture();
    let outside = f.dir.path().join("outside-ai");
    std::fs::create_dir_all(outside.join("decisions")).unwrap();
    let outside = outside.canonical().unwrap();
    *f.place.lock().unwrap() = Some(DecisionsPlace {
        kind: RootKind::AiWorkspace,
        root: outside.clone(),
        aiws: PathBuf::new(),
    });
    f.core.refresh_decisions("p1");
    settle(&f);
    write(&outside.join("decisions/DEC-000004.decision.yaml"));
    assert!(reported_in(
        &f,
        RootKind::AiWorkspace,
        "decisions/DEC-000004.decision.yaml"
    ));
    assert!(paths(&f, RootKind::Project).is_empty());
}

#[test]
fn a_changed_ai_workspace_moves_the_watch() {
    let f = fixture();
    std::fs::create_dir_all(f.root.join("ai/decisions")).unwrap();
    std::fs::create_dir_all(f.root.join("ai2/decisions")).unwrap();
    f.core.refresh_decisions("p1");
    // The project's settings change (the AI workspace setting): the watcher asks the resolver again by itself. Its
    // `.kodare/` is watched with the project's frontend set.
    f.core
        .set("p1", &f.root, resolve_watch_set(&f.root, &[], &[]));
    *f.place.lock().unwrap() = Some(DecisionsPlace {
        kind: RootKind::Project,
        root: f.root.clone(),
        aiws: PathBuf::from("ai2"),
    });
    std::fs::write(f.root.join(".kodare/settings.json"), "{}").unwrap();
    assert!(reported(&f, ".kodare/settings.json"));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(
        f.core.decisions_folder("p1"),
        Some(f.root.join("ai2/decisions"))
    );
    settle(&f);
    write(&f.root.join("ai/decisions/DEC-000005.decision.yaml"));
    assert!(quiet(&f), "{:?}", f.seen.lock().unwrap());
    write(&f.root.join("ai2/decisions/DEC-000006.decision.yaml"));
    assert!(reported(&f, "ai2/decisions/DEC-000006.decision.yaml"));
    // An AI workspace that cannot be read now: nothing is watched for it.
    *f.place.lock().unwrap() = None;
    f.core.refresh_decisions("p1");
    assert!(!f.core.watched().contains(&f.root.join("ai2")));
    assert!(!f.core.watched().contains(&f.root.join("ai2/decisions")));
}

#[test]
fn a_closed_project_ends_it_and_it_costs_at_most_two_watches() {
    let f = fixture();
    std::fs::create_dir_all(f.root.join("ai/decisions")).unwrap();
    f.core.release_decisions("p1");
    let before = f.core.watched();
    f.core.hold_decisions("p1", {
        let place = Arc::clone(&f.place);
        Arc::new(move || place.lock().unwrap().clone())
    });
    let during = f.core.watched();
    assert!(during.len() <= before.len() + 2, "{during:?}");
    assert!(during.contains(&f.root.join("ai")));
    assert!(during.contains(&f.root.join("ai/decisions")));
    f.core.remove("p1");
    assert_eq!(f.core.watched(), before);
    settle(&f);
    write(&f.root.join("ai/decisions/DEC-000007.decision.yaml"));
    assert!(quiet(&f));
}

#[test]
fn a_linked_folder_is_watched_at_its_target_only_inside_the_ai_workspace() {
    let f = fixture();
    std::fs::create_dir_all(f.root.join("ai/store/real")).unwrap();
    kodare_core::platform::os::symlink("store/real", f.root.join("ai/decisions")).unwrap();
    f.core.refresh_decisions("p1");
    assert_eq!(
        f.core.decisions_folder("p1"),
        Some(f.root.join("ai/store/real"))
    );
    settle(&f);
    write(&f.root.join("ai/store/real/DEC-000008.decision.yaml"));
    assert!(
        reported(&f, "ai/decisions/DEC-000008.decision.yaml"),
        "under the link's name"
    );
    // A link out of the AI workspace (into the project, or outside it) is not followed.
    std::fs::create_dir_all(f.root.join("elsewhere")).unwrap();
    kodare_core::platform::os::remove_symlink(f.root.join("ai/decisions")).unwrap();
    kodare_core::platform::os::symlink("../elsewhere", f.root.join("ai/decisions")).unwrap();
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(f.core.decisions_folder("p1"), None);
    assert!(!f.core.watched().contains(&f.root.join("elsewhere")));
    settle(&f);
    write(&f.root.join("elsewhere/DEC-000009.decision.yaml"));
    assert!(quiet(&f), "{:?}", f.seen.lock().unwrap());
}
