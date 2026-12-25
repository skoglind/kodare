//! The decisions state per project, on real files: a file being written; whose each answer is; the archive pass.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::activity::record_chat_answer;
use kodare_core::platform::os::Canonical;
use kodare_core::project::held;
use kodare_lib::activity::{Activity, AnsweredData, Key, Provenance};
use kodare_lib::aiws::lock::Locks;
use kodare_lib::aiws::At;
use kodare_lib::decisions::{
    app_archiver, Archiver, DecisionsCore, DecisionsSummary, DecisionsUpdate,
};
use kodare_lib::files::watch::{AiwsPlace, WatchCore, DECISIONS_DIR};
use kodare_lib::fs::guard::RootKind;
use kodare_lib::records::{Locator, Place};

use crate::support;

/// For a wait whose length is not what the test is about: only a hang reaches it.
const LONG: Duration = Duration::from_secs(20);

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("crates/kodare-core/tests/fixtures/decisions")
}

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    place: Arc<Mutex<Place>>,
    updates: Arc<Mutex<Vec<DecisionsUpdate>>>,
    _watch: WatchCore,
    core: DecisionsCore,
}

impl Fixture {
    fn decisions(&self) -> PathBuf {
        self.root.join("ai/decisions")
    }

    fn copy(&self, from: &str, name: &str) {
        std::fs::copy(
            fixtures().join(from).join(name),
            self.decisions().join(name),
        )
        .unwrap();
    }

    /// The app's own, with a config folder and a home of the test's.
    fn archiver(&self) -> Archiver {
        let base = self.root.parent().unwrap();
        let settings = r#"{"aiWorkspace":{"directory":"ai"}}"#;
        std::fs::write(self.root.join(".kodare/settings.json"), settings).unwrap();
        app_archiver(At {
            locks: Locks::global(),
            root: self.root.clone(),
            project_id: uuid::Uuid::new_v4(),
            config_dir: Some(base.join("config")),
            home: Some(base.join("home")),
        })
    }

    fn latest(&self) -> Option<DecisionsSummary> {
        self.updates
            .lock()
            .unwrap()
            .last()
            .map(|u| u.summary.clone())
    }

