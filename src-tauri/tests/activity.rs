//! T-M12-01 — the activity event store (AC-M12-01) and session observations (AC-M12-02).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::activity::Key;
use kodare_lib::activity::{
    append, file_of, observe, read, Activity, Event, EventSource, Observed, MAX_BYTES, ROTATED,
};
use kodare_lib::agents::Session;
use kodare_lib::aiws::context::Base;
use kodare_lib::fs::guard::{FileRef, RootKind};

fn k() -> &'static Key {
    static KEY: std::sync::OnceLock<Key> = std::sync::OnceLock::new();
    KEY.get_or_init(Key::random)
}

fn project() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    fs::create_dir(root.join(".kodare")).unwrap();
    (dir, root)
}

fn event(n: usize) -> Event {
    Event::new(
        EventSource::Kodare,
        "document.saved",
        serde_json::json!({ "path": format!("file-{n}.md") }),
    )
}

#[test]
fn appended_events_read_back_as_versioned_lines() {
    let (_d, root) = project();
    append(&root, k(), &event(1)).unwrap();
    append(&root, k(), &event(2)).unwrap();
    let text = fs::read_to_string(file_of(&root)).unwrap();
    let first: serde_json::Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
    assert_eq!(first["version"], 1);
    assert_eq!(first["source"], "kodare");
    assert_eq!(first["kind"], "document.saved");
    assert!(first["ts"].as_i64().unwrap() > 0);
    let r = read(&root, k());
    assert_eq!(r.skipped, 0);
    assert_eq!(
        r.events,
        vec![
            event_with_ts(1, &r.events[0]),
            event_with_ts(2, &r.events[1])
        ]
    );
}

fn event_with_ts(n: usize, like: &Event) -> Event {
    Event {
        ts: like.ts,
        ..event(n)
    }
}

#[test]
fn the_file_is_rotated_once_at_the_cap() {
    let (_d, root) = project();
    let big = "x".repeat(10_000);
    let e = Event::new(
        EventSource::Kodare,
        "document.saved",
        serde_json::json!({ "path": big }),
    );
    let line = k().line(&e).unwrap().len() as u64;
    let per_file = MAX_BYTES / line;
    // Enough for two and a half files: the oldest are gone, at most two files remain, each under the cap.
    let total = (per_file * 5 / 2) as usize;
    for _ in 0..total {
        append(&root, k(), &e).unwrap();
    }
    let current = fs::metadata(file_of(&root)).unwrap().len();
    let rotated = fs::metadata(root.join(".kodare").join(ROTATED))
        .unwrap()
        .len();
    assert!(current <= MAX_BYTES && rotated <= MAX_BYTES);
    assert_eq!(rotated / line, per_file);
    let r = read(&root, k());
    assert_eq!(r.skipped, 0);
    assert_eq!(r.events.len() as u64, (current + rotated) / line);
    assert!(r.events.len() < total);
}

#[test]
fn a_corrupt_line_is_skipped_and_counted() {
    let (_d, root) = project();
    append(&root, k(), &event(1)).unwrap();
    let mut text = fs::read_to_string(file_of(&root)).unwrap();
    text.push_str("{not json\n");
    text.push_str("{\"version\":99,\"ts\":1,\"source\":\"kodare\",\"kind\":\"x\",\"data\":{}}\n");
    text.push('\n');
    fs::write(file_of(&root), text).unwrap();
    append(&root, k(), &event(2)).unwrap();
    let r = read(&root, k());
    assert_eq!(r.events.len(), 2);
    assert_eq!(r.skipped, 1);
    assert_eq!(r.other_version, 1);
}

#[test]
fn a_missing_file_reads_empty() {
    let (_d, root) = project();
    let r = read(&root, k());
    assert!(r.events.is_empty());
    assert_eq!(r.skipped, 0);
}

#[test]
fn concurrent_appends_keep_every_line_whole() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    std::thread::scope(|s| {
        for t in 0..8 {
            let activity = activity.clone();
            let root = root.clone();
            s.spawn(move || {
                for n in 0..50 {
                    activity.record(&root, &event(t * 1000 + n));
                }
            });
        }
    });
    let r = read(&root, k());
    assert_eq!(r.skipped, 0);
    assert_eq!(r.events.len(), 400);
}

