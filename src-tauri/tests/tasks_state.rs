//! T-TASK-c — the tasks state per project: derived at open and on every change the permanent watch reports on the
//! `tasks/` folder (real inotify), within 2 s of a change by `kodare-task`; the unavailable states; and the user's
//! changes through Kodare's write gate (quick-add, field edit with the version read, status, comment, reorder).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use kodare_core::platform::os::Canonical;
use kodare_core::tasks::file::Draft;
use kodare_core::tasks::folder::gate_external_folder;
use kodare_core::tasks::model::{Actor, Status};
use kodare_core::tasks::ops::{self, Change};
use kodare_lib::aiws::lock::Locks;
use kodare_lib::decisions::{Locator, Place, UnavailableReason};
use kodare_lib::error::AppError;
use kodare_lib::fs::guard::RootKind;
use kodare_lib::fs::watch::{DecisionsPlace, WatchCore, TASKS_DIR};
use kodare_lib::managed::templates;
use kodare_lib::tasks::{
    archive_at, comment_at, create_at, delete_at, ensure_readme, reorder_at, set_status_at,
    update_at, ArchivePass, Archiver, At, TaskFields, TaskPosition, TasksCore, TasksSummary,
    TasksUpdate,
};

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    config: PathBuf,
    home: PathBuf,
    id: uuid::Uuid,
    locks: Locks,
    updates: Arc<Mutex<Vec<TasksUpdate>>>,
    _watch: WatchCore,
    core: TasksCore,
}

