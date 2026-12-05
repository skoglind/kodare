//! Status derivation over fixture folders (T-M6-02, AC-M6-05, AC-M6-06, AC-M6-10, AC-M6-11, AC-M6-13):
//! `fixtures/decisions/valid/` (the spec's worked example: corrected, superseded, withdrawn, answered) and one folder
//! per state in `fixtures/decisions/dirs/`; the answer chains of `fixtures/decisions/chains/` with their decision;
//! incomplete, non-regular, escaping and too large files in temporary folders; the first-seen cache.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

use kodare_core::decisions::model::AnsweredBy;
use kodare_core::decisions::seen::{self, SeenCache};
use kodare_core::decisions::status::{
    derive, derive_entries, read_folder, read_folder_within, DecisionState, FileReason, FileStatus,
    Inbox, ProposalStatus, ReadError, ReasonCode, Status, VersionStatus, WarningCode, Was,
};
use kodare_core::decisions::validate::sha256_hex;

use common::root;

/// Long after every fixture file was written: nothing is young.
fn later() -> SystemTime {
    SystemTime::now() + Duration::from_secs(60)
}

fn fixture(dir: &str) -> Inbox {
    derive(&root(), Path::new(dir), later(), None).unwrap()
}

fn dirs(name: &str) -> Inbox {
    fixture(&format!("dirs/{name}"))
}

fn ids(list: &[DecisionState]) -> Vec<&str> {
    list.iter().map(|d| d.id.as_str()).collect()
}

fn get<'a>(inbox: &'a Inbox, id: &str) -> &'a DecisionState {
    inbox
        .decision(id)
        .unwrap_or_else(|| panic!("{id} in {inbox:#?}"))
}

fn reasons(d: &DecisionState) -> Vec<ReasonCode> {
    d.reasons.iter().map(|r| r.code).collect()
}

fn file_codes(inbox: &Inbox, name: &str) -> Vec<&'static str> {
    inbox
        .file(name)
        .unwrap_or_else(|| panic!("{name}"))
        .problems
        .iter()
        .map(|p| p.code.as_str())
        .collect()
}

fn status_of(inbox: &Inbox, name: &str) -> FileStatus {
    inbox.file(name).unwrap_or_else(|| panic!("{name}")).status
}

/// The names in `dir` (a fixture folder), without README.md and schema/.
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n != "README.md" && n != "schema")
        .collect();
    v.sort();
    v
}

fn hashes(dir: &Path) -> BTreeMap<String, String> {
    names(dir)
        .into_iter()
        .filter(|n| dir.join(n).is_file())
        .map(|n| {
            let h = sha256_hex(&fs::read(dir.join(&n)).unwrap());
            (n, h)
        })
        .collect()
}

/// Every fixture folder: no file omitted, nothing written, the same result twice.
#[test]
fn every_folder_lists_every_file_and_reads_only() {
    let mut folders = vec!["valid".to_owned()];
    folders.extend(
        common::dirs(&root().join("dirs"))
            .into_iter()
            .map(|d| format!("dirs/{d}")),
    );
    assert!(folders.len() >= 14, "{folders:?}");
    for folder in folders {
        let path = root().join(&folder);
        let before = hashes(&path);
        let now = later();
        let a = derive(&root(), Path::new(&folder), now, None).unwrap();
        let b = derive(&root(), Path::new(&folder), now, None).unwrap();
        assert_eq!(a, b, "{folder}: deterministic");
        let listed: Vec<&str> = a.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(listed, names(&path), "{folder}: every file, by name");
        assert_eq!(hashes(&path), before, "{folder}: read only");
        assert_eq!(a.recheck_after_ms, None, "{folder}");
        for f in &a.files {
            assert_ne!(f.status, FileStatus::Incomplete, "{folder}/{}", f.name);
        }
    }
}