#[test]
fn a_linked_activity_file_or_kodare_folder_is_refused() {
    let (_d, root) = project();
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("victim");
    fs::write(&target, "keep\n").unwrap();
    kodare_core::platform::os::symlink(&target, file_of(&root)).unwrap();
    assert!(append(&root, k(), &event(1)).is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), "keep\n");

    let (_d2, root2) = project();
    fs::remove_dir(root2.join(".kodare")).unwrap();
    kodare_core::platform::os::symlink(outside.path(), root2.join(".kodare")).unwrap();
    assert!(append(&root2, k(), &event(1)).is_err());
    assert!(!outside.path().join("activity.jsonl").exists());
}

#[test]
fn without_a_kodare_folder_nothing_is_written() {
    let dir = tempfile::tempdir().unwrap();
    assert!(append(dir.path(), k(), &event(1)).is_err());
    assert!(!dir.path().join(".kodare").exists());
}

// --- session observations (AC-M12-02) ---

fn session(id: &str, status: &str, projects: &[&str]) -> Session {
    Session {
        session_id: Some(id.into()),
        kind: Some("interactive".into()),
        status: Some(status.into()),
        projects: projects.iter().map(|p| p.to_string()).collect(),
        ..Session::default()
    }
}

fn roots(ids: &[&str]) -> Vec<(String, PathBuf)> {
    ids.iter()
        .map(|id| (id.to_string(), Path::new("/p").join(id)))
        .collect()
}

fn kinds(changes: &[(String, Event)]) -> Vec<(String, String)> {
    changes
        .iter()
        .map(|(p, e)| (p.clone(), e.kind.clone()))
        .collect()
}

#[test]
fn observations_are_recorded_only_on_change() {
    let r = roots(&["a"]);
    let p0 = Observed::of(&[session("s1", "busy", &["a"])], &r);
    // Nothing changed: nothing observed.
    assert!(observe(&p0, &p0.clone(), 5).is_empty());
    // Status changed, another appeared.
    let p1 = Observed::of(
        &[session("s1", "idle", &["a"]), session("s2", "busy", &["a"])],
        &r,
    );
    let c = observe(&p0, &p1, 7);
    assert_eq!(
        kinds(&c),
        vec![
            ("a".into(), "session.changed".into()),
            ("a".into(), "session.appeared".into())
        ]
    );
    let changed = &c[0].1;
    assert_eq!(changed.source, EventSource::Session);
    assert_eq!(changed.ts, 7);
    assert_eq!(changed.data["observed"], true);
    assert_eq!(changed.data["status"], "idle");
    assert_eq!(changed.data["before"]["status"], "busy");
    // s1 gone.
    let p2 = Observed::of(&[session("s2", "busy", &["a"])], &r);
    assert_eq!(
        kinds(&observe(&p1, &p2, 9)),
        vec![("a".into(), "session.disappeared".into())]
    );
}

#[test]
fn a_newly_opened_or_closed_project_gets_no_observations() {
    let before = Observed::of(&[session("s1", "busy", &["a"])], &roots(&["a"]));
    let now = Observed::of(
        &[
            session("s1", "busy", &["a", "b"]),
            session("s2", "busy", &["b"]),
        ],
        &roots(&["a", "b"]),
    );
    // "b" just opened: its sessions are its baseline.
    assert!(observe(&before, &now, 1).is_empty());
    let closed = Observed::of(&[], &roots(&["b"]));
    // "a" closed: nothing recorded for it; "b" lost both.
    assert_eq!(
        kinds(&observe(&now, &closed, 2)),
        vec![
            ("b".into(), "session.disappeared".into()),
            ("b".into(), "session.disappeared".into())
        ]
    );
}

#[test]
fn the_first_poll_is_the_baseline_and_later_changes_are_written() {
    let (_d, root) = project();
    let r = vec![("a".to_string(), root.clone())];
    let activity = Activity::with_key(k().clone());
    activity.observe_sessions(&[session("s1", "busy", &["a"])], &r);
    assert!(read(&root, k()).events.is_empty());
    activity.observe_sessions(&[session("s1", "waiting", &["a"])], &r);
    activity.observe_sessions(&[session("s1", "waiting", &["a"])], &r);
    let events = read(&root, k()).events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].kind, "session.changed");
    assert_eq!(events[0].data["sessionId"], "s1");
}

