//! T-INV-54 — the Activity's further Kodare events (DEC-000014 `activity_events`): decisions created and closed as the
//! app's derivation sees them, GitHub replies and resolves, Jira comments, Explorer renames, moves and trashes.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use kodare_core::decisions::status::{self, Inbox};
use kodare_core::platform::os::Canonical;
use kodare_lib::activity::{
    decision_events, read, record_file_action, record_github, record_jira_comment, Activity, Event,
    FileAction, GithubAction, Key,
};
use kodare_lib::decisions::{DecisionsCore, Locator, Place};
use kodare_lib::fs::guard::RootKind;

fn k() -> &'static Key {
    static KEY: std::sync::OnceLock<Key> = std::sync::OnceLock::new();
    KEY.get_or_init(Key::random)
}

/// A project with `.kodare/` and an AI workspace `ai/` with `decisions/`.
fn project() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    std::fs::create_dir(root.join(".kodare")).unwrap();
    std::fs::create_dir_all(root.join("ai/decisions")).unwrap();
    (dir, root)
}

fn fixture(dir: &str, name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("crates/kodare-core/tests/fixtures/decisions/dirs")
        .join(dir)
        .join(name)
}

/// Copies fixture `dir/name` into the project's `decisions/`.
fn put(root: &Path, dir: &str, name: &str) {
    std::fs::copy(fixture(dir, name), root.join("ai/decisions").join(name)).unwrap();
}

fn derive(root: &Path) -> Inbox {
    status::derive(
        &root.join("ai"),
        Path::new("decisions"),
        SystemTime::now(),
        None,
    )
    .unwrap()
}

fn kinds(events: &[Event]) -> Vec<(String, serde_json::Value)> {
    events
        .iter()
        .map(|e| (e.kind.clone(), e.data.clone()))
        .collect()
}

#[test]
fn a_new_pending_decision_is_created_and_nothing_else_is_an_event() {
    let (_d, root) = project();
    let empty = derive(&root);
    put(&root, "pending", "DEC-000014.decision.yaml");
    let one = derive(&root);
    assert_eq!(
        kinds(&decision_events(&empty, &one)),
        vec![(
            "decision.created".into(),
            serde_json::json!({ "decisionId": "DEC-000014" })
        )]
    );
    // The same state again, and a decision that leaves the folder, are no events.
    assert!(decision_events(&one, &one).is_empty());
    assert!(decision_events(&one, &empty).is_empty());
}

#[test]
fn a_withdrawn_decision_is_closed_once() {
    let (_d, root) = project();
    put(&root, "withdrawn-answered", "DEC-000013.decision.yaml");
    put(&root, "withdrawn-answered", "DEC-000013.answer.yaml");
    let answered = derive(&root);
    put(&root, "withdrawn-answered", "DEC-000013.closed.yaml");
    let withdrawn = derive(&root);
    assert_eq!(
        kinds(&decision_events(&answered, &withdrawn)),
        vec![(
            "decision.closed".into(),
            serde_json::json!({ "decisionId": "DEC-000013", "status": "withdrawn" })
        )]
    );
    // Answered is not created (it is not pending), and an already closed decision is not closed again.
    assert!(decision_events(&withdrawn, &withdrawn).is_empty());
}

#[test]
fn a_superseding_decision_is_created_and_the_superseded_one_closed() {
    let (_d, root) = project();
    put(&root, "superseded-pending", "DEC-000013.decision.yaml");
    let before = derive(&root);
    put(&root, "superseded-pending", "DEC-000015.decision.yaml");
    let after = derive(&root);
    assert_eq!(
        kinds(&decision_events(&before, &after)),
        vec![
            (
                "decision.closed".into(),
                serde_json::json!({
                    "decisionId": "DEC-000013",
                    "status": "superseded",
                    "supersededBy": "DEC-000015"
                })
            ),
            (
                "decision.created".into(),
                serde_json::json!({ "decisionId": "DEC-000015" })
            ),
        ]
    );
}

/// The decisions core of one project `p1`, its AI workspace at `aiws` (shared, so a test can move it).
fn core(root: &Path, aiws: Arc<Mutex<PathBuf>>, activity: Activity) -> DecisionsCore {
    let core = DecisionsCore::new(activity, |_| {});
    let project_root = root.to_path_buf();
    let locate: Locator = Arc::new(move || Place::Ready {
        aiws: aiws.lock().unwrap().clone(),
        project_root: project_root.clone(),
    });
    let _hook = core.open("p1", locate);
    core
}

