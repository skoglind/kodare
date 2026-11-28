//! T-M11-02 — the Jira client against a local mock HTTP server (AC-M11-04, -05, -06 errors). No test talks to Jira.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use kodare_lib::jira::{Client, CommentOutcome, JiraError, MAX_ISSUES, MAX_RESPONSE};
use kodare_lib::secrets::Secret;

const CANARY: &str = "CANARY-jira-token-0b5e";

#[derive(Debug, Clone)]
struct Seen {
    method: String,
    path: String,
    auth: String,
    body: String,
}

/// Answers each request with the next of `answers` (status, extra header lines, body); records what it saw.
fn server(answers: Vec<(u16, &'static str, String)>) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        for (status, headers, body) in answers {
            let Ok((stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut parts = line.split_whitespace();
            let (method, path) = (
                parts.next().unwrap_or("").to_owned(),
                parts.next().unwrap_or("").to_owned(),
            );
            let (mut len, mut auth) = (0usize, String::new());
            loop {
                let mut h = String::new();
                reader.read_line(&mut h).unwrap();
                if h == "\r\n" || h.is_empty() {
                    break;
                }
                let lower = h.to_ascii_lowercase();
                if let Some(v) = lower.strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap();
                }
                if lower.starts_with("authorization:") {
                    auth = h["authorization:".len()..].trim().to_owned();
                }
            }
            let mut b = vec![0; len];
            reader.read_exact(&mut b).unwrap();
            log.lock().unwrap().push(Seen {
                method,
                path,
                auth,
                body: String::from_utf8_lossy(&b).into_owned(),
            });
            let mut s = stream;
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
                body.len()
            );
        }
    });
    (url, seen)
}

fn client(url: &str) -> Client {
    Client::local_for_tests(url, "me@example.com", Secret::new(CANARY.into())).unwrap()
}

fn issue(key: &str) -> serde_json::Value {
    serde_json::json!({ "key": key, "fields": { "summary": format!("Do {key}"),
        "status": { "name": "In Progress", "statusCategory": { "key": "indeterminate" } } } })
}

fn page(keys: std::ops::Range<usize>, next: Option<&str>) -> String {
    let issues: Vec<_> = keys.map(|i| issue(&format!("K-{i}"))).collect();
    let mut v = serde_json::json!({ "issues": issues });
    if let Some(n) = next {
        v["nextPageToken"] = serde_json::Value::String(n.into());
    } else {
        v["isLast"] = serde_json::Value::Bool(true);
    }
    v.to_string()
}

fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

#[test]
fn search_posts_the_jql_follows_page_tokens_and_sends_basic_auth() {
    let (url, seen) = server(vec![
        (200, "", page(0..100, Some("p2"))),
        (200, "", page(100..130, None)),
    ]);
    let jql = Client::jql(&["To Do".into(), "In Progress".into()], &["ABC".into()]);
    assert_eq!(
        jql,
        "assignee = currentUser() AND statusCategory in (\"To Do\", \"In Progress\") AND project in (\"ABC\") ORDER BY updated DESC"
    );
    let (issues, truncated) = block(client(&url).search(&jql)).unwrap();
    assert_eq!((issues.len(), truncated), (130, false));
    assert_eq!(issues[0].key, "K-0");
    assert_eq!(issues[0].category, "indeterminate");
    let seen = seen.lock().unwrap();
    assert_eq!(
        (seen[0].method.as_str(), seen[0].path.as_str()),
        ("POST", "/rest/api/3/search/jql")
    );
    let body: serde_json::Value = serde_json::from_str(&seen[0].body).unwrap();
    assert_eq!(body["jql"], jql);
    assert_eq!(body["fields"], serde_json::json!(["summary", "status"]));
    assert!(body.get("nextPageToken").is_none());
    let body2: serde_json::Value = serde_json::from_str(&seen[1].body).unwrap();
    assert_eq!(body2["nextPageToken"], "p2");
    // HTTP Basic email:token (base64), the token never in plain text anywhere else.
    assert!(seen[0].auth.starts_with("Basic "));
    assert!(!seen[0].auth.contains(CANARY));
    assert!(!seen[0].body.contains(CANARY));
}

#[test]
fn the_list_stops_at_the_cap_and_says_so() {
    let answers = (0..6)
        .map(|i| (200, "", page(i * 100..(i + 1) * 100, Some("more"))))
        .collect();
    let (url, _) = server(answers);
    let (issues, truncated) = block(client(&url).search("x")).unwrap();
    assert_eq!((issues.len(), truncated), (MAX_ISSUES, true));
}