#[test]
fn sessions_without_an_identity_are_not_observed() {
    let anon = Session {
        status: Some("busy".into()),
        projects: vec!["a".into()],
        ..Session::default()
    };
    let o = Observed::of(&[anon], &roots(&["a"]));
    assert_eq!(o.sessions, HashMap::new());
}

#[test]
fn jira_transition_data_carries_key_transition_and_target() {
    let d = kodare_lib::jira::transition_data("ABC-1", "31", Some("Done"));
    assert_eq!(
        d,
        serde_json::json!({ "key": "ABC-1", "transition": "31", "to": "Done" })
    );
    let d = kodare_lib::jira::transition_data("ABC-1", "31", Some(""));
    assert_eq!(d, serde_json::json!({ "key": "ABC-1", "transition": "31" }));
}

fn inside(root: &Path) -> Base {
    Base::project(root, "ai")
}

fn file(root: RootKind, path: &str) -> Option<FileRef> {
    Some(FileRef {
        root,
        path: path.into(),
    })
}

#[test]
fn the_view_has_events_commits_and_the_worklog_when_it_exists() {
    let (_d, root) = project();
    append(&root, k(), &event(1)).unwrap();
    let v = kodare_lib::activity::view(&root, Some(&inside(&root)), k());
    assert_eq!(v.events.len(), 1);
    assert_eq!(v.worklog, None);
    // The temporary folder is in no repository.
    assert_eq!(v.git, Some(kodare_lib::git::GitLog::NotRepository));
    fs::create_dir_all(root.join("ai/worklog")).unwrap();
    fs::write(root.join("ai/worklog/worklog.md"), "# Worklog\n").unwrap();
    let v = kodare_lib::activity::view(&root, Some(&inside(&root)), k());
    assert_eq!(v.worklog, file(RootKind::Project, "ai/worklog/worklog.md"));
    // Without a readable AI workspace there is no worklog link, the rest stays.
    let v = kodare_lib::activity::view(&root, None, k());
    assert_eq!((v.worklog, v.events.len()), (None, 1));
}

#[test]
fn the_changelog_view_outside_a_repository_has_no_commits_and_no_tags() {
    // WA-32: the curated changelog is no longer looked up; outside a repository the view says so (not an error).
    let (_d, root) = project();
    let v = kodare_lib::changelog::view(&root, None, None).unwrap();
    assert_eq!(v.git, kodare_lib::git::GitLog::NotRepository);
    assert!(v.tags.is_empty());
    assert_eq!((v.release, v.github), (None, None));
}

#[test]
fn a_changelog_failure_says_it_comes_from_git() {
    use kodare_lib::changelog::readable;
    assert_eq!(
        readable("git log failed: fatal: bad object"),
        "Git log failed: fatal: bad object"
    );
    assert_eq!(
        readable("git did not finish within 5 s"),
        "Git did not finish within 5 s"
    );
    assert_eq!(
        readable("Git 2.25.0 or newer is needed, found 2.20.1"),
        "Git 2.25.0 or newer is needed, found 2.20.1"
    );
    assert_eq!(
        readable("the tag v9 was not found"),
        "Git: the tag v9 was not found"
    );
    assert_eq!(readable("github"), "Git: github");
}

#[test]
fn the_links_of_an_ai_workspace_outside_the_project_name_its_root() {
    // T-M5-06: the worklog of an outside AI workspace is addressed under its own root.
    let (_d, root) = project();
    let ai = tempfile::tempdir().unwrap();
    let ai = ai.path().canonical().unwrap();
    fs::create_dir_all(ai.join("worklog")).unwrap();
    fs::write(ai.join("worklog/worklog.md"), "# Worklog\n").unwrap();
    let base = Base::outside(&ai);
    let v = kodare_lib::activity::view(&root, Some(&base), k());
    assert_eq!(v.worklog, file(RootKind::AiWorkspace, "worklog/worklog.md"));
    // A link inside it that leads out of it is not offered.
    let elsewhere = tempfile::tempdir().unwrap();
    fs::write(elsewhere.path().join("worklog.md"), "x").unwrap();
    fs::remove_dir_all(ai.join("worklog")).unwrap();
    kodare_core::platform::os::symlink(elsewhere.path(), ai.join("worklog")).unwrap();
    assert_eq!(
        kodare_lib::activity::view(&root, Some(&base), k()).worklog,
        None
    );
}