fn stored(root: &Path) -> Vec<(String, serde_json::Value)> {
    kinds(&read(root, k()).events)
}

#[test]
fn the_app_records_decisions_created_after_its_first_derivation_only() {
    let (_d, root) = project();
    put(&root, "pending", "DEC-000012.decision.yaml");
    let aiws = Arc::new(Mutex::new(root.join("ai")));
    let core = core(&root, Arc::clone(&aiws), Activity::with_key(k().clone()));
    // The first derivation is the baseline: the decision already there is not "created".
    core.refresh_now("p1").unwrap();
    assert!(stored(&root).is_empty());
    put(&root, "pending", "DEC-000014.decision.yaml");
    core.refresh_now("p1").unwrap();
    assert_eq!(
        stored(&root),
        vec![(
            "decision.created".into(),
            serde_json::json!({ "decisionId": "DEC-000014" })
        )]
    );
    // A moved AI workspace is a new baseline: its decisions are not "created".
    let other = root.join("other");
    std::fs::create_dir_all(other.join("decisions")).unwrap();
    std::fs::copy(
        fixture("pending", "DEC-000013.decision.yaml"),
        other.join("decisions/DEC-000013.decision.yaml"),
    )
    .unwrap();
    *aiws.lock().unwrap() = other;
    core.refresh_now("p1").unwrap();
    assert_eq!(stored(&root).len(), 1);
    core.close("p1");
}

#[test]
fn file_actions_name_paths_folders_and_the_ai_workspace() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    record_file_action(
        &activity,
        &root,
        RootKind::Project,
        FileAction::Renamed,
        "a.md",
        Some("b.md"),
        false,
    );
    record_file_action(
        &activity,
        &root,
        RootKind::Project,
        FileAction::Moved,
        "src",
        Some("lib/src"),
        true,
    );
    record_file_action(
        &activity,
        &root,
        RootKind::AiWorkspace,
        FileAction::Trashed,
        "n.md",
        None,
        false,
    );
    assert_eq!(
        stored(&root),
        vec![
            (
                "file.renamed".into(),
                serde_json::json!({ "path": "a.md", "to": "b.md" })
            ),
            (
                "file.moved".into(),
                serde_json::json!({ "path": "src", "to": "lib/src", "folder": true })
            ),
            (
                "file.trashed".into(),
                serde_json::json!({ "path": "n.md", "root": "aiWorkspace" })
            ),
        ]
    );
}

#[test]
fn github_writes_are_recorded_in_the_named_open_project_with_their_pull_request() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let root_of = |p: &str| (p == "open").then(|| root.clone());
    // No project, a project that is not open, or no pull request: nothing.
    record_github(
        &activity,
        root_of,
        None,
        Some("o/r"),
        Some(1),
        GithubAction::Replied,
    );
    record_github(
        &activity,
        root_of,
        Some("closed"),
        Some("o/r"),
        Some(1),
        GithubAction::Replied,
    );
    record_github(
        &activity,
        root_of,
        Some("open"),
        None,
        Some(1),
        GithubAction::Replied,
    );
    assert!(stored(&root).is_empty());
    record_github(
        &activity,
        root_of,
        Some("open"),
        Some("o/r"),
        Some(7),
        GithubAction::Replied,
    );
    record_github(
        &activity,
        root_of,
        Some("open"),
        Some("o/r"),
        Some(7),
        GithubAction::Resolved(false),
    );
    record_github(
        &activity,
        root_of,
        Some("open"),
        Some("o/r"),
        Some(7),
        GithubAction::Commented,
    );
    assert_eq!(
        stored(&root),
        vec![
            (
                "github.replied".into(),
                serde_json::json!({ "repo": "o/r", "number": 7 })
            ),
            (
                "github.resolved".into(),
                serde_json::json!({ "repo": "o/r", "number": 7, "resolved": false })
            ),
            (
                "github.commented".into(),
                serde_json::json!({ "repo": "o/r", "number": 7 })
            ),
        ]
    );
}

#[test]
fn a_jira_comment_is_recorded_only_in_the_named_open_project() {
    let (_d, root) = project();
    let activity = Activity::with_key(k().clone());
    let root_of = |p: &str| (p == "open").then(|| root.clone());
    record_jira_comment(&activity, root_of, None, "A-1");
    record_jira_comment(&activity, root_of, Some("closed"), "A-1");
    assert!(stored(&root).is_empty());
    record_jira_comment(&activity, root_of, Some("open"), "A-1");
    assert_eq!(
        stored(&root),
        vec![("jira.commented".into(), serde_json::json!({ "key": "A-1" }))]
    );
}
