//! The backend's own watch on the AI workspace's `decisions/`: it follows the folder when that goes away and comes back,
//! or the AI workspace moves, and never out of the AI workspace.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kodare_core::platform::os::{remove_symlink, symlink, Canonical};
use kodare_lib::files::watch::{
    resolve_watch_set, AiwsPlace, FolderChange, WatchCore, DECISIONS_DIR,
};
use kodare_lib::fs::guard::RootKind;

use crate::support;

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    core: WatchCore,
    heard: Arc<Mutex<Vec<String>>>,
    aiws: Arc<Mutex<&'static str>>,
}

/// A project with the folders `made` and an AI workspace `ai/`, whose decisions are watched.
fn fixture(made: &[&str]) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    for name in [".kodare", "ai"].iter().chain(made) {
        std::fs::create_dir_all(root.join(name)).unwrap();
    }
    let core = support::new_watch(|_| {});
    let heard = Arc::new(Mutex::new(Vec::new()));
    let names = Arc::clone(&heard);
    let hook = move |c: &FolderChange| names.lock().unwrap().extend(c.names.clone());
    core.on_folder("p1", DECISIONS_DIR, Arc::new(hook));
    let f = Fixture {
        _dir: dir,
        root,
        core,
        heard,
        aiws: Arc::new(Mutex::new("ai")),
    };
    f.hold();
    f
}

impl Fixture {
    fn hold(&self) {
        let (aiws, root) = (Arc::clone(&self.aiws), self.root.clone());
        let resolve = move || {
            Some(AiwsPlace {
                kind: RootKind::Project,
                root: root.clone(),
                aiws: PathBuf::from(*aiws.lock().unwrap()),
            })
        };
        let resolve = Arc::new(resolve);
        self.core.hold_folder("p1", DECISIONS_DIR, resolve, || true);
    }

    fn watches(&self, folder: Option<&str>) {
        let folder = folder.map(|name| self.root.join(name));
        support::term::eventually(&format!("{folder:?}"), Duration::from_secs(20), || {
            self.core.folder_watched("p1", DECISIONS_DIR) == folder
        });
    }

    /// The next decision that is heard of is the one written to `folder`.
    fn hears(&self, folder: &str, name: &str) {
        std::fs::write(self.root.join(folder).join(name), "schema_version: 1\n").unwrap();
        let heard = || self.heard.lock().unwrap().clone();
        support::term::eventually(name, Duration::from_secs(20), || {
            heard().iter().any(|n| n.starts_with("DEC-"))
        });
        assert_eq!(
            heard().iter().find(|n| n.starts_with("DEC-")).unwrap(),
            name
        );
        self.heard.lock().unwrap().clear();
    }
}

#[test]
fn the_folder_deleted_and_created_again_is_watched_again() {
    let f = fixture(&[]);
    let decisions = f.root.join("ai/decisions");
    f.watches(None);
    std::fs::create_dir(&decisions).unwrap();
    f.watches(Some("ai/decisions"));
    std::fs::remove_dir(&decisions).unwrap();
    f.watches(None);
    std::fs::create_dir(&decisions).unwrap();
    f.watches(Some("ai/decisions"));
    f.hears("ai/decisions", "DEC-000003.answer.yaml");
}

/// The watcher asks by itself where it is when the project's settings change.
#[test]
fn a_changed_ai_workspace_moves_the_watch() {
    let f = fixture(&["ai/decisions", "ai2/decisions"]);
    f.watches(Some("ai/decisions"));
    let set = resolve_watch_set(&f.root, &[], &[]);
    f.core.set("p1", &f.root, set);
    *f.aiws.lock().unwrap() = "ai2";
    std::fs::write(f.root.join(".kodare/settings.json"), "{}").unwrap();
    f.watches(Some("ai2/decisions"));
    let old = f.root.join("ai/decisions/DEC-000005.decision.yaml");
    std::fs::write(old, "").unwrap();
    f.hears("ai2/decisions", "DEC-000006.decision.yaml");
}

#[test]
fn a_linked_folder_is_watched_at_its_target_only_inside_the_ai_workspace() {
    let f = fixture(&["ai/store/real", "elsewhere"]);
    let link = f.root.join("ai/decisions");
    symlink("store/real", &link).unwrap();
    f.watches(Some("ai/store/real"));
    f.hears("ai/store/real", "DEC-000008.decision.yaml");
    remove_symlink(&link).unwrap();
    symlink(Path::new("../elsewhere"), &link).unwrap();
    f.watches(None);
    assert!(!f.core.watched().contains(&f.root.join("elsewhere")));
}