#[test]
fn observations_have_their_own_files_and_never_rotate_kodare_events_out() {
    let (_d, root) = project();
    append(&root, k(), &event(1)).unwrap();
    let big = Event::new(
        EventSource::Session,
        "session.changed",
        serde_json::json!({ "observed": true, "pad": "x".repeat(10_000) }),
    );
    for _ in 0..250 {
        append(&root, k(), &big).unwrap();
    }
    assert!(root.join(".kodare/sessions.1.jsonl").exists());
    assert!(!root.join(".kodare").join(ROTATED).exists());
    let r = read(&root, k());
    assert_eq!(
        r.events
            .iter()
            .filter(|e| e.source == EventSource::Kodare)
            .count(),
        1
    );
    // Oldest first across both sources.
    assert!(r.events.windows(2).all(|w| w[0].ts <= w[1].ts));
}

#[test]
fn unknown_kinds_and_misplaced_sources_are_not_shown() {
    let (_d, root) = project();
    let ev = |ts, source, kind: &str| Event {
        version: 1,
        ts,
        source,
        kind: kind.into(),
        data: serde_json::json!({ "key": "A-1" }),
    };
    let lines = [
        k().line(&ev(1, EventSource::Kodare, "made.up")).unwrap(),
        k().line(&ev(2, EventSource::Session, "session.changed"))
            .unwrap(),
        k().line(&ev(3, EventSource::Kodare, "jira.transition"))
            .unwrap(),
    ];
    fs::write(file_of(&root), lines.concat()).unwrap();
    let r = read(&root, k());
    assert_eq!(r.events.len(), 1);
    assert_eq!(r.events[0].kind, "jira.transition");
    assert_eq!(r.skipped, 2);
}

#[test]
fn lines_without_this_kodares_key_are_not_shown() {
    let (_d, root) = project();
    // Shipped with a repository: a well-formed event with no or a wrong MAC, and one far in the future.
    let forged =
        r#"{"version":1,"ts":5,"source":"kodare","kind":"document.saved","data":{"path":"x"}}"#;
    let other = Key::random().line(&event(1)).unwrap();
    let future = Event {
        ts: kodare_lib::activity::now_ms() + 24 * 3600 * 1000,
        ..event(2)
    };
    let text = format!("{forged}\n{other}{}", k().line(&future).unwrap());
    fs::write(file_of(&root), text).unwrap();
    append(&root, k(), &event(3)).unwrap();
    let r = read(&root, k());
    assert_eq!(r.events.len(), 1);
    assert_eq!(r.events[0].data["path"], "file-3.md");
    assert_eq!(r.skipped, 3);
    // An edited field breaks the MAC.
    let tampered = fs::read_to_string(file_of(&root))
        .unwrap()
        .replace("file-3.md", "evil.md");
    fs::write(file_of(&root), tampered).unwrap();
    assert!(read(&root, k()).events.is_empty());
}

#[test]
fn a_fifo_or_a_hard_link_is_refused_without_blocking() {
    // A FIFO (Unix; Windows has none in the file system).
    #[cfg(unix)]
    {
        let (_d, root) = project();
        let fifo = std::ffi::CString::new(file_of(&root).to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        // Neither call may block on the FIFO.
        assert!(append(&root, k(), &event(1)).is_err());
        let r = read(&root, k());
        assert!(r.events.is_empty());
        assert_eq!(r.skipped, 1);
    }

    let (_d2, root2) = project();
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("victim");
    fs::write(&target, "keep\n").unwrap();
    fs::hard_link(&target, file_of(&root2)).unwrap();
    assert!(append(&root2, k(), &event(1)).is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), "keep\n");
}

