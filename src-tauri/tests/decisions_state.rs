//! T-M6-06 — the decisions state per project (AC-M6-10, AC-M6-11 app side): derived at open and on every change the
//! permanent watch reports (real inotify), debounced, re-derived after a file being written, on a rescan and when the
//! AI workspace moves; provenance joined per answer version; `context.files` missing in the project; restart
//! equality; the unavailable states.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::activity::{Activity, AnsweredData, Key, Provenance};
use kodare_lib::decisions::{
    ArchivePass, Archiver, DecisionsCore, DecisionsSummary, DecisionsUpdate, Locator, Place,
    UnavailableReason,
};
use kodare_lib::fs::guard::RootKind;
use kodare_lib::fs::watch::{DecisionsChange, DecisionsPlace, WatchCore};

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("crates/kodare-core/tests/fixtures/decisions")
}

/// A pending decision `id` (the fixture DEC-000014 under another ID).
fn pending(id: &str) -> String {
    std::fs::read_to_string(fixtures().join("dirs/pending/DEC-000014.decision.yaml"))
        .unwrap()
        .replace("DEC-000014", id)
}

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    place: Arc<Mutex<Place>>,
    watch_place: Arc<Mutex<Option<DecisionsPlace>>>,
    updates: Arc<Mutex<Vec<DecisionsUpdate>>>,
    watch: WatchCore,
    core: DecisionsCore,
}

impl Fixture {
    fn decisions(&self) -> PathBuf {
        self.root.join("ai/decisions")
    }

    fn write(&self, name: &str, text: &str) {
        std::fs::write(self.decisions().join(name), text).unwrap();
    }

    fn copy(&self, from: &str, name: &str) {
        std::fs::copy(
            fixtures().join(from).join(name),
            self.decisions().join(name),
        )
        .unwrap();
    }

    fn latest(&self) -> Option<DecisionsSummary> {
        self.updates
            .lock()
            .unwrap()
            .last()
            .map(|u| u.summary.clone())
    }

    /// The first update (from now on) whose summary satisfies `ok`, within `limit`.
    fn wait(&self, limit: Duration, ok: impl Fn(&DecisionsSummary) -> bool) -> Option<Duration> {
        let start = Instant::now();
        while start.elapsed() < limit {
            if self.latest().is_some_and(|s| ok(&s)) {
                return Some(start.elapsed());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        None
    }

    fn settle(&self) {
        std::thread::sleep(Duration::from_millis(700));
        self.updates.lock().unwrap().clear();
    }

    fn count(&self) -> usize {
        self.updates.lock().unwrap().len()
    }
}

fn has(s: &DecisionsSummary, id: &str) -> bool {
    s.entries.iter().any(|e| e.id == id)
}

/// A project `p` with the AI workspace `ai/` (`decisions/` created when `folder`), watched and kept by the cores.
fn fixture_with(activity: Activity, folder: bool) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("p");
    std::fs::create_dir_all(root.join("ai")).unwrap();
    std::fs::create_dir(root.join(".kodare")).unwrap();
    let root = root.canonical().unwrap();
    if folder {
        std::fs::create_dir(root.join("ai/decisions")).unwrap();
    }
    let place = Arc::new(Mutex::new(Place::Ready {
        aiws: root.join("ai"),
        project_root: root.clone(),
    }));
    let watch_place = Arc::new(Mutex::new(Some(DecisionsPlace {
        kind: RootKind::Project,
        root: root.clone(),
        aiws: PathBuf::from("ai"),
    })));
    let watch = WatchCore::new(|_| {}).unwrap();
    let resolver_place = Arc::clone(&watch_place);
    watch.hold_decisions(
        "p1",
        Arc::new(move || resolver_place.lock().unwrap().clone()),
    );
    let updates = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&updates);
    let core = DecisionsCore::new(activity, move |u| sink.lock().unwrap().push(u));
    let locate_place = Arc::clone(&place);
    let locate: Locator = Arc::new(move || locate_place.lock().unwrap().clone());
    let hook = core.open("p1", locate);
    watch.on_decisions("p1", hook);
    Fixture {
        _dir: dir,
        root,
        place,
        watch_place,
        updates,
        watch,
        core,
    }
}

