//! The archive of settled decisions (T-INV-50, decision protocol §6a, DEC-000014 `archive`): used marks, which
//! decisions are due, the atomic move (hard links, the staging folder, the rename), recovery after an interrupted
//! move, History over the folder and the archive, and the IDs counted — in temporary AI workspaces built from the
//! fixture corpus.

mod common;

use kodare_core::platform::sys::AsFd;
use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kodare_core::decisions::archive::{self, candidates, derive_all, index, next_due};
use kodare_core::decisions::gate::gate_external_folder;
use kodare_core::decisions::model::{UsedMark, SCHEMA_VERSION};
use kodare_core::decisions::status::{derive, FileReason, Inbox, ReasonCode, Status};
use kodare_core::decisions::validate::sha256_hex;
use kodare_core::decisions::yaml::emit_used;

use common::root;

/// 2026-11-30T12:00:00Z: a day or two after the fixtures' events.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_796_040_000)
}

fn valid(name: &str) -> Vec<u8> {
    common::read(&root().join("valid").join(name))
}

/// A used mark for `id` naming the answer file `answer` of the fixture corpus.
fn used(id: &str, answer: &str) -> Vec<u8> {
    let mark = UsedMark {
        schema_version: SCHEMA_VERSION,
        decision_id: id.into(),
        decision_sha256: sha256_hex(&valid(&format!("{id}.decision.yaml"))),
        answer_sha256: sha256_hex(&valid(answer)),
        used_at: "2026-11-30T11:00:00Z".into(),
        note: None,
    };
    emit_used(&mark).into_bytes()
}

/// An AI workspace whose `decisions/` holds the valid fixtures (DEC-000012 marked used on its active version 2) and
/// a used mark for DEC-000015 (which supersedes DEC-000013).
fn workspace() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("decisions");
    fs::create_dir(&dir).unwrap();
    for name in common::files(&root().join("valid")) {
        fs::write(dir.join(&name), valid(&name)).unwrap();
    }
    fs::write(
        dir.join("DEC-000015.used.yaml"),
        used("DEC-000015", "DEC-000015.answer.yaml"),
    )
    .unwrap();
    tmp
}

fn derive_ws(tmp: &tempfile::TempDir) -> Inbox {
    derive(tmp.path(), Path::new("decisions"), now(), None).unwrap()
}

fn listed(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    v.sort();
    v
}

/// The file's inode (Windows: its file ID): the same file after a move.
fn file_id(p: &Path) -> u64 {
    let file = fs::File::open(p).unwrap();
    kodare_core::fs::beneath::fstat(file.as_fd())
        .unwrap()
        .st_ino
}

#[test]
fn used_marks_name_the_active_answer() {
    let tmp = workspace();
    let inbox = derive_ws(&tmp);
    let d12 = inbox.decision("DEC-000012").unwrap();
    let u = d12.used.as_ref().expect("DEC-000012 has a used mark");
    assert!(u.current, "{u:?}");
    assert_eq!(u.answer_version, Some(2));
    assert_eq!(
        inbox.file("DEC-000012.used.yaml").unwrap().status,
        kodare_core::decisions::status::FileStatus::Applied
    );
    assert_eq!(d12.status, Status::Answered);

    // A mark naming the replaced version 1 is valid but not current: the correction came after Claude acted.
    let dir = tmp.path().join("decisions");
    fs::remove_file(dir.join("DEC-000012.used.yaml")).unwrap();
    fs::write(
        dir.join("DEC-000012.used.yaml"),
        used("DEC-000012", "DEC-000012.answer.yaml"),
    )
    .unwrap();
    let inbox = derive_ws(&tmp);
    let u = inbox.decision("DEC-000012").unwrap().used.clone().unwrap();
    assert!(!u.current);
    assert_eq!(u.answer_version, Some(1));
    assert!(!candidates(&inbox, now(), 30).contains(&"DEC-000012".to_owned()));
}

#[test]
fn which_decisions_are_due_and_in_which_order() {
    let tmp = workspace();
    let inbox = derive_ws(&tmp);
    // Used: 12 and 15; 13 goes with 15, which supersedes it, and before it. 14 (withdrawn) waits for its age.
    assert_eq!(
        candidates(&inbox, now(), 30),
        ["DEC-000012", "DEC-000013", "DEC-000015"]
    );
    assert!(candidates(&inbox, now(), 0).is_empty(), "0 days: off");
    let left = next_due(&inbox, now(), 30).unwrap();
    assert!(left > Duration::from_secs(27 * 86_400) && left < Duration::from_secs(29 * 86_400));
    // Sixty days later everything settled is due by age.
    let later = now() + Duration::from_secs(60 * 86_400);
    assert_eq!(
        candidates(&inbox, later, 30),
        ["DEC-000012", "DEC-000013", "DEC-000014", "DEC-000015"]
    );
    assert_eq!(next_due(&inbox, later, 30), None);
}