#[test]
fn the_key_file_is_created_private_and_reused() {
    let dir = tempfile::tempdir().unwrap();
    let a = Key::load_or_create(dir.path()).unwrap();
    let mode =
        kodare_core::platform::os::mode_of(&fs::metadata(dir.path().join("activity.key")).unwrap());
    assert_eq!(mode & 0o777, 0o600);
    let b = Key::load_or_create(dir.path()).unwrap();
    let fixed = Event { ts: 7, ..event(1) };
    assert_eq!(a.line(&fixed).unwrap(), b.line(&fixed).unwrap());
    fs::write(dir.path().join("activity.key"), "short").unwrap();
    assert!(Key::load_or_create(dir.path()).is_err());
}

#[test]
#[cfg(unix)] // Unix modes
fn a_key_readable_by_others_is_made_private_on_load_and_a_new_folder_is_0700() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("kodare");
    let a = Key::load_or_create(&dir).unwrap();
    let mode = |p: &Path| kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777;
    assert_eq!(mode(&dir), 0o700);
    let key = dir.join("activity.key");
    kodare_core::platform::os::set_mode(&key, 0o644).unwrap();
    let b = Key::load_or_create(&dir).unwrap();
    assert_eq!(mode(&key), 0o600, "SEC-09");
    let fixed = Event { ts: 7, ..event(1) };
    assert_eq!(a.line(&fixed).unwrap(), b.line(&fixed).unwrap());
}

#[test]
fn observations_do_not_keep_a_sessions_name() {
    let (_d, root) = project();
    let r = vec![("a".to_string(), root.clone())];
    let activity = Activity::with_key(k().clone());
    let named = |status: &str| Session {
        name: Some("an AI-written title".into()),
        ..session("s1", status, &["a"])
    };
    activity.observe_sessions(&[named("busy")], &r);
    activity.observe_sessions(&[named("idle")], &r);
    let text = fs::read_to_string(root.join(".kodare/sessions.jsonl")).unwrap();
    assert!(text.contains("session.changed"));
    assert!(!text.contains("AI-written"));
}

// --- the producers the commands call (F-M12-Q-01) ---

fn baseline() -> kodare_lib::fs::read::Baseline {
    kodare_lib::fs::read::Baseline {
        mtime_ns: "1".into(),
        size: 1,
        sha256: "00".into(),
    }
}

#[test]
fn a_saved_write_is_recorded_and_a_conflict_is_not() {
    use kodare_lib::fs::write::WriteOutcome;
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    activity_record_write(&activity, &root, &WriteOutcome::Conflict { current: None });
    assert!(read(&root, k()).events.is_empty());
    activity_record_write(
        &activity,
        &root,
        &WriteOutcome::Saved {
            baseline: baseline(),
        },
    );
    let events = read(&root, k()).events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].data["path"], "notes/a.md");
}

// T-M5-02: a save in the AI workspace outside the project is recorded in the project's Activity with its root.
#[test]
fn a_write_in_the_ai_workspace_names_its_root() {
    use kodare_lib::fs::guard::RootKind;
    use kodare_lib::fs::write::WriteOutcome;
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let saved = WriteOutcome::Saved {
        baseline: baseline(),
    };
    kodare_lib::activity::record_write_in(&activity, &root, RootKind::AiWorkspace, "n.md", &saved);
    kodare_lib::activity::record_write_in(&activity, &root, RootKind::Project, "p.md", &saved);
    let events = read(&root, k()).events;
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].data["root"], "aiWorkspace");
    assert_eq!(events[0].data["path"], "n.md");
    assert!(events[1].data.get("root").is_none());
}

fn activity_record_write(
    activity: &Activity,
    root: &Path,
    outcome: &kodare_lib::fs::write::WriteOutcome,
) {
    kodare_lib::activity::record_write(activity, root, "notes/a.md", outcome);
}

#[test]
fn a_transition_is_recorded_only_in_the_named_open_project() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let root_of = |p: &str| (p == "open").then(|| root.clone());
    kodare_lib::activity::record_transition(&activity, root_of, None, "A-1", "31", Some("Done"));
    kodare_lib::activity::record_transition(
        &activity,
        root_of,
        Some("closed"),
        "A-1",
        "31",
        Some("Done"),
    );
    assert!(read(&root, k()).events.is_empty());
    kodare_lib::activity::record_transition(
        &activity,
        root_of,
        Some("open"),
        "A-1",
        "31",
        Some("Done"),
    );
    let events = read(&root, k()).events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].kind, "jira.transition");
    assert_eq!(events[0].data["to"], "Done");
}