    /// The first update (from now on) whose summary satisfies `ok`.
    fn wait(&self, what: &str, ok: impl Fn(&DecisionsSummary) -> bool) {
        let start = Instant::now();
        while !self.latest().is_some_and(|s| ok(&s)) {
            assert!(start.elapsed() < LONG, "{what}: {:?}", self.latest());
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

fn has(s: &DecisionsSummary, id: &str) -> bool {
    s.entries.iter().any(|e| e.id == id)
}

/// A project `p` with the AI workspace `ai/`, watched and kept by the cores.
fn fixture_with(activity: Activity) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("p");
    std::fs::create_dir_all(root.join("ai/decisions")).unwrap();
    std::fs::create_dir(root.join(".kodare")).unwrap();
    let root = root.canonical().unwrap();
    let place = Arc::new(Mutex::new(Place::Ready {
        aiws: root.join("ai"),
        project_root: root.clone(),
    }));
    let watched = AiwsPlace {
        kind: RootKind::Project,
        root: root.clone(),
        aiws: PathBuf::from("ai"),
    };
    let watch = support::new_watch(|_| {});
    let resolve = Arc::new(move || Some(watched.clone()));
    watch.hold_folder("p1", DECISIONS_DIR, resolve, || true);
    let updates = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&updates);
    let core = DecisionsCore::new(activity, move |u| sink.lock().unwrap().push(u));
    let locate_place = Arc::clone(&place);
    let locate: Locator = Arc::new(move || locate_place.lock().unwrap().clone());
    let hook = core.open("p1", locate);
    watch.on_folder("p1", DECISIONS_DIR, hook);
    Fixture {
        _dir: dir,
        root,
        place,
        updates,
        _watch: watch,
        core,
    }
}

fn fixture() -> Fixture {
    fixture_with(Activity::default())
}

/// Half a file is one that is being written, until it has stood so for a while: no further event tells of that.
#[test]
fn a_file_being_written_is_not_invalid_and_is_checked_again_after_the_window() {
    let f = fixture();
    f.wait("the state at open", |_| true);
    let text = std::fs::read(fixtures().join("valid").join(DECISION)).unwrap();
    std::fs::write(f.decisions().join(DECISION), &text[..text.len() / 2]).unwrap();
    f.wait("being written", |s| s.counts.incomplete == 1);
    assert_eq!(f.latest().unwrap().counts.invalid, 0);
    f.wait("checked again", |s| {
        s.counts.invalid == 1 && s.counts.incomplete == 0
    });
}

const DECISION: &str = "DEC-000012.decision.yaml";
const FIRST: &str = "DEC-000012.answer.yaml";
const SECOND: &str = "DEC-000012.answer.2.yaml";

/// DEC-000012 with two answers; only the second was given in Kodare on this machine.
fn answered(activity: &Activity) -> Fixture {
    let f = fixture_with(activity.clone());
    for name in [DECISION, FIRST, SECOND] {
        f.copy("valid", name);
    }
    let read = |name: &str| std::fs::read(f.decisions().join(name)).unwrap();
    let data = AnsweredData::new("DEC-000012", 2, SECOND, &read(SECOND), &read(DECISION));
    activity.record_answer(&f.root, &data);
    f
}

/// Whoever can write the file can write an answer: only Kodare's own record says that the user gave it.
#[test]
fn an_answer_is_the_users_only_by_this_machines_record() {
    let config = tempfile::tempdir().unwrap();
    let activity = Activity::load(Some(config.path()));
    let f = answered(&activity);
    let marks = |core: &DecisionsCore| {
        let shown = core.show("p1", "DEC-000012").unwrap();
        [0, 1].map(|i| shown.provenance[i].provenance)
    };
    f.core.refresh_now("p1").unwrap();
    assert_eq!(marks(&f.core), [Provenance::External, Provenance::Kodare]);
    // Both recorded as given in the chat: Kodare's own record is the stronger.
    let shown = f.core.show("p1", "DEC-000012").unwrap();
    for a in &shown.state.answers {
        record_chat_answer(config.path(), a.sha256.as_deref().unwrap()).unwrap();
    }
    f.core.refresh_now("p1").unwrap();
    assert_eq!(marks(&f.core), [Provenance::Chat, Provenance::Kodare]);

    // The same files with another machine's key.
    let elsewhere = DecisionsCore::new(Activity::with_key(Key::random()), |_| {});
    let place = f.place.lock().unwrap().clone();
    let _hook = elsewhere.open("p1", Arc::new(move || place.clone()));
    assert_eq!(marks(&elsewhere), [Provenance::External; 2]);
}

#[test]
fn a_recorded_answer_that_is_gone_or_changed_is_told() {
    let f = answered(&Activity::with_key(Key::random()));
    let lost = || {
        f.core.refresh_now("p1").unwrap();
        let shown = f.core.show("p1", "DEC-000012").unwrap();
        let lost = shown.recorded_answers_lost;
        lost.iter()
            .map(|l| (l.version, l.changed))
            .collect::<Vec<_>>()
    };
    assert_eq!(lost(), []);
    let file = f.decisions().join(SECOND);
    let mut bytes = std::fs::read(&file).unwrap();
    std::fs::remove_file(&file).unwrap();
    assert_eq!(lost(), [(2, false)]);
    bytes.extend_from_slice(b"\n# edited\n");
    std::fs::write(&file, &bytes).unwrap();
    assert_eq!(lost(), [(2, true)]);
}

/// The app's own pass, after a derivation; which are due is `kodare-core`'s.
#[test]
fn a_used_decision_is_archived_in_a_trusted_folder_only() {
    let f = answered(&Activity::default());
    f.copy("valid", "DEC-000012.used.yaml");
    f.core.set_archiver("p1", f.archiver());
    held::hold(&f.root);
    let summary = f.core.refresh_now("p1").unwrap();
    assert!(has(&summary, "DEC-000012"), "moved in a folder not trusted");
    assert!(held::let_go(&f.root));
    let summary = f.core.refresh_now("p1").unwrap();
    assert!(!has(&summary, "DEC-000012"), "{summary:?}");
    assert_eq!(summary.counts.archived, 1);
    let kept = f.decisions().join("archive/2026/DEC-000012").join(SECOND);
    assert!(kept.is_file());
}