#[test]
fn failures_are_distinct_and_never_hold_the_token() {
    for (status, headers, body, want) in [
        (401, "", "{}".to_owned(), JiraError::Unauthorized),
        (403, "", "{}".to_owned(), JiraError::Forbidden),
        (503, "", "{}".to_owned(), JiraError::Server { status: 503 }),
        (
            429,
            "Retry-After: 120\r\n",
            "{}".to_owned(),
            JiraError::RateLimited { seconds: 120 },
        ),
        (
            400,
            "",
            format!(r#"{{"errorMessages":["The value '{CANARY}' does not exist"],"errors":{{}}}}"#),
            JiraError::Rejected {
                status: 400,
                message: format!("The value '{CANARY}' does not exist"),
            },
        ),
    ] {
        let (url, _) = server(vec![(status, headers, body)]);
        let err = block(client(&url).search("x")).unwrap_err();
        assert_eq!(err, want);
        // Only Jira's own text (here echoing a value) reaches a message: the header never does.
        if status != 400 {
            assert!(!err.to_string().contains(CANARY));
            assert!(!serde_json::to_string(&err).unwrap().contains(CANARY));
        }
    }
    // Offline: nothing listens.
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let err = block(client(&format!("http://127.0.0.1:{port}")).search("x")).unwrap_err();
    assert!(matches!(err, JiraError::Offline { .. }), "{err:?}");
}

#[test]
fn a_short_retry_after_is_waited_for_once() {
    let (url, seen) = server(vec![
        (429, "Retry-After: 1\r\n", "{}".into()),
        (200, "", page(0..1, None)),
    ]);
    let (issues, _) = block(client(&url).search("x")).unwrap();
    assert_eq!(issues.len(), 1);
    assert_eq!(seen.lock().unwrap().len(), 2);
}

#[test]
fn a_redirect_to_another_host_is_not_followed() {
    let (other, other_seen) = server(vec![(200, "", page(0..1, None))]);
    let location: &'static str = Box::leak(format!("Location: {other}/steal\r\n").into_boxed_str());
    let (url, _) = server(vec![(307, location, String::new())]);
    // The other "host" differs by port: same-origin only.
    let err = block(client(&url).search("x")).unwrap_err();
    assert!(!matches!(err, JiraError::Unauthorized), "{err:?}");
    assert!(
        other_seen.lock().unwrap().is_empty(),
        "credentials went to another host"
    );
}

#[test]
fn only_https_or_a_local_test_server() {
    assert!(Client::new("http://jira.example.com", "a@b", Secret::new("t".into())).is_err());
    assert!(Client::local_for_tests("http://example.com", "a@b", Secret::new("t".into())).is_err());
    assert!(Client::new("https://acme.atlassian.net", "a@b", Secret::new("t".into())).is_ok());
}

#[test]
fn an_issue_comes_with_its_description_as_safe_markdown_and_a_browse_link() {
    let body = serde_json::json!({ "key": "ABC-7", "fields": {
        "summary": "Fix <b>it</b>",
        "status": { "name": "To Do", "statusCategory": { "key": "new" } },
        "description": { "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "<img src=x onerror=alert(1)>" }] } ] } } })
    .to_string();
    let (url, seen) = server(vec![(200, "", body)]);
    let issue = block(client(&url).issue("ABC-7")).unwrap();
    assert_eq!(issue.summary, "Fix <b>it</b>"); // plain text, shown as text by the frontend
    assert!(
        issue
            .description
            .contains("&lt;img src\\=x onerror\\=alert\\(1\\)&gt;"),
        "{}",
        issue.description
    );
    assert_eq!(issue.url, format!("{url}/browse/ABC-7"));
    assert_eq!(
        seen.lock().unwrap()[0].path,
        "/rest/api/3/issue/ABC-7?fields=summary,status,description,comment"
    );
    // Keys are checked before any request.
    for bad in ["abc-1", "ABC", "ABC-", "ABC-1/../../x", "A-1"] {
        assert!(block(client(&url).issue(bad)).is_err(), "{bad}");
    }
}

#[test]
fn transitions_list_required_fields_and_a_transition_posts_its_id() {
    let list = serde_json::json!({ "transitions": [
        { "id": "21", "name": "Start", "to": { "name": "In Progress", "statusCategory": { "key": "indeterminate" } }, "fields": {} },
        { "id": "31", "name": "Resolve", "to": { "name": "Done", "statusCategory": { "key": "done" } },
          "fields": { "resolution": { "required": true, "name": "Resolution", "hasDefaultValue": false },
                      "comment": { "required": false, "name": "Comment" },
                      "fixVersions": { "required": true, "name": "Fix versions", "hasDefaultValue": true } } },
        { "id": "../x", "name": "bad id" }
    ] })
    .to_string();
    let (url, seen) = server(vec![
        (200, "", list),
        (204, "", String::new()),
        (
            400,
            "",
            r#"{"errorMessages":["You must specify a resolution"],"errors":{}}"#.into(),
        ),
    ]);
    let c = client(&url);
    let t = block(c.transitions("ABC-7")).unwrap();
    assert_eq!(t.len(), 2);
    assert_eq!(
        (t[0].name.as_str(), t[0].to.as_str()),
        ("Start", "In Progress")
    );
    assert!(t[0].required_fields.is_empty());
    assert_eq!(t[1].required_fields, ["Resolution"]);
    block(c.transition("ABC-7", "21")).unwrap();
    let err = block(c.transition("ABC-7", "31")).unwrap_err();
    assert_eq!(
        err,
        JiraError::Rejected {
            status: 400,
            message: "You must specify a resolution".into()
        }
    );
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen[0].path,
        "/rest/api/3/issue/ABC-7/transitions?expand=transitions.fields"
    );
    assert_eq!(
        (seen[1].method.as_str(), seen[1].path.as_str()),
        ("POST", "/rest/api/3/issue/ABC-7/transitions")
    );
    assert_eq!(seen[1].body, r#"{"transition":{"id":"21"}}"#);
    // Ids are numbers; nothing is sent for another.
    assert!(block(c.transition("ABC-7", "1;x")).is_err());
}

// --- T-CHG-14: comments ---

#[test]
fn an_issue_brings_its_newest_comments_as_safe_markdown() {
    let comments: Vec<_> = (0..105)
        .map(|i| serde_json::json!({ "author": { "displayName": format!("P{i}") }, "created": "2026-11-27T10:00:00.000+0100",
            "body": { "type": "doc", "version": 1, "content": [
                { "type": "paragraph", "content": [{ "type": "text", "text": format!("<b>c{i}</b>") }] } ] } }))
        .collect();
    let body = serde_json::json!({ "key": "ABC-7", "fields": {
        "summary": "S", "status": { "name": "To Do", "statusCategory": { "key": "new" } },
        "comment": { "comments": comments, "total": 105 } } })
    .to_string();
    let (url, _) = server(vec![(200, "", body)]);
    let issue = block(client(&url).issue("ABC-7")).unwrap();
    assert_eq!(issue.comments.len(), kodare_lib::jira::MAX_COMMENTS);
    assert!(issue.more_comments);
    assert_eq!(issue.comments[0].author, "P5");
    assert!(
        issue.comments[99].body.contains("&lt;b&gt;c104&lt;/b&gt;"),
        "{}",
        issue.comments[99].body
    );
}

#[test]
fn a_comment_is_posted_as_plain_paragraphs_and_checked_first() {
    let (url, seen) = server(vec![(201, "", "{}".into())]);
    let c = client(&url);
    assert_eq!(
        block(c.comment("ABC-7", "First *line*\nsecond\n\n<b>Next</b>")).unwrap(),
        CommentOutcome::Posted
    );
    for (key, text) in [("abc-1", "x"), ("ABC-7", "  \n "), ("ABC-7", "a\0b")] {
        assert!(block(c.comment(key, text)).is_err(), "{key} {text:?}");
    }
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1, "nothing sent for refused comments");
    assert_eq!(
        (seen[0].method.as_str(), seen[0].path.as_str()),
        ("POST", "/rest/api/3/issue/ABC-7/comment")
    );
    let sent: serde_json::Value = serde_json::from_str(&seen[0].body).unwrap();
    assert_eq!(
        sent["body"],
        serde_json::json!({ "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "content": [
                { "type": "text", "text": "First *line*" }, { "type": "hardBreak" }, { "type": "text", "text": "second" } ] },
            { "type": "paragraph", "content": [{ "type": "text", "text": "<b>Next</b>" }] } ] })
    );
}

// --- T-SAFE-04: one POST per comment, no retry for writes, a capped answer ---

/// What the routing server answers: a status and a body, or no answer at all (it waits, then closes).
enum Answer {
    Reply(u16, &'static str, String),
    Hang,
}

/// A server that answers each request by `route` (on its own thread, so a hanging answer blocks nothing else) and
/// records the requests.
fn routing_server(
    route: impl Fn(&str, &str) -> Answer + Send + Sync + 'static,
) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    let route = Arc::new(route);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { return };
            let log = Arc::clone(&log);
            let route = Arc::clone(&route);
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    return;
                }
                let mut parts = line.split_whitespace();
                let (method, path) = (
                    parts.next().unwrap_or("").to_owned(),
                    parts.next().unwrap_or("").to_owned(),
                );
                let mut len = 0usize;
                loop {
                    let mut h = String::new();
                    if reader.read_line(&mut h).is_err() || h == "\r\n" || h.is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap();
                    }
                }
                let mut b = vec![0; len];
                let _ = reader.read_exact(&mut b);
                log.lock().unwrap().push(Seen {
                    method: method.clone(),
                    path: path.clone(),
                    auth: String::new(),
                    body: String::from_utf8_lossy(&b).into_owned(),
                });
                let mut s = stream;
                match route(&method, &path) {
                    Answer::Reply(status, headers, body) => {
                        let _ = write!(
                            s,
                            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
                            body.len()
                        );
                    }
                    Answer::Hang => std::thread::sleep(std::time::Duration::from_secs(4)),
                }
            });
        }
    });
    (url, seen)
}

