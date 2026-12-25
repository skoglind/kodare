//! What the files of `decisions/` say together: the fixture folders, one per state in `dirs/`, and files no fixture can
//! hold (young, a pipe, too large).

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use kodare_core::decisions::seen::{self, SeenCache};
use kodare_core::decisions::status::{
    derive, DecisionState, FileStatus, Inbox, Status, VersionStatus,
};

use crate::common::{names, root, valid};

/// Long after every fixture file was written: nothing is young.
fn later() -> SystemTime {
    SystemTime::now() + Duration::from_secs(60)
}

fn get<'a>(inbox: &'a Inbox, id: &str) -> &'a DecisionState {
    inbox
        .decision(id)
        .unwrap_or_else(|| panic!("{id} in {inbox:#?}"))
}

fn status_of(inbox: &Inbox, name: &str) -> FileStatus {
    inbox.file(name).unwrap_or_else(|| panic!("{name}")).status
}

#[test]
fn each_folder_has_its_statuses_and_no_file_is_left_out() {
    // The number of each decision with its status, and a reason that it has.
    for (folder, want) in [
        ("valid", "12 Answered, 13 Superseded, 14 Withdrawn, 15 Answered"),
        // The recommendation is not an answer, nor is a proposal.
        ("dirs/pending", "12 Pending, 13 Pending, 14 Pending"),
        ("dirs/proposal-open", "13 Pending"),
        ("dirs/proposal-not-used", "13 Answered"),
        ("dirs/auto-without-proposal", "13 Invalid InvalidAnswer"),
        ("dirs/invalid-answer", "12 Invalid InvalidAnswer"),
        ("dirs/invalid-decision", "20 Invalid DecisionFile"),
        ("dirs/decision-edited", "12 Invalid DecisionEdited"),
        ("dirs/duplicate-id", "12 Invalid DuplicateId, 16 Invalid DuplicateId"),
        (
            "dirs/orphans",
            "12 Invalid OrphanVersions, 20 Invalid NoDecision, 21 Invalid NoDecision, 22 Invalid NoDecision",
        ),
        // A closure that is not valid closes nothing.
        ("dirs/closure-invalid", "13 Pending"),
        ("dirs/superseded-pending", "13 Superseded, 15 Pending"),
        ("dirs/withdrawn-answered", "13 Withdrawn"),
    ] {
        let inbox = derive(&root(), Path::new(folder), later(), None).unwrap();
        let mut there = names(&root().join(folder));
        there.retain(|n| n != "README.md" && n != "schema");
        let listed: Vec<&str> = inbox.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(listed, there, "{folder}");
        for want in want.split(", ") {
            let words: Vec<&str> = want.split(' ').collect();
            let d = get(&inbox, &format!("DEC-0000{}", words[0]));
            assert_eq!(format!("{:?}", d.status), words[1], "{folder} {want}");
            let why: Vec<String> = d.reasons.iter().map(|r| format!("{:?}", r.code)).collect();
            assert!(words[2..].iter().all(|w| why.iter().any(|r| r == w)), "{why:?}");
        }
    }
}

/// A temporary AI workspace; `files`: name, bytes.
fn workspace(files: &[(&str, Vec<u8>)]) -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    fs::create_dir(tmp.path().join("decisions")).unwrap();
    for (name, bytes) in files {
        fs::write(tmp.path().join("decisions").join(name), bytes).unwrap();
    }
    tmp
}

fn derive_ws(tmp: &tempfile::TempDir, now: SystemTime) -> Inbox {
    derive(tmp.path(), Path::new("decisions"), now, None).unwrap()
}