fn fixture() -> Fixture {
    fixture_with(Activity::default(), true)
}

#[test]
fn derived_at_open_and_within_two_seconds_of_every_change_ten_times_over() {
    let f = fixture();
    assert!(
        f.wait(Duration::from_secs(2), |s| s.unavailable.is_none()
            && s.entries.is_empty())
            .is_some(),
        "the empty folder at open"
    );
    for i in 1..=10 {
        let id = format!("DEC-0001{i:02}");
        f.write(&format!("{id}.decision.yaml"), &pending(&id));
        let took = f.wait(Duration::from_secs(2), |s| {
            has(s, &id) && s.counts.pending == 1
        });
        assert!(took.is_some(), "run {i}: created");
        // Modified: an edit changes its hash (and flags it, ADR-0009).
        f.write(
            &format!("{id}.decision.yaml"),
            &pending(&id).replace("Keep the", "Keep our"),
        );
        assert!(
            f.wait(Duration::from_secs(2), |s| s
                .entries
                .iter()
                .any(|e| e.id == id && e.edited_after_seen))
                .is_some(),
            "run {i}: modified"
        );
        std::fs::remove_file(f.decisions().join(format!("{id}.decision.yaml"))).unwrap();
        assert!(
            f.wait(Duration::from_secs(2), |s| !has(s, &id)
                && s.counts.pending == 0)
                .is_some(),
            "run {i}: deleted"
        );
    }
    // An answer: the decision becomes answered; deleting the answer makes it pending again.
    f.copy("valid", "DEC-000015.decision.yaml");
    assert!(f
        .wait(Duration::from_secs(2), |s| has(s, "DEC-000015"))
        .is_some());
    f.copy("valid", "DEC-000015.answer.yaml");
    assert!(
        f.wait(Duration::from_secs(2), |s| s.counts.answered == 1
            && s.counts.pending == 0)
            .is_some(),
        "answered"
    );
    std::fs::remove_file(f.decisions().join("DEC-000015.answer.yaml")).unwrap();
    assert!(
        f.wait(Duration::from_secs(2), |s| s.counts.pending == 1)
            .is_some(),
        "answer deleted"
    );
    // The first-seen cache was written (the app's only).
    assert!(f.root.join(".kodare/decisions-seen.json").is_file());
}

#[test]
fn a_file_being_written_is_not_invalid_and_is_checked_again_after_the_window() {
    let f = fixture();
    f.settle();
    // Half a decision, completed within a second: never reported invalid.
    let text = pending("DEC-000201");
    f.write("DEC-000201.decision.yaml", &text[..text.len() / 2]);
    assert!(
        f.wait(Duration::from_secs(2), |s| s.counts.incomplete == 1)
            .is_some(),
        "seen as being written"
    );
    f.write("DEC-000201.decision.yaml", &text);
    assert!(f
        .wait(Duration::from_secs(2), |s| has(s, "DEC-000201")
            && s.counts.pending == 1)
        .is_some());
    for u in f.updates.lock().unwrap().iter() {
        assert_eq!(u.summary.counts.invalid, 0, "{u:?}");
        assert!(
            u.summary.entries.iter().all(|e| e.reasons.is_empty()),
            "{u:?}"
        );
    }
    f.settle();
    // Half a decision left as it is: invalid once older than 2 s, without any further event.
    let other = pending("DEC-000202");
    f.write("DEC-000202.decision.yaml", &other[..other.len() / 2]);
    assert!(
        f.wait(Duration::from_secs(2), |s| s.counts.incomplete == 1)
            .is_some(),
        "{:?}",
        f.updates.lock().unwrap()
    );
    assert_eq!(f.latest().unwrap().counts.invalid, 0);
    let took = f.wait(Duration::from_secs(4), |s| {
        s.counts.invalid == 1 && s.counts.incomplete == 0
    });
    assert!(took.is_some(), "rechecked: {:?}", f.latest());
}