#[test]
fn the_worked_example_corrected_superseded_withdrawn_answered() {
    let inbox = fixture("valid");
    assert!(inbox.pending.is_empty());
    // Newest event first: 12's correction (11-29), 14's closure and 15's answer (both 18:00Z, by ID), 13's closure.
    assert_eq!(
        ids(&inbox.history),
        ["DEC-000012", "DEC-000014", "DEC-000015", "DEC-000013"]
    );

    // H9 (AC-M6-13): the newer version is active, the older replaced, not invalid.
    let d12 = get(&inbox, "DEC-000012");
    assert_eq!(d12.status, Status::Answered);
    assert_eq!(d12.active_version, Some(2));
    let states: Vec<(u32, VersionStatus)> =
        d12.answers.iter().map(|a| (a.version, a.state)).collect();
    assert_eq!(
        states,
        [(1, VersionStatus::Replaced), (2, VersionStatus::Active)]
    );
    assert_eq!(
        status_of(&inbox, "DEC-000012.answer.yaml"),
        FileStatus::Replaced
    );
    assert_eq!(
        status_of(&inbox, "DEC-000012.answer.2.yaml"),
        FileStatus::Active
    );
    assert_eq!(d12.unanswered_required, Some(0));
    assert!(d12.blocked_tasks.is_empty(), "answered blocks nothing");
    assert_eq!(d12.referenced_by, ["DEC-000015"]);
    assert_eq!(d12.warnings.len(), 1);
    assert_eq!(d12.warnings[0].code, WarningCode::UnknownRelated);
    assert_eq!(d12.warnings[0].id, "DEC-000009");
    assert_eq!(
        d12.last_event_at.as_deref(),
        Some("2026-11-29T09:02:10+01:00")
    );
    assert_eq!(
        d12.sha256.as_deref(),
        Some("d3dee04cb91c89907505423185d21efc37ebab782aa6c76b82e6b98adb1ca8a1")
    );

    // Superseded by a newer decision and by its closure; it had been answered automatically.
    let d13 = get(&inbox, "DEC-000013");
    assert_eq!(d13.status, Status::Superseded);
    assert_eq!(d13.was, Some(Was::Answered));
    assert_eq!(d13.active_version, Some(1));
    assert_eq!(d13.superseded_by, ["DEC-000015"]);
    assert_eq!(d13.answers[0].answered_by, Some(AnsweredBy::ClaudeAuto));
    assert_eq!(
        d13.proposal.as_ref().unwrap().state,
        ProposalStatus::Accepted
    );
    assert_eq!(
        status_of(&inbox, "DEC-000013.proposed.yaml"),
        FileStatus::Accepted
    );
    assert!(d13.closure.as_ref().unwrap().applied);
    assert_eq!(
        status_of(&inbox, "DEC-000013.closed.yaml"),
        FileStatus::Applied
    );
    assert_eq!(d13.last_event_at.as_deref(), Some("2026-11-28T17:00:00Z"));

    // Withdrawn while pending: closed, blocks nothing.
    let d14 = get(&inbox, "DEC-000014");
    assert_eq!(d14.status, Status::Withdrawn);
    assert_eq!(d14.was, Some(Was::Pending));
    assert!(d14.superseded_by.is_empty());
    assert_eq!(d14.referenced_by, ["DEC-000015"]);

    let d15 = get(&inbox, "DEC-000015");
    assert_eq!(d15.status, Status::Answered);
    assert_eq!(d15.supersedes, ["DEC-000013"]);
    assert!(d15.requires_human);
    assert!(d15.warnings.is_empty());
    assert_eq!(
        status_of(&inbox, "DEC-000015.decision.yaml"),
        FileStatus::Valid
    );
}

#[test]
fn pending_sorted_blocking_first_then_oldest_and_other_files_listed() {
    let inbox = dirs("pending");
    // 12 is blocking; 13 (16:00Z) before 14 (16:10-05:30 = 21:40Z).
    assert_eq!(
        ids(&inbox.pending),
        ["DEC-000012", "DEC-000013", "DEC-000014"]
    );
    assert!(inbox.history.is_empty());
    // A recommendation is not an answer (AC-M6-05).
    let d12 = get(&inbox, "DEC-000012");
    assert_eq!(d12.status, Status::Pending);
    assert!(!d12.decision.as_ref().unwrap().recommendation.is_empty());
    assert_eq!(d12.unanswered_required, Some(3));
    assert_eq!(d12.blocked_tasks, ["T-42", "T-43"]);
    assert_eq!(d12.was, None);
    assert_eq!(status_of(&inbox, "notes.txt"), FileStatus::Ignored);
    assert_eq!(
        status_of(&inbox, "DEC-14.decision.yaml"),
        FileStatus::Invalid
    );
    assert_eq!(
        file_codes(&inbox, "DEC-14.decision.yaml"),
        ["bad_file_name"]
    );
    assert!(inbox.file("README.md").is_none() && inbox.file("schema").is_none());
}