#[test]
fn the_last_answer_of_an_unbroken_chain_counts() {
    use VersionStatus::{Active, Invalid, Replaced};
    for (case, versions) in [
        ("two-versions", &[(1, Replaced), (2, Active)][..]),
        ("gap", &[(1, Replaced), (2, Active), (4, Invalid)]),
        ("broken-chain", &[(1, Active), (2, Invalid), (3, Invalid)]),
        (
            "replaces-mismatch",
            &[(1, Replaced), (2, Active), (3, Invalid)],
        ),
        ("invalid-version-1", &[(1, Invalid), (2, Invalid)]),
        ("no-version-1", &[(2, Invalid)]),
    ] {
        let name = "DEC-000012.decision.yaml";
        let tmp = workspace(&[(name, valid(name))]);
        let from = root().join("chains").join(case);
        for name in names(&from) {
            fs::copy(from.join(&name), tmp.path().join("decisions").join(name)).unwrap();
        }
        let inbox = derive_ws(&tmp, later());
        let d = get(&inbox, "DEC-000012");
        let states: Vec<_> = d.answers.iter().map(|a| (a.version, a.state)).collect();
        assert_eq!(states, versions, "{case}");
        let active = versions.iter().find(|v| v.1 == Active).map(|v| v.0);
        assert_eq!(d.active_version, active, "{case}");
        assert_eq!(d.status == Status::Answered, active.is_some(), "{case}");
    }
}

#[test]
fn a_half_written_answer_is_incomplete_for_two_seconds() {
    let (decision, answer) = ("DEC-000012.decision.yaml", "DEC-000012.answer.yaml");
    let bytes = valid(answer);
    let half = bytes[..bytes.len() / 2].to_vec();
    let tmp = workspace(&[(decision, valid(decision)), (answer, half)]);
    let written = fs::metadata(tmp.path().join("decisions").join(answer)).unwrap();
    let after = |s| derive_ws(&tmp, written.modified().unwrap() + Duration::from_secs(s));

    let inbox = after(1);
    assert_eq!(status_of(&inbox, answer), FileStatus::Incomplete);
    assert_eq!(get(&inbox, "DEC-000012").status, Status::Pending);
    let ms = inbox.recheck_after_ms.unwrap();
    assert!((900..=1001).contains(&ms), "{ms}");

    let inbox = after(3);
    assert_eq!(status_of(&inbox, answer), FileStatus::Invalid);
    assert_eq!(get(&inbox, "DEC-000012").status, Status::Invalid);
    assert_eq!(inbox.recheck_after_ms, None);
}

#[cfg(unix)]
#[test]
fn only_plain_files_inside_the_ai_workspace_are_read() {
    use kodare_core::decisions::status::FileReason;
    use std::os::unix::fs::symlink;
    let tmp = workspace(&[("DEC-000016.decision.yaml", vec![b'#'; 256 * 1024 + 1])]);
    let dir = tmp.path().join("decisions");
    let name = |n: u32| format!("DEC-0000{n}.decision.yaml");
    // A pipe, which would be waited for; links out of the AI workspace and inside it.
    kodare_testkit::fifo(&dir.join(name(15)));
    let outside = tempfile::tempdir().unwrap();
    for (folder, n) in [(outside.path(), 13), (tmp.path(), 14)] {
        fs::write(folder.join("x.yaml"), valid(&name(n))).unwrap();
    }
    symlink(outside.path().join("x.yaml"), dir.join(name(13))).unwrap();
    symlink("../x.yaml", dir.join(name(14))).unwrap();

    let inbox = derive_ws(&tmp, later());
    let reasons = |n| &inbox.file(&name(n)).unwrap().reasons;
    assert_eq!(reasons(15), &[FileReason::NotRegular]);
    assert_eq!(reasons(13), &[FileReason::Unreadable]);
    assert_eq!(status_of(&inbox, &name(16)), FileStatus::Invalid);
    assert_eq!(get(&inbox, "DEC-000014").status, Status::Pending);
}

#[test]
fn a_question_that_changed_after_the_user_saw_it_is_marked() {
    let name = "DEC-000012.decision.yaml";
    let tmp = workspace(&[(name, valid(name))]);
    let project = tempfile::tempdir().unwrap();
    let decisions = Path::new("decisions");
    let mut cache = SeenCache::default();
    assert!(cache.record(&derive_ws(&tmp, later()), later()));
    seen::save(project.path(), &cache).unwrap();
    let loaded = seen::load(project.path());
    let edited = || {
        let inbox = derive(tmp.path(), decisions, later(), Some(&loaded)).unwrap();
        get(&inbox, "DEC-000012").edited_after_seen
    };
    assert!(!edited());
    let text = String::from_utf8(valid(name)).unwrap();
    let text = text.replace("label: JSON", "label: XML");
    fs::write(tmp.path().join("decisions").join(name), text).unwrap();
    assert!(edited());
}
