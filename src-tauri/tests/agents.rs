//! T-M10-02 — `claude agents --json` parsing and project matching (AC-M10-03, AC-M10-05 cwd rule).

use std::path::PathBuf;

use kodare_lib::agents::{match_projects, parse, Session};

const FIXTURE: &[u8] = include_bytes!("fixtures/agents-2.1.332.json");
const FIXTURE_ALL: &[u8] = include_bytes!("fixtures/agents-all-2.1.332.json");

#[test]
fn real_output_parses_with_every_reported_field() {
    let s = parse(FIXTURE).unwrap();
    assert_eq!(
        s,
        vec![Session {
            pid: Some(496808),
            cwd: Some("/home/u/proj".into()),
            kind: Some("interactive".into()),
            started_at: Some(1795738935811),
            session_id: Some("61e78387-fb36-4009-abef-7afae611752f".into()),
            name: Some("proj-99".into()),
            status: Some("busy".into()),
            ..Session::default()
        }]
    );
    let all = parse(FIXTURE_ALL).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].id.as_deref(), Some("d8da2696"));
    assert_eq!(all[0].state.as_deref(), Some("done"));
    assert_eq!(all[0].pid, None);
}

#[test]
fn missing_unknown_and_odd_fields_are_tolerated_and_values_kept_verbatim() {
    let s = parse(
        br#"[{"sessionId":"a","state":"teleporting","waitingFor":"permission","future":{"x":1}},
             {"pid":"not a number","name":7},
             "not an object"]"#,
    )
    .unwrap();
    assert_eq!(s.len(), 2);
    assert_eq!(s[0].state.as_deref(), Some("teleporting"));
    assert_eq!(s[0].waiting_for.as_deref(), Some("permission"));
    assert_eq!((s[1].pid, s[1].name.as_deref()), (None, None));
}

#[test]
fn output_that_is_not_a_list_is_an_error() {
    assert!(parse(br#"{"sessions":[]}"#)
        .unwrap_err()
        .contains("not answer with a list"));
    assert!(parse(b"Error: unknown command")
        .unwrap_err()
        .contains("JSON"));
}

#[test]
fn sessions_match_projects_by_canonical_cwd_not_by_prefix() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    for d in ["proj/sub", "proj-other"] {
        std::fs::create_dir_all(base.join(d)).unwrap();
    }
    std::os::unix::fs::symlink(base.join("proj"), base.join("link")).unwrap();
    let roots = vec![("p1".to_owned(), base.join("proj"))];
    let at = |cwd: PathBuf| Session {
        cwd: Some(cwd.display().to_string()),
        ..Session::default()
    };
    let mut s = vec![
        at(base.join("proj")),
        at(base.join("proj/sub")),
        at(base.join("proj-other")),
        at(base.join("link/sub")),
        Session::default(),
    ];
    match_projects(&mut s, &roots);
    let got: Vec<bool> = s.iter().map(|x| x.projects == ["p1"]).collect();
    assert_eq!(got, [true, true, false, true, false]);
}