#[test]
fn proposals_open_and_not_used() {
    let inbox = dirs("proposal-open");
    let d = get(&inbox, "DEC-000013");
    assert_eq!(d.status, Status::Pending, "a proposal is not an answer");
    assert_eq!(d.proposal.as_ref().unwrap().state, ProposalStatus::Open);
    assert_eq!(
        status_of(&inbox, "DEC-000013.proposed.yaml"),
        FileStatus::Open
    );

    let inbox = dirs("proposal-not-used");
    let d = get(&inbox, "DEC-000013");
    assert_eq!(d.status, Status::Answered);
    assert_eq!(d.answers[0].answered_by, Some(AnsweredBy::User));
    assert_eq!(d.proposal.as_ref().unwrap().state, ProposalStatus::NotUsed);
    assert_eq!(
        status_of(&inbox, "DEC-000013.proposed.yaml"),
        FileStatus::NotUsed
    );
}

#[test]
fn orphans_and_orphaned_versions_are_invalid() {
    let inbox = dirs("orphans");
    for (id, name) in [
        ("DEC-000020", "DEC-000020.answer.yaml"),
        ("DEC-000021", "DEC-000021.closed.yaml"),
        ("DEC-000022", "DEC-000022.proposed.yaml"),
    ] {
        let d = get(&inbox, id);
        assert_eq!(d.status, Status::Invalid, "{id}");
        assert_eq!(reasons(d), [ReasonCode::NoDecision], "{id}");
        assert_eq!(d.reasons[0].files, [name]);
        assert_eq!(d.file, None);
        let f = inbox.file(name).unwrap();
        assert_eq!(f.status, FileStatus::Orphan);
        assert_eq!(f.reasons, [FileReason::NoDecision]);
    }
    // Only version 2 of 12: no active version, the decision is invalid, the version shows the gap.
    let d12 = get(&inbox, "DEC-000012");
    assert_eq!(d12.status, Status::Invalid);
    assert_eq!(reasons(d12), [ReasonCode::OrphanVersions]);
    assert_eq!(
        d12.blocked_tasks,
        ["T-42", "T-43"],
        "an invalid decision still blocks"
    );
    assert_eq!(file_codes(&inbox, "DEC-000012.answer.2.yaml"), ["gap"]);
}

#[test]
fn invalid_decision_file_and_its_answer() {
    let inbox = dirs("invalid-decision");
    let d = get(&inbox, "DEC-000020");
    assert_eq!(d.status, Status::Invalid);
    assert_eq!(reasons(d), [ReasonCode::DecisionFile]);
    assert!(d.decision.is_none() && d.title.is_none());
    assert_eq!(file_codes(&inbox, "DEC-000020.decision.yaml"), ["bad_enum"]);
    let a = inbox.file("DEC-000020.answer.yaml").unwrap();
    assert_eq!(a.status, FileStatus::Invalid);
    assert_eq!(a.reasons, [FileReason::DecisionInvalid]);
    assert_eq!(d.answers.len(), 1);
    assert_eq!(d.answers[0].state, VersionStatus::Invalid);
}

#[test]
fn a_decision_edited_after_answering_is_invalid() {
    let inbox = dirs("decision-edited");
    let d = get(&inbox, "DEC-000012");
    assert_eq!(d.status, Status::Invalid);
    assert!(
        reasons(d).contains(&ReasonCode::DecisionEdited),
        "{:?}",
        d.reasons
    );
    assert_eq!(
        file_codes(&inbox, "DEC-000012.answer.yaml"),
        ["decision_mismatch"]
    );
    assert_eq!(d.active_version, None);
}