#[test]
fn only_the_live_list_is_observed() {
    let (_d, root) = project();
    let r = vec![("a".to_string(), root.clone())];
    let activity = Activity::with_key(k().clone());
    kodare_lib::activity::observe_answer(&activity, false, &[session("s1", "busy", &["a"])], &r);
    // The list with completed jobs neither records nor moves the baseline.
    kodare_lib::activity::observe_answer(&activity, true, &[], &r);
    kodare_lib::activity::observe_answer(&activity, true, &[session("s1", "idle", &["a"])], &r);
    assert!(read(&root, k()).events.is_empty());
    kodare_lib::activity::observe_answer(&activity, false, &[session("s1", "busy", &["a"])], &r);
    assert!(read(&root, k()).events.is_empty());
    kodare_lib::activity::observe_answer(&activity, false, &[session("s1", "idle", &["a"])], &r);
    assert_eq!(read(&root, k()).events.len(), 1);
}

// --- T-DEC-05: provenance of decision answers (D-159) ---

use kodare_lib::activity::{
    answer_records, provenance, sha256_hex, AnsweredData, Provenance, ANSWERS_FILE,
    ANSWERS_MAX_BYTES,
};

const DECISION: &[u8] = b"schema_version: 1\nid: DEC-000012\n";

fn answer(version: u32, bytes: &[u8]) -> AnsweredData {
    let file = if version == 1 {
        "DEC-000012.answer.yaml".to_owned()
    } else {
        format!("DEC-000012.answer.{version}.yaml")
    };
    AnsweredData::new("DEC-000012", version, &file, bytes, DECISION)
}

#[test]
fn an_answer_given_in_kodare_is_kodare_and_shown_in_the_stream() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let bytes = b"schema_version: 1\nanswer_version: 1\n";
    activity.record_answer(&root, &answer(1, bytes));
    let records = activity.answer_records(&root);
    assert_eq!(provenance(&records, &sha256_hex(bytes)), Provenance::Kodare);
    let r = &records[&sha256_hex(bytes)];
    assert_eq!(r.data.decision_id, "DEC-000012");
    assert_eq!(r.data.answer_file, "DEC-000012.answer.yaml");
    assert_eq!(r.data.decision_sha256, sha256_hex(DECISION));
    assert!(!r.data.corrected);
    // One Activity event with the contract's data, and one line in the never-rotated file.
    let events = read(&root, k()).events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].kind, "decision.answered");
    assert_eq!(events[0].data["decisionId"], "DEC-000012");
    assert_eq!(events[0].data["answerVersion"], 1);
    assert_eq!(events[0].data["answerSha256"], sha256_hex(bytes));
    assert_eq!(events[0].data["corrected"], false);
    let answers = fs::read_to_string(root.join(".kodare").join(ANSWERS_FILE)).unwrap();
    assert_eq!(answers.lines().count(), 1);
    // A correction is marked as one.
    let v2 = b"schema_version: 1\nanswer_version: 2\n";
    activity.record_answer(&root, &answer(2, v2));
    let records = activity.answer_records(&root);
    assert!(records[&sha256_hex(v2)].data.corrected);
    assert_eq!(records.len(), 2);
}

#[test]
fn the_same_bytes_without_a_record_are_external() {
    let (_d, root) = project();
    let (_e, other) = project();
    let activity = Activity::with_key(k().clone());
    let bytes = b"answer";
    activity.record_answer(&other, &answer(1, bytes));
    assert_eq!(
        provenance(&activity.answer_records(&root), &sha256_hex(bytes)),
        Provenance::External
    );
    // No .kodare folder at all: external, no error.
    let bare = tempfile::tempdir().unwrap();
    assert!(activity.answer_records(bare.path()).is_empty());
}

#[test]
fn a_record_of_another_key_is_external() {
    let (_d, root) = project();
    // Recorded by Kodare on another machine (or copied from another repository): another install's key.
    let elsewhere = Activity::with_key(Key::random());
    let bytes = b"answer";
    elsewhere.record_answer(&root, &answer(1, bytes));
    assert_eq!(elsewhere.answer_records(&root).len(), 1);
    assert_eq!(
        provenance(&answer_records(&root, k()), &sha256_hex(bytes)),
        Provenance::External
    );
}