#[test]
fn a_pass_moves_whole_decisions_with_their_bytes_and_history_reads_them() {
    let tmp = workspace();
    let dir = tmp.path().join("decisions");
    let before: Vec<(String, Vec<u8>, u64)> = listed(&dir)
        .into_iter()
        .map(|n| {
            let p = dir.join(&n);
            (n, fs::read(&p).unwrap(), file_id(&p))
        })
        .collect();
    let w = gate_external_folder(&dir).unwrap();
    let report = archive::archive(&w, now(), 30).unwrap();
    drop(w);
    assert_eq!(report.moved, ["DEC-000012", "DEC-000013", "DEC-000015"]);
    assert!(report.failed.is_empty(), "{report:?}");
    assert!(report.finished.is_empty());

    // The folder keeps DEC-000014 only; every file moved keeps its name, bytes and inode (a link, never a copy).
    assert_eq!(
        listed(&dir),
        [
            "DEC-000014.closed.yaml",
            "DEC-000014.decision.yaml",
            "archive"
        ]
    );
    assert_eq!(listed(&dir.join("archive")), ["2026"]);
    for (name, bytes, ino) in &before {
        let id = &name[..10];
        let at = if id == "DEC-000014" {
            dir.join(name)
        } else {
            dir.join("archive/2026").join(id).join(name)
        };
        assert_eq!(&fs::read(&at).unwrap(), bytes, "{name}");
        assert_eq!(file_id(&at), *ino, "{name}");
    }

    // The folder's derivation: archived IDs are known (no warnings), not listed, counted.
    let inbox = derive_ws(&tmp);
    let ids: Vec<&str> = inbox.decisions().map(|d| d.id.as_str()).collect();
    assert_eq!(ids, ["DEC-000014"]);
    assert_eq!(inbox.archived, ["DEC-000012", "DEC-000013", "DEC-000015"]);
    assert!(inbox.files.iter().all(|f| f.name != "archive"));
    let idx = index(tmp.path(), Path::new("decisions")).unwrap();
    assert_eq!(idx.highest(), 15);

    // History: the folder and the archive together, statuses and references intact.
    let all = derive_all(tmp.path(), Path::new("decisions"), now(), None).unwrap();
    let d12 = all.decision("DEC-000012").unwrap();
    assert!(d12.archived);
    assert_eq!(
        (d12.status, d12.active_version),
        (Status::Answered, Some(2))
    );
    let d13 = all.decision("DEC-000013").unwrap();
    assert_eq!(d13.status, Status::Superseded);
    assert_eq!(d13.superseded_by, ["DEC-000015"]);
    assert!(!all.decision("DEC-000014").unwrap().archived);
    // Only DEC-000012's `related: [DEC-000009]`, which the fixtures do not hold, is unknown.
    let warned: Vec<&str> = all
        .decisions()
        .flat_map(|d| d.warnings.iter().map(|w| w.id.as_str()))
        .collect();
    assert_eq!(warned, ["DEC-000009"]);

    // A second pass has nothing to do.
    let w = gate_external_folder(&dir).unwrap();
    let again = archive::archive(&w, now(), 30).unwrap();
    assert!(!again.changed() && again.failed.is_empty(), "{again:?}");
}

#[test]
fn an_interrupted_move_is_finished_and_nothing_else_is_removed() {
    let tmp = workspace();
    let dir = tmp.path().join("decisions");
    let w = gate_external_folder(&dir).unwrap();
    archive::archive(&w, now(), 30).unwrap();
    drop(w);
    let arch = dir.join("archive/2026/DEC-000012");
    // A crash after the rename: a second name left in the folder (the same file).
    fs::hard_link(
        arch.join("DEC-000012.answer.yaml"),
        dir.join("DEC-000012.answer.yaml"),
    )
    .unwrap();
    // A file for an archived ID that is not the archived file (another machine's correction): kept.
    fs::write(dir.join("DEC-000013.answer.2.yaml"), b"schema_version: 1\n").unwrap();
    // A crash before the rename: a staging folder holding a second name of a file still in the folder.
    let staging = dir.join(format!("archive/2026/.DEC-000014.tmp-{}", "0".repeat(32)));
    fs::create_dir(&staging).unwrap();
    fs::hard_link(
        dir.join("DEC-000014.decision.yaml"),
        staging.join("DEC-000014.decision.yaml"),
    )
    .unwrap();

    let inbox = derive_ws(&tmp);
    let left = inbox.decision("DEC-000012").unwrap();
    assert_eq!(left.status, Status::Invalid);
    assert_eq!(left.reasons[0].code, ReasonCode::Archived);
    assert!(inbox
        .file("DEC-000013.answer.2.yaml")
        .unwrap()
        .reasons
        .contains(&FileReason::Archived));
    assert_eq!(
        index(tmp.path(), Path::new("decisions")).unwrap().highest(),
        15
    );

    // Archiving off (0 days) still finishes the interrupted move.
    let w = gate_external_folder(&dir).unwrap();
    let report = archive::archive(&w, now(), 0).unwrap();
    assert_eq!(report.finished, ["DEC-000012"]);
    assert!(report.moved.is_empty());
    assert!(!dir.join("DEC-000012.answer.yaml").exists());
    assert!(arch.join("DEC-000012.answer.yaml").exists());
    assert!(
        dir.join("DEC-000013.answer.2.yaml").exists(),
        "not the archived file: kept"
    );
    assert!(!staging.exists());
    assert!(dir.join("DEC-000014.decision.yaml").exists());
}

#[test]
fn a_decision_whose_id_is_archived_already_is_not_moved() {
    let tmp = workspace();
    let dir = tmp.path().join("decisions");
    fs::create_dir_all(dir.join("archive/2025/DEC-000012")).unwrap();
    let w = gate_external_folder(&dir).unwrap();
    // DEC-000012 in the folder now counts as files of an archived decision: not a candidate, not moved.
    let report = archive::archive(&w, now(), 30).unwrap();
    assert!(
        !report.moved.contains(&"DEC-000012".to_owned()),
        "{report:?}"
    );
    assert!(dir.join("DEC-000012.decision.yaml").exists());
}