#[test]
fn a_burst_of_two_hundred_files_gives_one_or_two_updates() {
    let f = fixture();
    f.settle();
    for i in 0..200 {
        let id = format!("DEC-{:06}", 300 + i);
        f.write(&format!("{id}.decision.yaml"), &pending(&id));
    }
    assert!(f
        .wait(Duration::from_secs(3), |s| s.counts.pending == 200)
        .is_some());
    std::thread::sleep(Duration::from_millis(800));
    let n = f.count();
    assert!((1..=2).contains(&n), "{n} updates");
}

#[test]
fn changes_are_debounced_and_a_rescan_lists_the_folder_again() {
    // No watch here: the hook is called by hand, as the watcher would.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    std::fs::create_dir_all(root.join("ai/decisions")).unwrap();
    let updates = Arc::new(Mutex::new(Vec::<DecisionsUpdate>::new()));
    let sink = Arc::clone(&updates);
    let core = DecisionsCore::new(Activity::default(), move |u| sink.lock().unwrap().push(u));
    let place = Place::Ready {
        aiws: root.join("ai"),
        project_root: root.clone(),
    };
    let hook = core.open("p1", Arc::new(move || place.clone()));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(updates.lock().unwrap().len(), 1, "the state at open");
    updates.lock().unwrap().clear();

    // Five changes, each reported, within 100 ms: one derivation, at least the debounce after the last one.
    let mut last = Instant::now();
    for i in 0..5 {
        let id = format!("DEC-{:06}", 600 + i);
        std::fs::write(
            root.join(format!("ai/decisions/{id}.decision.yaml")),
            pending(&id),
        )
        .unwrap();
        hook(&DecisionsChange {
            names: vec![format!("{id}.decision.yaml")],
            ..DecisionsChange::default()
        });
        last = Instant::now();
        std::thread::sleep(Duration::from_millis(20));
    }
    let start = Instant::now();
    while updates.lock().unwrap().is_empty() && start.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(last.elapsed() >= Duration::from_millis(290), "debounced");
    std::thread::sleep(Duration::from_millis(600));
    {
        let updates = updates.lock().unwrap();
        assert_eq!(updates.len(), 1, "one update for the burst");
        assert_eq!(updates[0].summary.counts.pending, 5);
        assert_eq!(updates[0].id, "p1");
    }
    updates.lock().unwrap().clear();

    // A steady stream still updates within the maximum delay (1 s; the bound leaves room for a slow CI runner —
    // without the maximum delay the stream would keep the update back until the loop gives up at 3 s).
    let start = Instant::now();
    while updates.lock().unwrap().is_empty() && start.elapsed() < Duration::from_secs(3) {
        let id = format!("DEC-{:06}", 700 + start.elapsed().as_millis() / 100);
        std::fs::write(
            root.join(format!("ai/decisions/{id}.decision.yaml")),
            pending(&id),
        )
        .unwrap();
        hook(&DecisionsChange::default());
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(
        start.elapsed() < Duration::from_millis(2500),
        "{:?}",
        start.elapsed()
    );
    std::thread::sleep(Duration::from_millis(600));
    updates.lock().unwrap().clear();

    // Files written while events were lost: a rescan lists the folder again.
    std::fs::remove_file(root.join("ai/decisions/DEC-000600.decision.yaml")).unwrap();
    hook(&DecisionsChange {
        rescan: true,
        ..DecisionsChange::default()
    });
    std::thread::sleep(Duration::from_millis(600));
    let updates = updates.lock().unwrap();
    assert_eq!(updates.len(), 1);
    assert!(!has(&updates[0].summary, "DEC-000600"));
}

#[test]
fn a_restart_derives_the_same_state() {
    let f = fixture();
    for name in [
        "DEC-000012.decision.yaml",
        "DEC-000012.answer.yaml",
        "DEC-000012.answer.2.yaml",
        "DEC-000013.decision.yaml",
        "DEC-000013.proposed.yaml",
        "DEC-000013.answer.yaml",
        "DEC-000013.closed.yaml",
        "DEC-000014.decision.yaml",
        "DEC-000014.closed.yaml",
        "DEC-000015.decision.yaml",
        "DEC-000015.answer.yaml",
    ] {
        f.copy("valid", name);
    }
    f.write("DEC-000016.decision.yaml", &pending("DEC-000016"));
    std::thread::sleep(Duration::from_millis(2200));
    let before = f.core.refresh_now("p1").unwrap();
    let shown = f.core.show("p1", "DEC-000012").unwrap();
    assert_eq!(before.entries.len(), 5);
    assert!(
        before.entries.iter().all(|e| e.first_seen.is_some()),
        "{before:?}"
    );

    // Another core (Kodare started again) over the same files and cache.
    let again = DecisionsCore::new(Activity::default(), |_| {});
    let place = f.place.lock().unwrap().clone();
    let _hook = again.open("p1", Arc::new(move || place.clone()));
    let mut after = again.summary("p1").unwrap();
    after.revision = before.revision;
    assert_eq!(after, before);
    let mut shown_again = again.show("p1", "DEC-000012").unwrap();
    shown_again.revision = shown.revision;
    assert_eq!(shown_again, shown);
}

#[test]
fn provenance_is_joined_per_answer_version() {
    let activity = Activity::with_key(Key::random());
    let f = fixture_with(activity.clone(), true);
    for name in [
        "DEC-000012.decision.yaml",
        "DEC-000012.answer.yaml",
        "DEC-000012.answer.2.yaml",
    ] {
        f.copy("valid", name);
    }
    // Version 2 was answered in Kodare (on this machine); version 1 was not.
    let read = |name: &str| std::fs::read(f.decisions().join(name)).unwrap();
    activity.record_answer(
        &f.root,
        &AnsweredData::new(
            "DEC-000012",
            2,
            "DEC-000012.answer.2.yaml",
            &read("DEC-000012.answer.2.yaml"),
            &read("DEC-000012.decision.yaml"),
        ),
    );
    let summary = f.core.refresh_now("p1").unwrap();
    let entry = summary
        .entries
        .iter()
        .find(|e| e.id == "DEC-000012")
        .unwrap();
    assert_eq!(entry.active_version, Some(2));
    assert_eq!(entry.provenance, Some(Provenance::Kodare));
    let shown = f.core.show("p1", "DEC-000012").unwrap();
    let marks: Vec<_> = shown
        .provenance
        .iter()
        .map(|p| (p.version, p.provenance))
        .collect();
    assert_eq!(
        marks,
        vec![(1, Provenance::External), (2, Provenance::Kodare)]
    );
    assert!(shown.provenance[0].recorded_at.is_none());
    assert!(shown.provenance[1]
        .recorded_at
        .as_deref()
        .is_some_and(|t| t.ends_with('Z')));

    // The same bytes with another machine's key: external.
    let elsewhere = DecisionsCore::new(Activity::with_key(Key::random()), |_| {});
    let place = f.place.lock().unwrap().clone();
    let _hook = elsewhere.open("p1", Arc::new(move || place.clone()));
    let shown = elsewhere.show("p1", "DEC-000012").unwrap();
    assert!(shown
        .provenance
        .iter()
        .all(|p| p.provenance == Provenance::External));
}

#[test]
fn context_files_missing_in_the_project_are_a_warning() {
    let f = fixture();
    f.copy("dirs/pending", "DEC-000012.decision.yaml");
    std::fs::create_dir_all(f.root.join("src/report")).unwrap();
    std::fs::write(f.root.join("src/report/export.rs"), "").unwrap();
    let summary = f.core.refresh_now("p1").unwrap();
    let shown = f.core.show("p1", "DEC-000012").unwrap();
    assert_eq!(shown.missing_files, vec!["docs/reports.md".to_owned()]);
    // `related: [DEC-000009]` names an unknown decision: one warning of its own.
    let entry = summary
        .entries
        .iter()
        .find(|e| e.id == "DEC-000012")
        .unwrap();
    assert_eq!(entry.warnings, 2);
    std::fs::create_dir(f.root.join("docs")).unwrap();
    std::fs::write(f.root.join("docs/reports.md"), "").unwrap();
    f.core.refresh_now("p1").unwrap();
    assert!(f
        .core
        .show("p1", "DEC-000012")
        .unwrap()
        .missing_files
        .is_empty());
    // A link leading out of the project is not there either.
    std::fs::remove_file(f.root.join("docs/reports.md")).unwrap();
    kodare_core::platform::os::symlink("/etc/hostname", f.root.join("docs/reports.md")).unwrap();
    f.core.refresh_now("p1").unwrap();
    assert_eq!(
        f.core.show("p1", "DEC-000012").unwrap().missing_files,
        vec!["docs/reports.md".to_owned()]
    );
}

#[test]
fn unavailable_states_and_the_ai_workspace_moving() {
    let f = fixture_with(Activity::default(), false);
    assert!(
        f.wait(Duration::from_secs(2), |s| s
            .unavailable
            .as_ref()
            .is_some_and(|u| u.reason == UnavailableReason::NoFolder))
            .is_some(),
        "no decisions/ folder: Initialize structure"
    );
    assert!(f.core.show("p1", "DEC-000001").is_err());
    // Initialize structure: the folder appears and is listed.
    std::fs::create_dir(f.decisions()).unwrap();
    f.write("DEC-000001.decision.yaml", &pending("DEC-000001"));
    assert!(f
        .wait(Duration::from_secs(2), |s| s.unavailable.is_none()
            && has(s, "DEC-000001"))
        .is_some());
    assert!(matches!(
        f.core.show("p1", "DEC-000002"),
        Err(kodare_lib::error::AppError::NotFound(_))
    ));
    assert!(f.core.show("p1", "../x").is_err());

    // The AI workspace setting changes: the watch moves, and the new folder is derived.
    std::fs::create_dir_all(f.root.join("other/decisions")).unwrap();
    std::fs::write(
        f.root.join("other/decisions/DEC-000009.decision.yaml"),
        pending("DEC-000009"),
    )
    .unwrap();
    *f.place.lock().unwrap() = Place::Ready {
        aiws: f.root.join("other"),
        project_root: f.root.clone(),
    };
    *f.watch_place.lock().unwrap() = Some(DecisionsPlace {
        kind: RootKind::Project,
        root: f.root.clone(),
        aiws: PathBuf::from("other"),
    });
    f.watch.refresh_decisions("p1");
    assert!(
        f.wait(Duration::from_secs(2), |s| has(s, "DEC-000009")
            && !has(s, "DEC-000001"))
            .is_some(),
        "re-targeted: {:?}",
        f.latest()
    );
    std::fs::write(
        f.root.join("other/decisions/DEC-000010.decision.yaml"),
        pending("DEC-000010"),
    )
    .unwrap();
    assert!(f
        .wait(Duration::from_secs(2), |s| has(s, "DEC-000010"))
        .is_some());

    // The AI workspace becomes unreadable: unavailable.
    *f.place.lock().unwrap() = Place::Unavailable(kodare_lib::decisions::Unavailable {
        reason: UnavailableReason::AiWorkspace,
        detail: None,
    });
    *f.watch_place.lock().unwrap() = None;
    f.watch.refresh_decisions("p1");
    assert!(f
        .wait(Duration::from_secs(2), |s| s
            .unavailable
            .as_ref()
            .is_some_and(|u| u.reason == UnavailableReason::AiWorkspace)
            && s.entries.is_empty())
        .is_some());

    // Closed: no more updates, and the project is unknown.
    f.core.close("p1");
    assert!(f.core.summary("p1").is_err());
}

// F-M6-01 (M6 review): the time an open proposal was first derived, the backend's bound on the frontend's countdown.
#[test]
fn an_open_proposal_is_timed_from_its_first_derivation() {
    let f = fixture();
    let sha = |name: &str| {
        kodare_core::decisions::validate::sha256_hex(
            &std::fs::read(f.decisions().join(name)).unwrap(),
        )
    };
    let zero = "0".repeat(64);
    f.copy("dirs/proposal-open", "DEC-000013.decision.yaml");
    f.core.refresh_now("p1").unwrap();
    assert!(f
        .core
        .proposal_shown_for("p1", "DEC-000013", &zero)
        .is_none());
    f.copy("dirs/proposal-open", "DEC-000013.proposed.yaml");
    let proposal = sha("DEC-000013.proposed.yaml");
    f.core.refresh_now("p1").unwrap();
    let first = f
        .core
        .proposal_shown_for("p1", "DEC-000013", &proposal)
        .unwrap();
    std::thread::sleep(Duration::from_millis(50));
    // Later derivations keep the first time; another hash, decision or project is unknown.
    f.core.refresh_now("p1").unwrap();
    let later = f
        .core
        .proposal_shown_for("p1", "DEC-000013", &proposal)
        .unwrap();
    assert!(
        later >= first + Duration::from_millis(50),
        "{first:?} {later:?}"
    );
    assert!(f
        .core
        .proposal_shown_for("p1", "DEC-000013", &zero)
        .is_none());
    assert!(f
        .core
        .proposal_shown_for("p1", "DEC-000014", &proposal)
        .is_none());
    assert!(f
        .core
        .proposal_shown_for("p2", "DEC-000013", &proposal)
        .is_none());
    // Answered: the proposal is no longer open and is forgotten.
    f.copy("valid", "DEC-000013.answer.yaml");
    f.core.refresh_now("p1").unwrap();
    assert!(f
        .core
        .proposal_shown_for("p1", "DEC-000013", &proposal)
        .is_none());
}

/// T-M6-08, F-M6-04: an answer version this machine recorded for the current decision file that disappears (or is
/// rewritten) is a warning on the decision; a record for another decision hash is not; answering that version again
/// clears it.
#[test]
fn a_recorded_answer_that_is_gone_or_changed_is_a_warning() {
    let activity = Activity::with_key(Key::random());
    let f = fixture_with(activity.clone(), true);
    for name in [
        "DEC-000012.decision.yaml",
        "DEC-000012.answer.yaml",
        "DEC-000012.answer.2.yaml",
    ] {
        f.copy("valid", name);
    }
    let read = |name: &str| std::fs::read(f.decisions().join(name)).unwrap();
    let record = |version: u32, file: &str, decision: &[u8]| {
        activity.record_answer(
            &f.root,
            &AnsweredData::new("DEC-000012", version, file, &read(file), decision),
        )
    };
    let decision = read("DEC-000012.decision.yaml");
    record(2, "DEC-000012.answer.2.yaml", &decision);
    // A version 3 recorded against other decision bytes (e.g. before an AI-workspace change) and gone: no warning,
    // the record is not for this decision file.
    activity.record_answer(
        &f.root,
        &AnsweredData::new(
            "DEC-000012",
            3,
            "DEC-000012.answer.3.yaml",
            b"an answer elsewhere",
            b"other decision bytes",
        ),
    );
    let lost = |f: &Fixture| {
        let summary = f.core.refresh_now("p1").unwrap();
        let entry = summary
            .entries
            .iter()
            .find(|e| e.id == "DEC-000012")
            .unwrap()
            .clone();
        let shown = f.core.show("p1", "DEC-000012").unwrap();
        assert_eq!(
            entry.recorded_answers_lost as usize,
            shown.recorded_answers_lost.len()
        );
        (entry, shown)
    };
    let (entry, shown) = lost(&f);
    assert_eq!(entry.recorded_answers_lost, 0);
    assert!(shown.recorded_answers_lost.is_empty());

    // The correction is deleted: version 1 is active again, and the warning names version 2.
    let saved = read("DEC-000012.answer.2.yaml");
    std::fs::remove_file(f.decisions().join("DEC-000012.answer.2.yaml")).unwrap();
    let (entry, shown) = lost(&f);
    assert_eq!(entry.active_version, Some(1));
    assert_eq!(entry.recorded_answers_lost, 1);
    let gone = &shown.recorded_answers_lost[0];
    assert_eq!(gone.version, 2);
    assert_eq!(gone.file, "DEC-000012.answer.2.yaml");
    assert!(!gone.changed);
    assert!(gone.recorded_at.ends_with('Z'));

    // Put back with other bytes: changed.
    let mut other = saved.clone();
    other.extend_from_slice(b"\n# edited\n");
    std::fs::write(f.decisions().join("DEC-000012.answer.2.yaml"), &other).unwrap();
    let (_, shown) = lost(&f);
    assert_eq!(shown.recorded_answers_lost.len(), 1);
    assert!(shown.recorded_answers_lost[0].changed);

    // The same version recorded again with the bytes now there (answered again in Kodare): no warning.
    record(2, "DEC-000012.answer.2.yaml", &decision);
    let (entry, shown) = lost(&f);
    assert_eq!(entry.recorded_answers_lost, 0);
    assert!(shown.recorded_answers_lost.is_empty());

    // Another machine's key cannot see the records: no warning there.
    std::fs::remove_file(f.decisions().join("DEC-000012.answer.2.yaml")).unwrap();
    let elsewhere = DecisionsCore::new(Activity::with_key(Key::random()), |_| {});
    let place = f.place.lock().unwrap().clone();
    let _hook = elsewhere.open("p1", Arc::new(move || place.clone()));
    assert!(elsewhere
        .show("p1", "DEC-000012")
        .unwrap()
        .recorded_answers_lost
        .is_empty());
    let (_, shown) = lost(&f);
    assert_eq!(shown.recorded_answers_lost.len(), 1);
}

/// T-INV-50: the archive pass after a derivation moves a used decision out of the folder before the update is sent;
/// the summary counts it, `archived` lists it with its provenance, and `show` reads it from the archive.
#[test]
fn a_used_decision_is_archived_and_still_shown_with_its_provenance() {
    let activity = Activity::with_key(Key::random());
    let f = fixture_with(activity.clone(), true);
    for name in [
        "DEC-000012.decision.yaml",
        "DEC-000012.answer.yaml",
        "DEC-000012.answer.2.yaml",
        "DEC-000012.used.yaml",
        "DEC-000014.decision.yaml",
        "DEC-000014.closed.yaml",
    ] {
        f.copy("valid", name);
    }
    let read = |name: &str| std::fs::read(f.decisions().join(name)).unwrap();
    activity.record_answer(
        &f.root,
        &AnsweredData::new(
            "DEC-000012",
            2,
            "DEC-000012.answer.2.yaml",
            &read("DEC-000012.answer.2.yaml"),
            &read("DEC-000012.decision.yaml"),
        ),
    );
    let decisions = f.decisions();
    let passes = Arc::new(Mutex::new(0));
    let counted = Arc::clone(&passes);
    let archiver: Archiver = Arc::new(move |inbox, now| {
        *counted.lock().unwrap() += 1;
        let days = 30;
        if kodare_core::decisions::archive::candidates(inbox, now, days).is_empty() {
            return ArchivePass::default();
        }
        let w = kodare_core::decisions::gate::gate_external_folder(&decisions).unwrap();
        ArchivePass {
            report: kodare_core::decisions::archive::archive(&w, now, days).ok(),
            next_due: None,
        }
    });
    f.core.set_archiver("p1", archiver);
    let summary = f.core.refresh_now("p1").unwrap();
    assert!(*passes.lock().unwrap() >= 1);
    assert!(!has(&summary, "DEC-000012"), "{summary:?}");
    // Withdrawn on 2026-11-28, not used: archived only 30 days after that.
    assert!(has(&summary, "DEC-000014"));
    assert_eq!(summary.counts.archived, 1);
    assert!(f
        .decisions()
        .join("archive/2026/DEC-000012/DEC-000012.answer.2.yaml")
        .is_file());

    let archived = f.core.archived("p1").unwrap();
    let ids: Vec<&str> = archived.entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["DEC-000012"]);
    let e = &archived.entries[0];
    assert!(e.archived && e.used);
    assert_eq!(
        e.provenance,
        Some(Provenance::Kodare),
        "the record follows the bytes"
    );

    let shown = f.core.show("p1", "DEC-000012").unwrap();
    assert!(shown.state.archived);
    assert_eq!(shown.state.active_version, Some(2));
    assert_eq!(shown.provenance[1].provenance, Provenance::Kodare);
    assert!(shown.recorded_answers_lost.is_empty());
}
