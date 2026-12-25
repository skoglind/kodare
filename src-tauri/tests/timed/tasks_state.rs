//! The user's changes of the tasks through Kodare's write gate, and the archive pass, on real files.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use kodare_core::platform::os::Canonical;
use kodare_core::project::held;
use kodare_core::tasks::model::Status;
use kodare_lib::aiws::lock::Locks;
use kodare_lib::aiws::At;
use kodare_lib::error::AppError;
use kodare_lib::records::{Locator, Place};
use kodare_lib::tasks::{
    app_archiver, comment_at, create_at, delete_at, ensure_readme, set_status_at, update_at,
    TaskFields, TasksCore, TasksSummary,
};

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    config: PathBuf,
    home: PathBuf,
    id: uuid::Uuid,
    core: TasksCore,
}

impl Fixture {
    /// A project `p` with the AI workspace `workspace/` (no `tasks/`), kept by the core.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonical().unwrap();
        let root = base.join("p");
        let id = uuid::Uuid::new_v4();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare/project.json"),
            format!(r#"{{"version":1,"projectId":"{id}"}}"#),
        )
        .unwrap();
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        let (config, home) = (base.join("config"), base.join("home"));
        std::fs::create_dir_all(&config).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let core = TasksCore::new(|_| {});
        let ready = Place::Ready {
            aiws: root.join("workspace"),
            project_root: root.clone(),
        };
        let locate: Locator = Arc::new(move || ready.clone());
        core.open("p1", locate);
        Fixture {
            _dir: dir,
            root,
            config,
            home,
            id,
            core,
        }
    }

    fn at(&self) -> At<'static> {
        At {
            locks: Locks::global(),
            root: self.root.clone(),
            project_id: self.id,
            config_dir: Some(self.config.clone()),
            home: Some(self.home.clone()),
        }
    }

    fn tasks(&self) -> PathBuf {
        self.root.join("workspace/tasks")
    }
}

fn ids(s: &TasksSummary) -> Vec<&str> {
    s.entries.iter().map(|e| e.id.as_str()).collect()
}

#[test]
fn a_task_changed_since_it_was_shown_is_neither_saved_over_nor_deleted() {
    let f = Fixture::new();
    let now = SystemTime::now();
    let shown = create_at(&f.at(), "First", now).unwrap();
    let id = shown.task.id;
    comment_at(&f.at(), &id, "by another", now).unwrap();
    let fields = TaskFields {
        title: Some("Mine".into()),
        ..TaskFields::default()
    };
    let saved = update_at(&f.at(), &id, &shown.sha256, fields, now);
    assert!(matches!(saved, Err(AppError::Changed(_))));
    let deleted = delete_at(&f.at(), &id, Some(&shown.sha256), now);
    assert!(matches!(deleted, Err(AppError::Changed(_))));
}

/// The app's own pass, after a derivation; which are due is `kodare-core`'s.
#[test]
fn a_done_task_is_archived_in_a_trusted_folder_only() {
    let f = Fixture::new();
    let now = SystemTime::now();
    create_at(&f.at(), "A", now).unwrap();
    let old = now - Duration::from_secs(31 * 86_400);
    set_status_at(&f.at(), "TASK-000001", Status::Done, None, old).unwrap();
    f.core.set_archiver("p1", app_archiver(f.at()));
    held::hold(&f.root);
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!(ids(&s), ["TASK-000001"], "moved in a folder not trusted");
    assert!(held::let_go(&f.root));
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!((ids(&s).len(), s.counts.archived), (0, 1));
}

#[test]
fn the_readme_is_never_written_over_a_file_or_through_a_link() {
    let f = Fixture::new();
    create_at(&f.at(), "First", SystemTime::now()).unwrap();
    let readme = f.tasks().join("README.md");
    std::fs::write(&readme, "mine").unwrap();
    create_at(&f.at(), "Second", SystemTime::now()).unwrap();
    assert_eq!(std::fs::read_to_string(&readme).unwrap(), "mine");
    std::fs::remove_file(&readme).unwrap();
    let outside = f.root.join("elsewhere.md");
    kodare_core::platform::os::symlink(&outside, &readme).unwrap();
    assert!(!ensure_readme(&f.root.join("workspace")).unwrap());
    assert!(!outside.exists());
}