#[test]
fn a_record_of_other_bytes_does_not_match() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    activity.record_answer(&root, &answer(1, b"answer as written"));
    // The file edited after the answer: other bytes, no match.
    let records = activity.answer_records(&root);
    assert_eq!(
        provenance(&records, &sha256_hex(b"answer as edited")),
        Provenance::External
    );
    // Hex digits match in either case.
    let upper = sha256_hex(b"answer as written").to_uppercase();
    assert_eq!(provenance(&records, &upper), Provenance::Kodare);
}

#[test]
fn a_rotated_activity_file_still_finds_the_record() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let bytes = b"old answer";
    activity.record_answer(&root, &answer(1, bytes));
    // Enough document events to rotate the record out of both activity files.
    let big = Event::new(
        EventSource::Kodare,
        "document.saved",
        serde_json::json!({ "path": "x".repeat(10_000) }),
    );
    let per_file = MAX_BYTES / k().line(&big).unwrap().len() as u64;
    for _ in 0..(per_file * 5 / 2) {
        append(&root, k(), &big).unwrap();
    }
    assert!(read(&root, k())
        .events
        .iter()
        .all(|e| e.kind != "decision.answered"));
    assert_eq!(
        provenance(&activity.answer_records(&root), &sha256_hex(bytes)),
        Provenance::Kodare
    );
}

#[test]
fn malformed_records_are_neither_written_nor_believed() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let mut bad = answer(1, b"a");
    bad.corrected = true;
    activity.record_answer(&root, &bad);
    let mut bad = answer(1, b"a");
    bad.answer_file = "../DEC-000012.answer.yaml".into();
    activity.record_answer(&root, &bad);
    let mut bad = answer(1, b"a");
    bad.decision_id = "DEC-12".into();
    activity.record_answer(&root, &bad);
    assert!(!root.join(".kodare").join(ANSWERS_FILE).exists());
    assert!(read(&root, k()).events.is_empty());
    // An authenticated line whose data is malformed is not believed either.
    let mut data = serde_json::to_value(answer(1, b"b")).unwrap();
    data["answerSha256"] = "not a hash".into();
    append(
        &root,
        k(),
        &Event::new(EventSource::Kodare, "decision.answered", data),
    )
    .unwrap();
    // Nor one of another kind or source carrying the same data.
    let data = serde_json::to_value(answer(1, b"c")).unwrap();
    append(
        &root,
        k(),
        &Event::new(EventSource::Kodare, "document.saved", data.clone()),
    )
    .unwrap();
    append(
        &root,
        k(),
        &Event::new(EventSource::Session, "decision.answered", data),
    )
    .unwrap();
    assert!(activity.answer_records(&root).is_empty());
}

#[test]
fn a_full_answers_file_refuses_the_append_but_the_activity_keeps_it() {
    let (_d, root) = project();
    let path = root.join(".kodare").join(ANSWERS_FILE);
    fs::write(&path, vec![b'\n'; ANSWERS_MAX_BYTES as usize]).unwrap();
    let activity = Activity::with_key(k().clone());
    let bytes = b"answer";
    activity.record_answer(&root, &answer(1, bytes));
    assert_eq!(fs::metadata(&path).unwrap().len(), ANSWERS_MAX_BYTES);
    assert_eq!(
        provenance(&activity.answer_records(&root), &sha256_hex(bytes)),
        Provenance::Kodare
    );
}

#[test]
fn a_linked_answers_file_is_neither_written_nor_read() {
    let (_d, root) = project();
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("answers.jsonl");
    let elsewhere = project();
    let activity = Activity::with_key(k().clone());
    // A valid line of this key, recorded in another project, offered through a link.
    activity.record_answer(&elsewhere.1, &answer(1, b"answer"));
    fs::copy(elsewhere.1.join(".kodare").join(ANSWERS_FILE), &target).unwrap();
    kodare_core::platform::os::symlink(&target, root.join(".kodare").join(ANSWERS_FILE)).unwrap();
    assert!(activity.answer_records(&root).is_empty());
    let before = fs::read_to_string(&target).unwrap();
    activity.record_answer(&root, &answer(1, b"other"));
    assert_eq!(fs::read_to_string(&target).unwrap(), before);
}
