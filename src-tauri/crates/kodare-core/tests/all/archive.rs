//! The archive of settled decisions, in temporary AI workspaces built from the fixtures.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kodare_core::decisions::archive::{self, candidates, derive_all, index};
use kodare_core::decisions::emit::emit_used;
use kodare_core::decisions::gate::gate_external_folder;
use kodare_core::decisions::model::{UsedMark, SCHEMA_VERSION};
use kodare_core::decisions::status::{derive, Inbox, Status};
use kodare_core::hex::sha256_hex;

use crate::common::{names, root, valid};

/// 2026-11-30T12:00:00Z: a day or two after the fixtures' events.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_796_040_000)
}

/// Names the fixture answer file `answer`.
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

/// The valid fixtures, with DEC-000012 marked used on its active version 2, and DEC-000015, which
/// supersedes DEC-000013.
fn workspace() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("decisions");
    fs::create_dir(&dir).unwrap();
    for name in names(&root().join("valid")) {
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

#[test]
fn which_decisions_are_due_and_in_which_order() {
    let tmp = workspace();
    let inbox = derive_ws(&tmp);
    // Used: 12 and 15; 13 goes with 15, which supersedes it, and before it. 14 (withdrawn) waits
    // for its age.
    assert_eq!(
        candidates(&inbox, now(), 30),
        ["DEC-000012", "DEC-000013", "DEC-000015"]
    );
    // Sixty days later everything settled is due by age.
    let later = now() + Duration::from_secs(60 * 86_400);
    assert_eq!(
        candidates(&inbox, later, 30),
        ["DEC-000012", "DEC-000013", "DEC-000014", "DEC-000015"]
    );

    // The user corrected the answer after the agent had acted on it: not seen yet, so it stays.
    let mark = tmp.path().join("decisions/DEC-000012.used.yaml");
    fs::write(mark, used("DEC-000012", "DEC-000012.answer.yaml")).unwrap();
    assert!(!candidates(&derive_ws(&tmp), now(), 30).contains(&"DEC-000012".to_owned()));
}

#[test]
fn a_pass_moves_whole_decisions_with_their_bytes_and_history_reads_them() {
    let tmp = workspace();
    let dir = tmp.path().join("decisions");
    let before = contents(&dir);
    let w = gate_external_folder(&dir).unwrap();
    let report = archive::archive(&w, now(), 30).unwrap();
    assert_eq!(report.moved, ["DEC-000012", "DEC-000013", "DEC-000015"]);
    assert!(report.failed.is_empty(), "{report:?}");
    for (path, bytes) in before {
        let name = path.file_name().unwrap().to_str().unwrap();
        let archived = dir.join("archive/2026").join(&name[..10]).join(name);
        let stays = name.starts_with("DEC-000014");
        assert_eq!(
            (path.exists(), archived.exists()),
            (stays, !stays),
            "{name}"
        );
        assert_eq!(
            fs::read(if stays { path } else { archived }).unwrap(),
            bytes
        );
    }

    // The IDs stay taken, and the history has the statuses it had.
    let decisions = Path::new("decisions");
    assert_eq!(index(tmp.path(), decisions).unwrap().highest(), 15);
    let all = derive_all(tmp.path(), decisions, now(), None).unwrap();
    let d12 = all.decision("DEC-000012").unwrap();
    assert_eq!(
        (d12.status, d12.active_version),
        (Status::Answered, Some(2))
    );
    let d13 = all.decision("DEC-000013").unwrap();
    assert_eq!(d13.superseded_by, ["DEC-000015"]);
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
    fs::write(dir.join("DEC-000013.answer.yaml"), b"schema_version: 1\n").unwrap();
    // A crash before the rename: a staging folder holding a second name of a file still in the
    // folder.
    let staging = dir.join(format!("archive/2026/.DEC-000014.tmp-{}", "0".repeat(32)));
    fs::create_dir(&staging).unwrap();
    fs::hard_link(
        dir.join("DEC-000014.decision.yaml"),
        staging.join("DEC-000014.decision.yaml"),
    )
    .unwrap();

    // The interrupted move is finished, whatever else is due.
    let w = gate_external_folder(&dir).unwrap();
    let report = archive::archive(&w, now(), 30).unwrap();
    assert_eq!(report.finished, ["DEC-000012"]);
    assert!(report.moved.is_empty());
    assert!(!dir.join("DEC-000012.answer.yaml").exists());
    assert!(arch.join("DEC-000012.answer.yaml").exists());
    assert!(
        dir.join("DEC-000013.answer.yaml").exists(),
        "not the archived file: kept"
    );
    assert!(!staging.exists());
    assert!(dir.join("DEC-000014.decision.yaml").exists());
}

/// What the folder and the archive hold: each file with its bytes, each folder without.
fn contents(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    for name in names(dir) {
        let path = dir.join(name);
        if path.is_dir() {
            out.push((path.clone(), Vec::new()));
            out.extend(contents(&path));
        } else {
            out.push((path.clone(), fs::read(&path).unwrap()));
        }
    }
    out
}

/// One second before `now`.
fn half_written(path: &Path, now: SystemTime) {
    fs::write(path, "schema_version: 1\n").unwrap();
    let file = fs::File::options().write(true).open(path).unwrap();
    file.set_modified(now - Duration::from_secs(1)).unwrap();
}

const DAY: Duration = Duration::from_secs(86_400);

#[test]
fn what_is_invalid_or_being_written_stays_however_old_the_decision() {
    let tmp = workspace();
    let dir = tmp.path().join("decisions");
    let later = now() + 60 * DAY;
    // DEC-000012 without a valid answer is invalid; so is DEC-000014, whose decision file is broken.
    let broken = root().join("chains/invalid-version-1");
    for name in ["used", "answer.2"] {
        fs::remove_file(dir.join(format!("DEC-000012.{name}.yaml"))).unwrap();
    }
    for name in names(&broken) {
        fs::copy(broken.join(&name), dir.join(&name)).unwrap();
    }
    fs::write(dir.join("DEC-000014.decision.yaml"), "schema_version: 1\n").unwrap();
    // A correction of DEC-000015 is being written.
    half_written(&dir.join("DEC-000015.answer.2.yaml"), later);

    let before = contents(&dir);
    let w = gate_external_folder(&dir).unwrap();
    // DEC-000013 alone is settled: it may go before the one that supersedes it.
    let report = archive::archive(&w, later, 30).unwrap();
    assert_eq!(report.moved, ["DEC-000013"]);
    for (path, bytes) in before {
        if !path.to_str().unwrap().contains("DEC-000013") {
            assert_eq!(fs::read(&path).unwrap(), bytes, "{}", path.display());
        }
    }
}

/// In a process of its own, for the umask: no file can be linked into the folder the pass makes for them.
#[cfg(unix)]
#[test]
#[ignore = "run by a_failed_move_leaves_every_file_and_no_folder_behind"]
fn a_move_that_fails() {
    let tmp = workspace();
    let dir = tmp.path().join("decisions");
    fs::create_dir_all(dir.join("archive/2026")).unwrap();
    let before = contents(&dir);
    let w = gate_external_folder(&dir).unwrap();
    // SAFETY: takes a number and cannot fail.
    unsafe { libc::umask(0o222) };
    let report = archive::archive(&w, now(), 30).unwrap();
    assert!(report.moved.is_empty(), "{report:?}");
    let failed: Vec<&str> = report.failed.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(failed, ["DEC-000012", "DEC-000013", "DEC-000015"]);
    assert_eq!(contents(&dir), before);
}

#[cfg(unix)]
#[test]
fn a_failed_move_leaves_every_file_and_no_folder_behind() {
    kodare_testkit::assert_part_passed(
        &kodare_testkit::part("archive::a_move_that_fails")
            .output()
            .unwrap(),
    );
}

/// Taken for empty, its IDs would be given again.
#[cfg(unix)]
#[test]
fn a_year_folder_that_cannot_be_opened_is_an_error() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = workspace();
    let year = tmp.path().join("decisions/archive/2026");
    fs::create_dir_all(year.join("DEC-000090")).unwrap();
    let mode = |mode| fs::set_permissions(&year, fs::Permissions::from_mode(mode)).unwrap();
    mode(0o000);
    let listed = index(tmp.path(), Path::new("decisions"));
    mode(0o755);
    assert!(listed.is_err(), "{listed:?}");
}