#[test]
fn an_invalid_answer_makes_the_decision_invalid() {
    let inbox = dirs("invalid-answer");
    let d = get(&inbox, "DEC-000012");
    assert_eq!(d.status, Status::Invalid);
    assert_eq!(reasons(d), [ReasonCode::InvalidAnswer]);
    assert_eq!(d.reasons[0].files, ["DEC-000012.answer.yaml"]);
    assert!(file_codes(&inbox, "DEC-000012.answer.yaml").contains(&"not_answered"));

    // An automatic answer without its proposal.
    let inbox = dirs("auto-without-proposal");
    let d = get(&inbox, "DEC-000013");
    assert_eq!(d.status, Status::Invalid);
    assert_eq!(reasons(d), [ReasonCode::InvalidAnswer]);
    assert_eq!(
        file_codes(&inbox, "DEC-000013.answer.yaml"),
        ["proposal_mismatch"]
    );
}

#[test]
fn duplicate_ids_list_every_file() {
    let inbox = dirs("duplicate-id");
    let both = ["DEC-000012.decision.yaml", "DEC-000016.decision.yaml"];
    for id in ["DEC-000012", "DEC-000016"] {
        let d = get(&inbox, id);
        assert_eq!(d.status, Status::Invalid, "{id}");
        let dup = d
            .reasons
            .iter()
            .find(|r| r.code == ReasonCode::DuplicateId)
            .unwrap();
        assert_eq!(dup.files, both, "{id}");
    }
    for name in both {
        assert!(inbox
            .file(name)
            .unwrap()
            .reasons
            .contains(&FileReason::DuplicateId));
    }
    assert_eq!(
        file_codes(&inbox, "DEC-000016.decision.yaml"),
        ["id_mismatch"]
    );
}

#[test]
fn closures_invalid_superseded_withdrawn() {
    // An invalid closure has no effect.
    let inbox = dirs("closure-invalid");
    let d = get(&inbox, "DEC-000013");
    assert_eq!(d.status, Status::Pending);
    assert!(!d.closure.as_ref().unwrap().applied);
    assert_eq!(
        status_of(&inbox, "DEC-000013.closed.yaml"),
        FileStatus::Invalid
    );
    assert_eq!(
        file_codes(&inbox, "DEC-000013.closed.yaml"),
        ["decision_mismatch"]
    );

    // Superseded through a newer decision only, while pending: in History, never pending (D-174).
    let inbox = dirs("superseded-pending");
    let d13 = get(&inbox, "DEC-000013");
    assert_eq!(d13.status, Status::Superseded);
    assert_eq!(d13.was, Some(Was::Pending));
    assert_eq!(d13.superseded_by, ["DEC-000015"]);
    assert!(d13.blocked_tasks.is_empty());
    assert_eq!(
        d13.proposal.as_ref().unwrap().state,
        ProposalStatus::NotUsed
    );
    assert_eq!(ids(&inbox.pending), ["DEC-000015"]);
    assert_eq!(ids(&inbox.history), ["DEC-000013"]);

    // A closure superseding by a decision that does not exist: closed, with a warning.
    let inbox = dirs("superseded-unknown");
    let d14 = get(&inbox, "DEC-000014");
    assert_eq!(d14.status, Status::Superseded);
    assert_eq!(d14.superseded_by, ["DEC-000099"]);
    assert_eq!(d14.warnings[0].code, WarningCode::UnknownSupersededBy);

    // A closure racing an answer: still applied, the answered sub-state kept.
    let inbox = dirs("withdrawn-answered");
    let d13 = get(&inbox, "DEC-000013");
    assert_eq!(d13.status, Status::Withdrawn);
    assert_eq!(d13.was, Some(Was::Answered));
    assert_eq!(d13.active_version, Some(1));
}

/// A temporary AI workspace with `decisions/` holding `files` (name, bytes).
fn workspace(files: &[(&str, Vec<u8>)]) -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    fs::create_dir(tmp.path().join("decisions")).unwrap();
    for (name, bytes) in files {
        fs::write(tmp.path().join("decisions").join(name), bytes).unwrap();
    }
    tmp
}

