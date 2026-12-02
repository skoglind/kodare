//! T-INV-27 — the update check against a local fake HTTP server: what is sent (no identifiers), what is read, the
//! once-a-day gate. No test talks to kodare.app.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use kodare_lib::update_check::{
    check, Fetcher, Gate, InstallKind, Running, Trigger, Version, CHECK_INTERVAL, MAX_ANSWER,
};

/// The request line and the header lines (as sent) of each request.
type Seen = Arc<Mutex<Vec<(String, Vec<String>)>>>;

/// Answers each request with the next of `answers` (status, body); records what it saw.
fn server(answers: Vec<(u16, String)>) -> (String, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/latest.json", listener.local_addr().unwrap());
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        for (status, body) in answers {
            let Ok((stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut headers = Vec::new();
            loop {
                let mut h = String::new();
                reader.read_line(&mut h).unwrap();
                if h == "\r\n" || h.is_empty() {
                    break;
                }
                headers.push(h.trim_end().to_owned());
            }
            log.lock()
                .unwrap()
                .push((line.trim_end().to_owned(), headers));
            let mut s = stream;
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nSet-Cookie: id=1\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (url, seen)
}

fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

fn running(version: &str) -> Running {
    Running {
        version: version.into(),
        release: true,
        install: InstallKind::AppImage,
    }
}

const DAY: u64 = CHECK_INTERVAL.as_millis() as u64;
const T: u64 = 1_800_000_000_000;

#[test]
fn one_plain_get_with_a_generic_user_agent_and_nothing_else() {
    let latest = r#"{"version":"26.4.380"}"#.to_owned();
    let (url, seen) = server(vec![(200, latest.clone()), (200, latest)]);
    let fetcher = Fetcher::local_for_tests(&url).unwrap();
    assert_eq!(block(fetcher.latest()), Ok(Version(26, 4, 380)));
    // A second request carries no cookie from the first answer's Set-Cookie.
    assert_eq!(block(fetcher.latest()), Ok(Version(26, 4, 380)));
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    for (line, headers) in seen.iter() {
        assert_eq!(line, "GET /latest.json HTTP/1.1");
        let mut names: Vec<String> = headers
            .iter()
            .map(|h| h.split(':').next().unwrap().to_ascii_lowercase())
            .collect();
        names.sort();
        assert_eq!(names, ["accept", "host", "user-agent"], "{headers:?}");
        assert!(headers
            .iter()
            .any(|h| h.eq_ignore_ascii_case("user-agent: Kodare")));
        assert!(headers
            .iter()
            .any(|h| h.eq_ignore_ascii_case("accept: */*")));
    }
}

#[test]
fn a_bad_answer_is_an_error_without_a_result() {
    let big = format!(
        r#"{{"version":"26.4.380","pad":"{}"}}"#,
        "x".repeat(MAX_ANSWER)
    );
    let (url, _) = server(vec![
        (404, "{}".into()),
        (200, "<html>not json</html>".into()),
        (200, r#"{"version":"v26.4.380"}"#.into()),
        (200, big),
    ]);
    let fetcher = Fetcher::local_for_tests(&url).unwrap();
    assert_eq!(
        block(fetcher.latest()),
        Err("127.0.0.1 answered 404".into())
    );
    assert!(block(fetcher.latest()).is_err());
    assert!(block(fetcher.latest()).is_err());
    assert_eq!(
        block(fetcher.latest()),
        Err("the answer is too large".into())
    );
}

#[test]
fn only_a_local_test_server_is_accepted_for_tests() {
    assert!(Fetcher::local_for_tests("https://kodare.app/latest.json").is_err());
    assert!(Fetcher::local_for_tests("http://example.com/latest.json").is_err());
}

#[test]
fn the_automatic_check_asks_at_most_once_a_day_and_only_when_on() {
    let latest = r#"{"version":"26.4.380"}"#.to_owned();
    let (url, seen) = server(vec![
        (200, latest.clone()),
        (200, latest.clone()),
        (200, latest),
    ]);
    let fetcher = Fetcher::local_for_tests(&url).unwrap();
    let state = tempfile::tempdir().unwrap();
    let gate = Gate::at(state.path().join("kodare"));
    let run = |trigger, now, who: &Running| block(check(who, &fetcher, Some(&gate), trigger, now));
    let on = Trigger::Automatic { enabled: true };
    let r = running("26.4.373");
    // Off: nothing asked, nothing recorded.
    assert_eq!(run(Trigger::Automatic { enabled: false }, T, &r), Ok(None));
    assert!(!gate.path().exists());
    // A development build never asks by itself.
    let dev = Running {
        release: false,
        ..running("0.1.0")
    };
    assert_eq!(run(on, T, &dev), Ok(None));
    assert_eq!(seen.lock().unwrap().len(), 0);
    // On: asks, and the notice's data.
    let first = run(on, T, &r).unwrap().unwrap();
    assert!(first.available);
    assert_eq!(first.latest, "26.4.0380");
    assert_eq!(first.current, "26.4.0373");
    assert_eq!(
        first.url,
        "https://github.com/skoglind/kodare/releases/tag/v26.4.380"
    );
    assert_eq!(first.install, InstallKind::AppImage);
    // Within the day: not again (a restart included: the time is in the state folder).
    assert_eq!(run(on, T + DAY - 1, &r), Ok(None));
    let again = Gate::at(state.path().join("kodare"));
    assert!(!again.due(T + 1));
    assert_eq!(seen.lock().unwrap().len(), 1);
    // About's button asks whenever clicked, also with the setting off.
    let manual = run(Trigger::Manual, T + 5, &running("26.4.380"))
        .unwrap()
        .unwrap();
    assert!(!manual.available);
    assert_eq!(seen.lock().unwrap().len(), 2);
    // The next day: asks again.
    assert!(run(on, T + 5 + DAY, &r).unwrap().is_some());
    assert_eq!(seen.lock().unwrap().len(), 3);
}

#[test]
fn without_a_usable_record_the_automatic_check_does_not_run() {
    let (url, seen) = server(vec![]);
    let fetcher = Fetcher::local_for_tests(&url).unwrap();
    let r = running("26.4.373");
    let on = Trigger::Automatic { enabled: true };
    assert_eq!(block(check(&r, &fetcher, None, on, T)), Ok(None));
    // A record of a newer Kodare is kept, and this one does not ask by itself.
    let dir = tempfile::tempdir().unwrap();
    let gate = Gate::at(dir.path().into());
    std::fs::write(gate.path(), r#"{ "version": 2, "checkedMs": 1 }"#).unwrap();
    assert_eq!(block(check(&r, &fetcher, Some(&gate), on, T)), Ok(None));
    assert_eq!(seen.lock().unwrap().len(), 0);
}

#[test]
fn a_failed_request_is_not_repeated_within_the_day() {
    let (url, seen) = server(vec![(500, "{}".into())]);
    let fetcher = Fetcher::local_for_tests(&url).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let gate = Gate::at(dir.path().into());
    let r = running("26.4.373");
    let on = Trigger::Automatic { enabled: true };
    assert!(block(check(&r, &fetcher, Some(&gate), on, T)).is_err());
    assert_eq!(
        block(check(&r, &fetcher, Some(&gate), on, T + 60_000)),
        Ok(None)
    );
    assert_eq!(seen.lock().unwrap().len(), 1);
}