fn posts(seen: &Arc<Mutex<Vec<Seen>>>) -> usize {
    seen.lock()
        .unwrap()
        .iter()
        .filter(|s| s.method == "POST")
        .count()
}

fn short_client(url: &str) -> Client {
    Client::local_for_tests_with_timeout(
        url,
        "me@example.com",
        Secret::new(CANARY.into()),
        std::time::Duration::from_secs(1),
    )
    .unwrap()
}

/// The issue's comments as Jira lists them: `text` by account `by`, created later than any test runs.
fn comment_list(by: &str, text: &str) -> String {
    comment_list_at(by, text, "2999-01-01T00:00:00.000+0000")
}

/// [`comment_list`] with the comment created at `created`.
fn comment_list_at(by: &str, text: &str, created: &str) -> String {
    serde_json::json!({ "comments": [
        { "author": { "accountId": "someone-else" }, "body": kodare_lib::jira::comment_adf(text),
          "created": "2999-01-01T00:00:00.000+0000" },
        // Jira may store the document with attributes of its own: the text is what is compared.
        { "author": { "accountId": by }, "created": created, "body": { "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "attrs": { "localId": "x" }, "content": [
                { "type": "text", "text": "Done" }, { "type": "hardBreak" }, { "type": "text", "text": "here" } ] } ] } }
    ] })
    .to_string()
}