fn valid(name: &str) -> Vec<u8> {
    common::read(&root().join("valid").join(name))
}

fn derive_ws(tmp: &tempfile::TempDir, now: SystemTime) -> Inbox {
    derive(tmp.path(), Path::new("decisions"), now, None).unwrap()
}

fn set_mtime(path: &Path, t: SystemTime) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(t)
        .unwrap();
}

#[test]
fn answer_chains_with_their_decision() {
    let decision = (
        "DEC-000012.decision.yaml",
        valid("DEC-000012.decision.yaml"),
    );
    let case = |name: &str| {
        let dir = root().join("chains").join(name);
        let mut files = vec![decision.clone()];
        for n in names(&dir) {
            let bytes = common::read(&dir.join(&n));
            files.push((Box::leak(n.into_boxed_str()) as &str, bytes));
        }
        let tmp = workspace(&files);
        let inbox = derive_ws(&tmp, later());
        let d = get(&inbox, "DEC-000012").clone();
        let states: Vec<(u32, VersionStatus, Vec<&'static str>)> = d
            .answers
            .iter()
            .map(|a| {
                (
                    a.version,
                    a.state,
                    a.problems.iter().map(|p| p.code.as_str()).collect(),
                )
            })
            .collect();
        (d, states)
    };
    use VersionStatus::{Active, Invalid, Replaced};

    let (d, s) = case("two-versions");
    assert_eq!((d.status, d.active_version), (Status::Answered, Some(2)));
    assert_eq!(s, [(1, Replaced, vec![]), (2, Active, vec![])]);

    let (d, s) = case("gap");
    assert_eq!((d.status, d.active_version), (Status::Answered, Some(2)));
    assert_eq!(
        s,
        [
            (1, Replaced, vec![]),
            (2, Active, vec![]),
            (4, Invalid, vec!["gap"])
        ]
    );

    let (d, s) = case("broken-chain");
    assert_eq!(d.active_version, Some(1));
    assert_eq!(s[2], (3, Invalid, vec!["chain_broken"]));

    let (d, s) = case("replaces-mismatch");
    assert_eq!(d.status, Status::Answered);
    assert!(
        s.iter()
            .any(|(_, st, p)| *st == Invalid && p.contains(&"replaces_mismatch")),
        "{s:?}"
    );

    let (d, _) = case("invalid-version-1");
    assert_eq!((d.status, d.active_version), (Status::Invalid, None));
    assert_eq!(reasons(&d), [ReasonCode::InvalidAnswer]);

    let (d, s) = case("no-version-1");
    assert_eq!(reasons(&d), [ReasonCode::OrphanVersions]);
    assert_eq!(s, [(2, Invalid, vec!["gap"])]);
}

#[test]
fn half_written_files_are_incomplete_for_two_seconds() {
    let answer = valid("DEC-000012.answer.yaml");
    let half = answer[..answer.len() / 2].to_vec();
    let tmp = workspace(&[
        (
            "DEC-000012.decision.yaml",
            valid("DEC-000012.decision.yaml"),
        ),
        ("DEC-000012.answer.yaml", half),
    ]);
    let dir = tmp.path().join("decisions");
    let now = SystemTime::now();
    set_mtime(
        &dir.join("DEC-000012.decision.yaml"),
        now - Duration::from_secs(3600),
    );

    // 1 s old: being written — not invalid, the decision still pending, derive again in about 1 s.
    set_mtime(
        &dir.join("DEC-000012.answer.yaml"),
        now - Duration::from_secs(1),
    );
    let inbox = derive_ws(&tmp, now);
    assert_eq!(
        status_of(&inbox, "DEC-000012.answer.yaml"),
        FileStatus::Incomplete
    );
    let d = get(&inbox, "DEC-000012");
    assert_eq!(d.status, Status::Pending);
    assert!(d.answers.is_empty());
    let ms = inbox.recheck_after_ms.unwrap();
    assert!((900..=1001).contains(&ms), "{ms}");

    // 3 s old: invalid.
    set_mtime(
        &dir.join("DEC-000012.answer.yaml"),
        now - Duration::from_secs(3),
    );
    let inbox = derive_ws(&tmp, now);
    assert_eq!(
        status_of(&inbox, "DEC-000012.answer.yaml"),
        FileStatus::Invalid
    );
    assert_eq!(get(&inbox, "DEC-000012").status, Status::Invalid);
    assert_eq!(inbox.recheck_after_ms, None);

    // A half-written decision: no decision yet, its file listed incomplete.
    let decision = valid("DEC-000013.decision.yaml");
    fs::write(
        dir.join("DEC-000013.decision.yaml"),
        &decision[..decision.len() / 3],
    )
    .unwrap();
    set_mtime(
        &dir.join("DEC-000013.decision.yaml"),
        now - Duration::from_millis(500),
    );
    let inbox = derive_ws(&tmp, now);
    assert!(inbox.decision("DEC-000013").is_none());
    assert_eq!(
        status_of(&inbox, "DEC-000013.decision.yaml"),
        FileStatus::Incomplete
    );
    assert!(inbox.recheck_after_ms.unwrap() <= 1501);
    // Later it is invalid.
    let inbox = derive_ws(&tmp, now + Duration::from_secs(2));
    assert_eq!(get(&inbox, "DEC-000013").status, Status::Invalid);
}

#[cfg(unix)]
#[test]
fn non_regular_escaping_large_and_linked_files() {
    let tmp = workspace(&[
        (
            "DEC-000012.decision.yaml",
            valid("DEC-000012.decision.yaml"),
        ),
        ("DEC-000016.decision.yaml", vec![b'#'; 256 * 1024 + 1]),
    ]);
    let dir = tmp.path().join("decisions");
    // A directory with an answer's name, a FIFO with a decision's name (never blocks), a link out of the AI
    // workspace, and a link inside it (followed).
    fs::create_dir(dir.join("DEC-000012.answer.yaml")).unwrap();
    let fifo =
        std::ffi::CString::new(dir.join("DEC-000015.decision.yaml").to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    let outside = tempfile::tempdir().unwrap();
    fs::write(
        outside.path().join("x.yaml"),
        valid("DEC-000013.decision.yaml"),
    )
    .unwrap();
    std::os::unix::fs::symlink(
        outside.path().join("x.yaml"),
        dir.join("DEC-000013.decision.yaml"),
    )
    .unwrap();
    fs::create_dir(tmp.path().join("other")).unwrap();
    fs::write(
        tmp.path().join("other/x.yaml"),
        valid("DEC-000014.decision.yaml"),
    )
    .unwrap();
    std::os::unix::fs::symlink("../other/x.yaml", dir.join("DEC-000014.decision.yaml")).unwrap();
    fs::create_dir(dir.join("drafts")).unwrap();
    // An in-flight temporary file of the exclusive create (T-M6-03) is not listed.
    fs::write(
        dir.join(".DEC-000017.answer.yaml.tmp-0123456789abcdef0123456789abcdef"),
        b"half",
    )
    .unwrap();

    let inbox = derive_ws(&tmp, later());
    let answer = inbox.file("DEC-000012.answer.yaml").unwrap();
    assert_eq!(answer.status, FileStatus::Invalid);
    assert_eq!(answer.reasons, [FileReason::NotRegular]);
    assert_eq!(get(&inbox, "DEC-000012").status, Status::Invalid);

    assert_eq!(
        inbox.file("DEC-000015.decision.yaml").unwrap().reasons,
        [FileReason::NotRegular]
    );
    let escaping = inbox.file("DEC-000013.decision.yaml").unwrap();
    assert_eq!(escaping.reasons, [FileReason::Unreadable]);
    assert!(
        escaping.detail.as_deref().unwrap().contains("not followed"),
        "{escaping:?}"
    );
    assert_eq!(get(&inbox, "DEC-000013").status, Status::Invalid);
    assert_eq!(
        get(&inbox, "DEC-000014").status,
        Status::Pending,
        "a link inside is followed"
    );

    let large = inbox.file("DEC-000016.decision.yaml").unwrap();
    assert_eq!(
        file_codes(&inbox, "DEC-000016.decision.yaml"),
        ["too_large"]
    );
    assert_eq!(large.sha256, None);
    assert_eq!(status_of(&inbox, "drafts"), FileStatus::Ignored);
    assert!(inbox.files.iter().all(|f| !f.name.contains(".tmp-")));
    assert!(inbox.decision("DEC-000017").is_none());
}

/// AC-M6-11: the same state with or without the cache (but for the first-seen time); an edited pending decision
/// flagged only with it.
#[test]
fn first_seen_cache_restart_and_edited_after_seen() {
    let tmp = workspace(&[
        (
            "DEC-000012.decision.yaml",
            valid("DEC-000012.decision.yaml"),
        ),
        (
            "DEC-000014.decision.yaml",
            valid("DEC-000014.decision.yaml"),
        ),
        ("DEC-000014.closed.yaml", valid("DEC-000014.closed.yaml")),
    ]);
    let project = tempfile::tempdir().unwrap();
    let now = later();
    let without = derive_ws(&tmp, now);

    let mut cache = seen::load(project.path());
    assert_eq!(cache, SeenCache::default());
    assert!(cache.record(&without, now));
    assert!(!cache.record(&without, now), "recorded once");
    seen::save(project.path(), &cache).unwrap();
    let loaded = seen::load(project.path());
    assert_eq!(loaded, cache);
    assert_eq!(loaded.seen.len(), 2);

    let with = derive(tmp.path(), Path::new("decisions"), now, Some(&loaded)).unwrap();
    let mut stripped = with.clone();
    for d in stripped
        .pending
        .iter_mut()
        .chain(stripped.history.iter_mut())
    {
        assert!(d.first_seen.is_some());
        d.first_seen = None;
    }
    assert_eq!(
        stripped, without,
        "restart: equal with or without the cache"
    );

    // Claude edits the pending decision after it was seen: flagged with the cache, not without it.
    let edited = String::from_utf8(valid("DEC-000012.decision.yaml"))
        .unwrap()
        .replace(
            "title: Storage format for exported reports",
            "title: Storage format (v2)",
        );
    fs::write(
        tmp.path().join("decisions/DEC-000012.decision.yaml"),
        edited,
    )
    .unwrap();
    let with = derive(tmp.path(), Path::new("decisions"), later(), Some(&loaded)).unwrap();
    assert!(get(&with, "DEC-000012").edited_after_seen);
    assert!(
        !get(&with, "DEC-000014").edited_after_seen,
        "closed decisions are never flagged"
    );
    let without = derive_ws(&tmp, later());
    assert!(!get(&without, "DEC-000012").edited_after_seen);
    // Recording again keeps the first hash.
    let mut again = loaded.clone();
    assert!(!again.record(&with, later()));
    assert_eq!(again, loaded);

    // Deleting the cache: an empty one, rebuilt.
    fs::remove_file(seen::path(project.path())).unwrap();
    assert_eq!(seen::load(project.path()), SeenCache::default());
    // A broken or foreign cache is empty; bad entries are dropped.
    fs::write(seen::path(project.path()), b"{not json").unwrap();
    assert_eq!(seen::load(project.path()), SeenCache::default());
    fs::write(
        seen::path(project.path()),
        br#"{"version":1,"seen":{"DEC-000012":{"sha256":"zz","firstSeen":"x"},"nope":{"sha256":"aa","firstSeen":"x"}}}"#,
    )
    .unwrap();
    assert!(seen::load(project.path()).seen.is_empty());
    fs::write(seen::path(project.path()), br#"{"version":2,"seen":{}}"#).unwrap();
    assert_eq!(seen::load(project.path()), SeenCache::default());
}

#[test]
fn the_cache_is_never_written_through_a_link() {
    let project = tempfile::tempdir().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    kodare_core::platform::os::symlink(elsewhere.path(), project.path().join(".kodare")).unwrap();
    assert!(seen::save(project.path(), &SeenCache::default()).is_err());
    assert!(fs::read_dir(elsewhere.path()).unwrap().next().is_none());
}

#[test]
fn serialised_camel_case() {
    let inbox = fixture("valid");
    let json = serde_json::to_value(&inbox).unwrap();
    let d = &json["history"][0];
    for key in [
        "id",
        "status",
        "activeVersion",
        "editedAfterSeen",
        "lastEventAt",
        "blockedTasks",
        "referencedBy",
    ] {
        assert!(d.get(key).is_some(), "{key} in {d}");
    }
    assert_eq!(d["answers"][1]["state"], "active");
    assert_eq!(json["history"][3]["was"], "answered");
    assert_eq!(json["history"][3]["proposal"]["state"], "accepted");
    assert!(json.get("recheckAfterMs").is_some());
    // The embedded file model keeps the file's spelling (D-172).
    assert!(d["decision"].get("created_at").is_some());
}

/// The watcher's budget: 1000 decisions (half answered) derive in < 200 ms (release); debug builds get 10×.
#[test]
fn a_thousand_decisions_derive_within_budget() {
    let decision = String::from_utf8(valid("DEC-000014.decision.yaml")).unwrap();
    let tmp = workspace(&[]);
    let dir = tmp.path().join("decisions");
    for n in 1..=1000u32 {
        let id = format!("DEC-{n:06}");
        let text = decision.replace("DEC-000014", &id);
        fs::write(dir.join(format!("{id}.decision.yaml")), &text).unwrap();
        if n % 2 == 0 {
            let answer = format!(
                "schema_version: 1\ndecision_id: {id}\ndecision_sha256: {}\nanswered_at: 2026-11-28T18:00:00Z\n\
                 answer_version: 1\nanswered_by: user\nanswers:\n  - question_id: keep\n    option_ids: [\"no\"]\n",
                sha256_hex(text.as_bytes())
            );
            fs::write(dir.join(format!("{id}.answer.yaml")), answer).unwrap();
        }
    }
    let now = later();
    derive_ws(&tmp, now);
    let start = Instant::now();
    let inbox = derive_ws(&tmp, now);
    let took = start.elapsed();
    assert_eq!(inbox.pending.len(), 500);
    assert_eq!(inbox.history.len(), 500);
    assert!(inbox.history.iter().all(|d| d.status == Status::Answered));
    let budget = if cfg!(debug_assertions) { 2000 } else { 200 };
    assert!(took < Duration::from_millis(budget), "{took:?}");
    eprintln!("1000 decisions + 500 answers derived in {took:?}");
}

// F-M6-05 (M6 review): one listing reads at most a budget of protocol-file bytes; the files past it are listed,
// unread, as unreadable with the reason — never dropped.
#[test]
fn the_bytes_read_per_listing_are_bounded_and_nothing_is_dropped() {
    let d12 = valid("DEC-000012.decision.yaml");
    let d14 = valid("DEC-000014.decision.yaml");
    let tmp = workspace(&[
        ("DEC-000012.decision.yaml", d12.clone()),
        ("DEC-000014.decision.yaml", d14.clone()),
        ("DEC-000020.decision.yaml", d14.clone()),
    ]);
    // Room for the first file (in name order) only.
    let budget = d12.len() as u64 + 10;
    let entries = read_folder_within(tmp.path(), Path::new("decisions"), budget).unwrap();
    assert_eq!(entries.len(), 3);
    let read: Vec<_> = entries
        .iter()
        .map(|e| (e.name.to_str().unwrap().to_owned(), e.read.clone().unwrap()))
        .collect();
    assert_eq!(read[0].0, "DEC-000012.decision.yaml");
    assert_eq!(read[0].1.as_ref().unwrap().bytes, d12);
    for (name, r) in &read[1..] {
        match r {
            Err(ReadError::Unreadable(why)) => {
                assert!(why.contains("more than"), "{name}: {why}")
            }
            other => panic!("{name}: {other:?}"),
        }
    }
    let inbox = derive_entries(entries, later(), None);
    assert_eq!(inbox.files.len(), 3);
    assert_eq!(
        inbox.file("DEC-000020.decision.yaml").unwrap().reasons,
        [FileReason::Unreadable]
    );
    // The default budget reads them all.
    let all = read_folder(tmp.path(), Path::new("decisions")).unwrap();
    assert!(all.iter().all(|e| e.read.as_ref().unwrap().is_ok()));
}
