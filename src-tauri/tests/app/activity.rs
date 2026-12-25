//! The signed `decision.answered` records and their key: they tell an answer given in Kodare from
//! an answer file that came with a repository.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::activity::{append, FILE};
use kodare_core::platform::os::Canonical;
use kodare_lib::activity::{
    answer_records, provenance, sha256_hex, Activity, AnsweredData, Event, EventSource, Key,
    Provenance,
};

fn k() -> &'static Key {
    static KEY: std::sync::OnceLock<Key> = std::sync::OnceLock::new();
    KEY.get_or_init(Key::random)
}

fn file_of(root: &Path) -> PathBuf {
    root.join(".kodare").join(FILE)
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
fn a_fifo_or_a_hard_link_is_refused_without_blocking() {
    // Windows has none in the file system.
    #[cfg(unix)]
    {
        let (_d, root) = project();
        kodare_testkit::fifo(&file_of(&root));
        // Neither call may block on the FIFO.
        assert!(append(&root, k(), &event(1)).is_err());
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
    fs::write(dir.path().join("activity.key"), [7u8; 33]).unwrap();
    assert!(Key::load_or_create(dir.path()).is_err());
}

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
fn a_record_of_another_key_is_external() {
    let (_d, root) = project();
    // Recorded by Kodare on another machine, or copied from another repository: another install's
    // key.
    let elsewhere = Activity::with_key(Key::random());
    let bytes = b"answer";
    elsewhere.record_answer(&root, &answer(1, bytes));
    assert_eq!(elsewhere.answer_records(&root).len(), 1);
    assert_eq!(
        provenance(&answer_records(&root, k()), &sha256_hex(bytes)),
        Provenance::External
    );
}