#[test]
fn a_comment_after_a_429_is_not_sent_again() {
    let (url, seen) = server(vec![(429, "Retry-After: 1\r\n", "{}".into())]);
    let err = block(client(&url).comment("ABC-7", "Hi")).unwrap_err();
    assert_eq!(err, JiraError::RateLimited { seconds: 1 });
    assert_eq!(posts(&seen), 1, "exactly one POST");
    // A transition is a write too.
    let (url, seen) = server(vec![(429, "Retry-After: 1\r\n", "{}".into())]);
    assert!(block(client(&url).transition("ABC-7", "21")).is_err());
    assert_eq!(posts(&seen), 1);
}

#[test]
fn a_comment_that_timed_out_is_found_on_the_issue_and_not_sent_again() {
    let (url, seen) = routing_server(|method, path| match (method, path) {
        ("POST", _) => Answer::Hang,
        ("GET", "/rest/api/3/myself") => {
            Answer::Reply(200, "", r#"{"accountId":"me-1","displayName":"Me"}"#.into())
        }
        ("GET", p) if p.starts_with("/rest/api/3/issue/ABC-7/comment?") => {
            Answer::Reply(200, "", comment_list("me-1", "Done\nhere"))
        }
        _ => Answer::Reply(404, "", "{}".into()),
    });
    let out = block(short_client(&url).comment("ABC-7", "Done\r\nhere")).unwrap();
    assert!(
        matches!(
            out,
            CommentOutcome::FoundAfterFailure(JiraError::Offline { .. })
        ),
        "{out:?}"
    );
    assert_eq!(posts(&seen), 1, "exactly one POST");
    assert!(seen
        .lock()
        .unwrap()
        .iter()
        .any(|s| s.path == "/rest/api/3/issue/ABC-7/comment?orderBy=-created&maxResults=100"));
}

#[test]
fn a_comment_that_timed_out_and_is_not_found_is_unknown() {
    // The same text by another account does not count.
    let (url, seen) = routing_server(|method, path| match (method, path) {
        ("POST", _) => Answer::Hang,
        ("GET", "/rest/api/3/myself") => Answer::Reply(200, "", r#"{"accountId":"me-1"}"#.into()),
        ("GET", _) => Answer::Reply(200, "", comment_list("other", "Done\nhere")),
        _ => Answer::Reply(404, "", "{}".into()),
    });
    let out = block(short_client(&url).comment("ABC-7", "Done\nhere")).unwrap();
    assert!(matches!(out, CommentOutcome::Unknown(_)), "{out:?}");
    assert_eq!(posts(&seen), 1);
    // A server error after the POST: also unclear (a gateway may answer 504 after Jira posted), and the check
    // failing as well leaves it unknown.
    let (url, seen) = routing_server(|method, _| match method {
        "POST" => Answer::Reply(504, "", "{}".into()),
        _ => Answer::Reply(500, "", "{}".into()),
    });
    let out = block(short_client(&url).comment("ABC-7", "Hi")).unwrap();
    assert_eq!(
        out,
        CommentOutcome::Unknown(JiraError::Server { status: 504 })
    );
    assert_eq!(posts(&seen), 1);
}

#[test]
fn an_older_identical_comment_does_not_count_as_found() {
    // RV-06: the same text by the same account from before the request (an earlier "LGTM") is not this comment; nor
    // is one without a readable time. The outcome stays unknown and the text is kept.
    for created in ["2020-01-01T10:00:00.000+0000", "yesterday"] {
        let (url, seen) = routing_server(move |method, path| match (method, path) {
            ("POST", _) => Answer::Hang,
            ("GET", "/rest/api/3/myself") => {
                Answer::Reply(200, "", r#"{"accountId":"me-1"}"#.into())
            }
            ("GET", _) => Answer::Reply(200, "", comment_list_at("me-1", "Done\nhere", created)),
            _ => Answer::Reply(404, "", "{}".into()),
        });
        let out = block(short_client(&url).comment("ABC-7", "Done\nhere")).unwrap();
        assert!(
            matches!(out, CommentOutcome::Unknown(_)),
            "{created}: {out:?}"
        );
        assert_eq!(posts(&seen), 1);
    }
    // Within the clock-skew allowance it counts (Jira's clock a few seconds behind).
    assert!(kodare_lib::jira::created_since(
        &serde_json::json!("1970-01-01T00:00:10Z"),
        10_000 + kodare_lib::jira::CLOCK_SKEW_MS - 1
    ));
    assert!(!kodare_lib::jira::created_since(
        &serde_json::json!("1970-01-01T00:00:10Z"),
        10_000 + kodare_lib::jira::CLOCK_SKEW_MS + 1
    ));
}

#[test]
fn a_refused_comment_is_not_looked_for() {
    let (url, seen) = server(vec![(
        400,
        "",
        r#"{"errorMessages":["No permission"]}"#.into(),
    )]);
    let err = block(client(&url).comment("ABC-7", "Hi")).unwrap_err();
    assert!(matches!(err, JiraError::Rejected { status: 400, .. }));
    assert_eq!(seen.lock().unwrap().len(), 1, "no check after a refusal");
}

#[test]
fn an_answer_larger_than_the_cap_is_refused() {
    let limit_mib = (MAX_RESPONSE / (1024 * 1024)) as u64;
    // With a length that says so…
    let big = "x".repeat(MAX_RESPONSE + 1);
    let (url, _) = server(vec![(200, "", big)]);
    assert_eq!(
        block(client(&url).myself()).unwrap_err(),
        JiraError::TooLarge { limit_mib }
    );
    // …and without one: the body is read in chunks and stopped past the cap.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h).is_err() || h == "\r\n" || h.is_empty() {
                break;
            }
        }
        let mut s = stream;
        let _ = write!(s, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
        let chunk = vec![b'x'; 64 * 1024];
        for _ in 0..(MAX_RESPONSE / chunk.len() + 4) {
            if s.write_all(&chunk).is_err() {
                return; // the client stopped reading
            }
        }
    });
    assert_eq!(
        block(client(&url).myself()).unwrap_err(),
        JiraError::TooLarge { limit_mib }
    );
}

#[test]
fn the_preview_is_the_comment_as_the_issue_shows_it() {
    let md = kodare_lib::jira::comment_preview("Hi *there*\n<b>x</b>\n\nNext");
    // As `adf.rs` renders a posted comment: escaped, a hard break, a paragraph.
    let posted = kodare_lib::adf::to_markdown(&kodare_lib::jira::comment_adf(
        "Hi *there*\n<b>x</b>\n\nNext",
    ));
    assert_eq!(md, posted);
    assert!(md.contains("&lt;b&gt;"), "{md}");
    assert!(!md.contains("<b>"), "{md}");
}
