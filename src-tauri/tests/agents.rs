//! T-M10-02 — `claude agents --json` parsing and project matching (AC-M10-03, AC-M10-05 cwd rule).

use std::path::PathBuf;

use kodare_core::platform::os::Canonical;
#[cfg(unix)]
use kodare_lib::agents::{list_at, AgentsList};
use kodare_lib::agents::{match_projects, parse, Session};

mod support;

// Checked against Claude Code 2.1.332 on 2026-11-30 (T-INV-31): the same fields, `status` idle/busy, `state` done.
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
             {"id":"job1","pid":"not a number","name":7}]"#,
    )
    .unwrap();
    assert_eq!(s.len(), 2);
    assert_eq!(s[0].state.as_deref(), Some("teleporting"));
    assert_eq!(s[0].waiting_for.as_deref(), Some("permission"));
    assert_eq!((s[1].pid, s[1].name.as_deref()), (None, None));
    assert_eq!(parse(b"[]").unwrap(), vec![]);
}

#[test]
fn output_that_is_not_understood_is_an_error_never_an_empty_list() {
    // M10-03 / T-INV-31: a changed format must not silently empty the widget.
    for (out, why) in [
        (&br#"{"sessions":[]}"#[..], "it is not a list"),
        (b"Error: unknown command", "it is not JSON"),
        (
            br#"[{"sessionId":"a"},"not an object"]"#,
            "entry 2 is not an object",
        ),
        (
            br#"[{"session_id":"a","process_id":7,"status":"busy"}]"#,
            "entry 1 has none of sessionId, id and pid",
        ),
        (
            br#"[{"pid":"7"}]"#,
            "entry 1 has none of sessionId, id and pid",
        ),
    ] {
        assert_eq!(
            parse(out).unwrap_err(),
            why,
            "{}",
            String::from_utf8_lossy(out)
        );
    }
    assert_eq!(
        kodare_lib::agents::not_understood("Claude Code 9.0.1", "it is not a list"),
        "The output of Claude Code 9.0.1 (claude agents --json) was not understood: it is not a list. This Claude \
         Code may need a newer Kodare."
    );
}

#[test]
#[cfg(unix)] // fake `claude` scripts for /bin/sh
fn the_list_names_the_version_when_the_output_is_not_understood() {
    let tmp = tempfile::tempdir().unwrap();
    let fake = |name: &str, body: &str| support::write_script(&tmp.path().join(name), body);
    let renamed = fake(
        "renamed",
        r#"case "$1" in --version) echo "9.0.1 (Claude Code)";; agents) echo '[{"session_id":"a"}]';; esac"#,
    );
    let err = list_at(&renamed, false).unwrap_err();
    assert!(
        err.starts_with(
            "The output of Claude Code 9.0.1 (claude agents --json) was not understood"
        ),
        "{err}"
    );
    let good = fake(
        "good",
        r#"case "$1" in --version) echo "2.1.332 (Claude Code)";; agents) cat "$0.json";; esac"#,
    );
    std::fs::write(tmp.path().join("good.json"), FIXTURE_ALL).unwrap();
    let AgentsList::Sessions { sessions } = list_at(&good, true).unwrap() else {
        panic!("not sessions");
    };
    assert_eq!(sessions.len(), 2);
    let failing = fake(
        "failing",
        r#"case "$1" in --version) echo "2.0.1 (Claude Code)";; *) echo "unknown command: $1" >&2; exit 2;; esac"#,
    );
    let err = list_at(&failing, false).unwrap_err();
    assert_eq!(
        err,
        "claude agents --json (Claude Code 2.0.1) failed: unknown command: agents"
    );
}

#[test]
fn sessions_match_projects_by_canonical_cwd_not_by_prefix() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    // Per component: the canonical folders have the platform's separators.
    let join = |d: &str| d.split('/').fold(base.clone(), |p, c| p.join(c));
    for d in ["proj/sub", "proj-other"] {
        std::fs::create_dir_all(join(d)).unwrap();
    }
    kodare_core::platform::os::symlink(base.join("proj"), base.join("link")).unwrap();
    let roots = vec![("p1".to_owned(), base.join("proj"))];
    let at = |cwd: PathBuf| Session {
        cwd: Some(cwd.display().to_string()),
        ..Session::default()
    };
    let mut s = vec![
        at(join("proj")),
        at(join("proj/sub")),
        at(join("proj-other")),
        at(join("link/sub")),
        Session::default(),
    ];
    match_projects(&mut s, &roots);
    let got: Vec<bool> = s.iter().map(|x| x.projects == ["p1"]).collect();
    assert_eq!(got, [true, true, false, true, false]);
    // The folder the match used (F-M10-A-04): through the link, the canonical one, so the widget shows it relative.
    let shown = |d: &str| Some(join(d).display().to_string());
    let got: Vec<Option<String>> = s.iter().map(|x| x.canonical_cwd.clone()).collect();
    assert_eq!(
        got,
        [
            shown("proj"),
            shown("proj/sub"),
            shown("proj-other"),
            shown("proj/sub"),
            None
        ]
    );
}

#[test]
#[cfg(unix)] // fake `claude` scripts for /bin/sh
fn a_hung_claude_is_ended_after_the_time_limit_and_does_not_hold_up_another_call() {
    // BL-07 / F-M10-Q-01 (gap M10-04): `claude agents --json` that never answers. The command runs off the main thread
    // (`agents_list` uses spawn_blocking); here: the hung call ends with an error at the CLI's time limit, and a
    // second call meanwhile is answered at once (no shared lock between calls).
    use std::time::{Duration, Instant};
    let tmp = tempfile::tempdir().unwrap();
    let hung = support::write_script(&tmp.path().join("hung"), "exec sleep 600");
    let good = support::write_script(
        &tmp.path().join("good"),
        r#"case "$1" in --version) echo "2.1.332 (Claude Code)";; agents) echo '[]';; esac"#,
    );
    let start = Instant::now();
    let waiting = std::thread::spawn(move || list_at(&hung, false));
    std::thread::sleep(Duration::from_millis(200));
    let quick = Instant::now();
    assert!(matches!(
        list_at(&good, false),
        Ok(AgentsList::Sessions { .. })
    ));
    assert!(
        quick.elapsed() < Duration::from_secs(3),
        "another call waited {:?}",
        quick.elapsed()
    );
    let err = waiting.join().unwrap().unwrap_err();
    let took = start.elapsed();
    assert!(
        took >= kodare_lib::claude_cli::TIMEOUT
            && took < kodare_lib::claude_cli::TIMEOUT + Duration::from_secs(5),
        "ended after {took:?}: {err}"
    );
}