impl Fixture {
    /// A project `p` with the AI workspace `workspace/` (no `tasks/`), watched and kept by the core.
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
        let watch = WatchCore::new(|_| {}).unwrap();
        let place = DecisionsPlace {
            kind: RootKind::Project,
            root: root.clone(),
            aiws: PathBuf::from("workspace"),
        };
        watch.hold_folder("p1", TASKS_DIR, Arc::new(move || Some(place.clone())));
        let updates = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&updates);
        let core = TasksCore::new(move |u| sink.lock().unwrap().push(u));
        let ready = Place::Ready {
            aiws: root.join("workspace"),
            project_root: root.clone(),
        };
        let locate: Locator = Arc::new(move || ready.clone());
        let hook = core.open("p1", locate);
        watch.on_folder("p1", TASKS_DIR, hook);
        Fixture {
            _dir: dir,
            root,
            config,
            home,
            id,
            locks: Locks::default(),
            updates,
            _watch: watch,
            core,
        }
    }

    fn at(&self) -> At<'_> {
        At {
            locks: &self.locks,
            root: &self.root,
            project_id: &self.id,
            config_dir: Some(&self.config),
            home: Some(&self.home),
        }
    }

    fn tasks(&self) -> PathBuf {
        self.root.join("workspace/tasks")
    }

    /// The first update (from now on) whose summary satisfies `ok`, within `limit`.
    fn wait(&self, limit: Duration, ok: impl Fn(&TasksSummary) -> bool) -> Option<Duration> {
        let start = Instant::now();
        while start.elapsed() < limit {
            let hit = self
                .updates
                .lock()
                .unwrap()
                .last()
                .is_some_and(|u| ok(&u.summary));
            if hit {
                return Some(start.elapsed());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        None
    }
}

fn ids(s: &TasksSummary) -> Vec<&str> {
    s.entries.iter().map(|e| e.id.as_str()).collect()
}

#[test]
fn changes_by_the_cli_show_within_two_seconds() {
    let f = Fixture::new();
    // No folder yet: noFolder.
    let first = f.wait(Duration::from_secs(2), |s| s.unavailable.is_some());
    assert!(first.is_some(), "an initial update");
    assert_eq!(
        f.core.summary("p1").unwrap().unavailable.unwrap().reason,
        UnavailableReason::NoFolder
    );
    // `kodare-task new` (the core's operation through the CLI's gate) creates the folder and a task.
    let folder = gate_external_folder(&f.tasks(), true).unwrap();
    let draft = Draft {
        title: "From the CLI".into(),
        ..Draft::default()
    };
    ops::create(&folder, &draft, Actor::Claude, false, SystemTime::now()).unwrap();
    let took = f.wait(Duration::from_secs(4), |s| ids(s) == ["TASK-000001"]);
    assert!(took.is_some_and(|d| d < Duration::from_secs(2)), "{took:?}");
    // `kodare-task start`.
    ops::change(
        &folder,
        "TASK-000001",
        &Change::Start,
        Actor::Claude,
        SystemTime::now(),
    )
    .unwrap();
    let took = f.wait(Duration::from_secs(4), |s| s.counts.in_progress == 1);
    assert!(took.is_some_and(|d| d < Duration::from_secs(2)), "{took:?}");
    let s = f.core.summary("p1").unwrap();
    let e = &s.entries[0];
    assert_eq!(e.status, Status::InProgress);
    assert_eq!(e.rank, Some(0));
    assert_eq!(e.last_log.as_ref().unwrap().text, "started.");
    let detail = f.core.show("p1", "TASK-000001").unwrap();
    assert_eq!(detail.state.task.title, "From the CLI");
    assert_eq!(detail.revision, s.revision);
    assert!(matches!(
        f.core.show("p1", "TASK-000002"),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn the_users_changes_through_the_gate() {
    let f = Fixture::new();
    let now = SystemTime::now();
    // Quick-add makes the folder.
    let a = create_at(&f.at(), "First", false, now).unwrap();
    let b = create_at(&f.at(), "Second", false, now).unwrap();
    let c = create_at(&f.at(), "Urgent", true, now).unwrap();
    assert_eq!(c.task.created_by, Actor::User);
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!(ids(&s), ["TASK-000003", "TASK-000001", "TASK-000002"]);
    assert_eq!(s.counts.todo, 3);

    // An edit with the version read; the old version is refused.
    let fields = TaskFields {
        title: Some("First, renamed".into()),
        labels: Some(vec!["ui".into()]),
        description: Some("What to do.".into()),
        ..TaskFields::default()
    };
    let edited = update_at(&f.at(), &a.task.id, &a.sha256, fields.clone(), now).unwrap();
    assert_eq!(edited.task.title, "First, renamed");
    assert!(matches!(
        update_at(&f.at(), &a.task.id, &a.sha256, fields, now),
        Err(AppError::Changed(_))
    ));

    // Status by the user, logged as user; blocked needs a reason.
    assert!(matches!(
        set_status_at(&f.at(), &b.task.id, Status::Blocked, None, now),
        Err(AppError::Invalid(_))
    ));
    let blocked = set_status_at(
        &f.at(),
        &b.task.id,
        Status::Blocked,
        Some("waits".into()),
        now,
    )
    .unwrap();
    assert_eq!(blocked.task.blocked_reason.as_deref(), Some("waits"));
    let last = blocked.task.log.last().unwrap();
    assert_eq!(last.by.as_deref(), Some("user"));
    assert_eq!(last.text, "moved to Blocked — waits");
    let commented = comment_at(&f.at(), &b.task.id, "see DEC-000012", now).unwrap();
    assert_eq!(commented.task.log.last().unwrap().text, "see DEC-000012");

    // Reorder: only the order file changes.
    let before = std::fs::read(f.tasks().join("TASK-000001.md")).unwrap();
    let order = reorder_at(&f.at(), &a.task.id, TaskPosition::Top, now).unwrap();
    assert_eq!(order, ["TASK-000001", "TASK-000003", "TASK-000002"]);
    let order = reorder_at(&f.at(), &a.task.id, TaskPosition::Todo { index: 1 }, now).unwrap();
    assert_eq!(order, ["TASK-000003", "TASK-000001", "TASK-000002"]);
    assert_eq!(
        std::fs::read(f.tasks().join("TASK-000001.md")).unwrap(),
        before
    );
    let done = set_status_at(&f.at(), &c.task.id, Status::Done, None, now).unwrap();
    assert_eq!(done.task.status, Status::Done);
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!(ids(&s), ["TASK-000001", "TASK-000002", "TASK-000003"]);
    assert_eq!(s.entries[2].rank, None);
    assert_eq!((s.counts.done, s.counts.blocked, s.counts.todo), (1, 1, 1));

    // The AI workspace written for this project only: the owner record names it.
    assert!(f.root.join("workspace/.kodare/owner.json").exists());
}

#[test]
fn archive_delete_and_the_archive_pass() {
    // TASK-000050: the user's archive and delete through the gate; archived tasks read-only from the archive; the
    // pass after a derivation moves what is due.
    let f = Fixture::new();
    let now = SystemTime::now();
    for title in ["A", "B", "C", "D"] {
        create_at(&f.at(), title, false, now).unwrap();
    }
    assert!(matches!(
        archive_at(&f.at(), "TASK-000001", now),
        Err(AppError::Invalid(_))
    ));
    set_status_at(&f.at(), "TASK-000001", Status::Done, None, now).unwrap();
    archive_at(&f.at(), "TASK-000001", now).unwrap();
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!(ids(&s), ["TASK-000002", "TASK-000003", "TASK-000004"]);
    assert_eq!(s.counts.archived, 1);
    let shown = f.core.show("p1", "TASK-000001").unwrap();
    assert!(shown.archived);
    assert!(
        shown.state.file.starts_with("archive/"),
        "{}",
        shown.state.file
    );
    assert_eq!(shown.state.task.status, Status::Done);
    assert!(!f.core.show("p1", "TASK-000002").unwrap().archived);
    let archived = f.core.archived("p1").unwrap();
    assert_eq!(archived.len(), 1);
    assert_eq!(archived[0].id, "TASK-000001");
    assert_eq!(archived[0].rank, None);

    // Delete: the version shown is checked; the ID is retired.
    let sha = s.entries[0].sha256.clone();
    assert!(matches!(
        delete_at(&f.at(), "TASK-000002", Some("0"), now),
        Err(AppError::Changed(_))
    ));
    delete_at(&f.at(), "TASK-000002", Some(&sha), now).unwrap();
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!(ids(&s), ["TASK-000003", "TASK-000004"]);
    assert!(matches!(
        f.core.show("p1", "TASK-000002"),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(
        create_at(&f.at(), "E", false, now).unwrap().task.id,
        "TASK-000005"
    );

    // The pass: a done task due by age leaves the folder before the update is sent.
    set_status_at(&f.at(), "TASK-000003", Status::Done, None, now).unwrap();
    let tasks = f.tasks();
    let ran = Arc::new(Mutex::new(0u32));
    let count = Arc::clone(&ran);
    let archiver: Archiver = Arc::new(move |board, archived, _now| {
        *count.lock().unwrap() += 1;
        assert!(archived.iter().any(|a| a == "TASK-000001"));
        let later = SystemTime::now() + Duration::from_secs(31 * 86_400);
        let due = kodare_core::tasks::archive::candidates(board, later, 30);
        if due.is_empty() {
            return ArchivePass::default();
        }
        let folder = gate_external_folder(&tasks, false).unwrap();
        ArchivePass {
            report: Some(ops::archive_due(&folder, later, 30).unwrap()),
            next_due: None,
        }
    });
    f.core.set_archiver("p1", archiver);
    let s = f.core.refresh_now("p1").unwrap();
    assert!(*ran.lock().unwrap() > 0);
    assert_eq!(ids(&s), ["TASK-000004", "TASK-000005"]);
    assert_eq!(s.counts.archived, 2);
}

#[test]
fn the_first_quick_add_writes_the_protocol_readme_never_over_a_file() {
    // T-TASK-f: the folder the quick-add makes gets Kodare's README, as "Initialize structure" would have written it.
    let f = Fixture::new();
    create_at(&f.at(), "First", false, SystemTime::now()).unwrap();
    let readme = f.tasks().join("README.md");
    assert_eq!(
        std::fs::read_to_string(&readme).unwrap(),
        templates::TASKS_README.content
    );
    // Not a task, not a problem.
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!((s.counts.todo, s.files.len()), (1, 0));
    // An edited README (or an older version) stays as it is.
    std::fs::write(&readme, "mine").unwrap();
    create_at(&f.at(), "Second", false, SystemTime::now()).unwrap();
    assert_eq!(std::fs::read_to_string(&readme).unwrap(), "mine");
    // The helper itself: nothing without a tasks folder, nothing through a link in the README's place.
    let aiws = f.root.join("workspace");
    std::fs::remove_file(&readme).unwrap();
    let outside = f.root.join("elsewhere.md");
    kodare_core::platform::os::symlink(&outside, &readme).unwrap();
    assert!(!ensure_readme(&aiws).unwrap());
    assert!(!outside.exists());
    std::fs::remove_file(&readme).unwrap();
    assert!(ensure_readme(&aiws).unwrap());
    assert!(!ensure_readme(&aiws).unwrap());
    let bare = f.root.join("bare");
    std::fs::create_dir(&bare).unwrap();
    assert!(!ensure_readme(&bare).unwrap());
    assert!(!bare.join(TASKS_DIR).exists());
}

#[test]
fn an_invalid_file_is_listed_not_hidden() {
    let f = Fixture::new();
    create_at(&f.at(), "Fine", false, SystemTime::now()).unwrap();
    let bad = f.tasks().join("TASK-000002.md");
    std::fs::write(&bad, "---\nid: TASK-000002\n---\n").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&bad)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(60))
        .unwrap();
    let s = f.core.refresh_now("p1").unwrap();
    assert_eq!(ids(&s), ["TASK-000001"]);
    assert_eq!(s.counts.invalid, 1);
    assert_eq!(s.files[0].name, "TASK-000002.md");
    assert!(!s.files[0].problems.is_empty());
    assert!(matches!(
        comment_at(&f.at(), "TASK-000002", "x", SystemTime::now()),
        Err(AppError::Invalid(_))
    ));
}
