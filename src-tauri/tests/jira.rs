//! T-M11-02 — the Jira client against a local mock HTTP server (AC-M11-04, -05, -06 errors). No test talks to Jira.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use kodare_lib::jira::{
    Client, CommentOutcome, JiraError, TransitionOutcome, MAX_ISSUES, MAX_RESPONSE,
};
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
    server_for(|_| answers)
}

/// [`server`] with answers that may name the server's own address.
fn server_for(
    answers: impl FnOnce(&str) -> Vec<(u16, &'static str, String)>,
) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let answers = answers(&url);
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
fn a_projects_own_jql_replaces_the_built_query_and_keeps_the_newest_first() {
    // TASK-000004 (WA-25, DEC-000014 `jira_jql`).
    let mut settings = kodare_lib::settings::JiraSettings::default();
    assert!(Client::effective_jql(&settings).starts_with("assignee = currentUser()"));
    settings.jql = Some("sprint in openSprints() AND project = ABC".into());
    assert_eq!(
        Client::effective_jql(&settings),
        "sprint in openSprints() AND project = ABC ORDER BY updated DESC"
    );
    // Its own order stays; "order by" inside quotes is not an ORDER BY clause.
    settings.jql = Some("filter = 10001 order BY priority DESC".into());
    assert_eq!(
        Client::effective_jql(&settings),
        "filter = 10001 order BY priority DESC"
    );
    settings.jql = Some("text ~ \"order by\"".into());
    assert_eq!(
        Client::effective_jql(&settings),
        "text ~ \"order by\" ORDER BY updated DESC"
    );
    settings.jql = Some("  ".into());
    assert!(Client::effective_jql(&settings).starts_with("assignee = currentUser()"));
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
    assert_eq!(
        body["fields"],
        serde_json::json!(["summary", "status", "issuetype", "priority", "updated"])
    );
    assert!(body.get("nextPageToken").is_none());
    let body2: serde_json::Value = serde_json::from_str(&seen[1].body).unwrap();
    assert_eq!(body2["nextPageToken"], "p2");
    // HTTP Basic email:token (base64), decoded and compared (F-M11-Q-05); the token never in plain text anywhere
    // else.
    for s in seen.iter() {
        let encoded = s.auth.strip_prefix("Basic ").expect("Basic auth");
        assert_eq!(
            base64_decode(encoded),
            format!("me@example.com:{CANARY}").into_bytes()
        );
        assert!(!s.auth.contains(CANARY));
        assert!(!s.body.contains(CANARY));
    }
}

/// Standard base64 with padding (RFC 4648), for the Basic header; panics on anything else.
fn base64_decode(s: &str) -> Vec<u8> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    assert_eq!(s.len() % 4, 0, "{s}");
    let mut out = Vec::new();
    for chunk in s.as_bytes().chunks(4) {
        let pad = chunk.iter().filter(|&&c| c == b'=').count();
        let mut n = 0u32;
        for &c in chunk {
            let v = match c {
                b'=' => 0,
                c => ALPHABET.iter().position(|&a| a == c).expect("base64") as u32,
            };
            n = n << 6 | v;
        }
        out.extend_from_slice(&n.to_be_bytes()[1..4 - pad]);
    }
    out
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
    // The other "host" differs by port: same-origin only. The redirect is not followed: its 307 is the answer
    // (F-M11-Q-05).
    let err = block(client(&url).search("x")).unwrap_err();
    assert!(
        matches!(err, JiraError::Rejected { status: 307, .. }),
        "{err:?}"
    );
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
    let (url, seen) = server(vec![
        (200, "", body),
        (200, "", r#"{"comments":[],"total":0}"#.into()),
    ]);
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
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen[0].path,
        "/rest/api/3/issue/ABC-7?fields=summary,status,description,issuetype,priority,assignee,reporter,labels,\
parent,subtasks,issuelinks,attachment,duedate,created,updated"
    );
    // The comments from their own endpoint, newest first (WA-40).
    assert_eq!(
        seen[1].path,
        "/rest/api/3/issue/ABC-7/comment?orderBy=-created&startAt=0&maxResults=100"
    );
    drop(seen);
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
    assert_eq!(
        block(c.transition("ABC-7", "21", Some("In Progress"))).unwrap(),
        TransitionOutcome::Moved
    );
    let err = block(c.transition("ABC-7", "31", Some("Done"))).unwrap_err();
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
    assert!(block(c.transition("ABC-7", "1;x", None)).is_err());
}

// --- T-CHG-14: comments ---

/// Comments `range` as Jira's comment endpoint lists them with `orderBy=-created`: the highest number (the newest)
/// first.
fn comments_newest_first(range: std::ops::Range<usize>, total: usize) -> String {
    let comments: Vec<_> = range
        .rev()
        .map(|i| serde_json::json!({ "id": format!("{}", 1000 + i), "author": { "displayName": format!("P{i}") },
            "created": "2026-11-27T10:00:00.000+0100",
            "body": { "type": "doc", "version": 1, "content": [
                { "type": "paragraph", "content": [{ "type": "text", "text": format!("<b>c{i}</b>") }] } ] } }))
        .collect();
    serde_json::json!({ "comments": comments, "total": total, "maxResults": 100 }).to_string()
}

#[test]
fn an_issue_brings_its_newest_comments_as_safe_markdown() {
    // 240 comments: the issue's embedded field (which Jira pages from the oldest) is not read; the comment endpoint
    // gives the newest 100, newest first (WA-40).
    let body = serde_json::json!({ "key": "ABC-7", "fields": {
        "summary": "S", "status": { "name": "To Do", "statusCategory": { "key": "new" } },
        "comment": { "comments": [], "total": 240 } } })
    .to_string();
    let (url, seen) = server(vec![
        (200, "", body),
        (200, "", comments_newest_first(140..240, 240)),
        (200, "", comments_newest_first(40..140, 240)),
        (200, "", comments_newest_first(0..40, 240)),
    ]);
    let c = client(&url);
    let issue = block(c.issue("ABC-7")).unwrap();
    assert_eq!(issue.comments.len(), kodare_lib::jira::MAX_COMMENTS);
    assert!(issue.more_comments);
    assert_eq!(issue.comments_total, 240);
    assert_eq!(issue.comments_failed, None);
    // Oldest first within the newest 100: comment 140 … comment 239.
    assert_eq!(issue.comments[0].author, "P140");
    assert_eq!(issue.comments[0].id, "1140");
    assert!(
        issue.comments[99].body.contains("&lt;b&gt;c239&lt;/b&gt;"),
        "{}",
        issue.comments[99].body
    );
    // "Load older comments": the next pages, counted from the newest.
    let older = block(c.comments("ABC-7", 100)).unwrap();
    assert_eq!(
        (older.comments[0].author.as_str(), older.more),
        ("P40", true)
    );
    let oldest = block(c.comments("ABC-7", 200)).unwrap();
    assert_eq!(oldest.comments.len(), 40);
    assert_eq!(
        (oldest.comments[0].author.as_str(), oldest.more),
        ("P0", false)
    );
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen[2].path,
        "/rest/api/3/issue/ABC-7/comment?orderBy=-created&startAt=100&maxResults=100"
    );
    assert!(seen.iter().all(|s| s.method == "GET"));
    drop(seen);
    assert!(block(c.comments("abc-1", 0)).is_err(), "keys checked first");
}

#[test]
fn an_issue_whose_comments_cannot_be_read_is_shown_without_them() {
    let body = serde_json::json!({ "key": "ABC-7", "fields": {
        "summary": "S", "status": { "name": "To Do", "statusCategory": { "key": "new" } } } })
    .to_string();
    let (url, _) = server(vec![(200, "", body), (502, "", String::new())]);
    let issue = block(client(&url).issue("ABC-7")).unwrap();
    assert!(issue.comments.is_empty());
    assert_eq!(
        issue.comments_failed.as_deref(),
        Some("Jira had a server error (502)")
    );
}

#[test]
fn an_issue_brings_its_details_and_links_that_stay_on_the_site() {
    let (url, _) = server_for(|site| {
        let body = serde_json::json!({ "key": "ABC-7", "fields": {
            "summary": "S", "status": { "name": "In Progress", "statusCategory": { "key": "indeterminate" } },
            "issuetype": { "name": "Bug" }, "priority": { "name": "High" },
            "assignee": { "displayName": "Ada" }, "reporter": null,
            "labels": ["backend", "", "ui"],
            "parent": { "key": "ABC-1", "fields": { "summary": "Epic <b>",
                "status": { "name": "To Do", "statusCategory": { "key": "new" } } } },
            "subtasks": [
                { "key": "ABC-8", "fields": { "summary": "Sub",
                    "status": { "name": "Done", "statusCategory": { "key": "done" } } } },
                { "key": "../x", "fields": {} } ],
            "issuelinks": [
                { "type": { "name": "Blocks", "inward": "is blocked by", "outward": "blocks" },
                  "outwardIssue": { "key": "XY-2", "fields": { "summary": "Other" } } },
                { "type": { "name": "Blocks", "inward": "is blocked by", "outward": "blocks" },
                  "inwardIssue": { "key": "XY-3", "fields": { "summary": "Third" } } },
                { "type": { "name": "Odd" }, "inwardIssue": { "key": "nope" } } ],
            "attachment": [
                { "filename": "log.txt", "size": 1234, "content": format!("{site}/rest/api/3/attachment/content/1") },
                { "filename": "evil.png", "size": 1, "content": "https://evil.example/x.png" },
                { "filename": "creds.txt", "content": format!("http://u:p@{}/x", &site["http://".len()..]) } ],
            "duedate": "2026-12-24", "created": "2026-11-01T10:00:00.000+0100",
            "updated": "2026-11-28T10:00:00.000+0100" } })
        .to_string();
        vec![
            (200, "", body),
            (200, "", r#"{"comments":[],"total":0}"#.into()),
        ]
    });
    let issue = block(client(&url).issue("ABC-7")).unwrap();
    assert_eq!(
        (issue.issue_type.as_str(), issue.priority.as_str()),
        ("Bug", "High")
    );
    assert_eq!(
        (issue.assignee.as_str(), issue.reporter.as_str()),
        ("Ada", "")
    );
    assert_eq!(issue.labels, ["backend", "ui"]);
    let parent = issue.parent.unwrap();
    assert_eq!(
        (parent.key.as_str(), parent.summary.as_str()),
        ("ABC-1", "Epic <b>")
    );
    assert_eq!(issue.subtasks.len(), 1, "an invalid key is left out");
    assert_eq!(issue.subtasks[0].category, "done");
    assert_eq!(issue.links.len(), 2);
    assert_eq!(
        (
            issue.links[0].relation.as_str(),
            issue.links[0].issue.key.as_str()
        ),
        ("blocks", "XY-2")
    );
    assert_eq!(
        (
            issue.links[1].relation.as_str(),
            issue.links[1].issue.key.as_str()
        ),
        ("is blocked by", "XY-3")
    );
    // Only an attachment on the site itself gets a link: not another server, not one with credentials in it.
    let links: Vec<_> = issue.attachments.iter().map(|a| a.url.clone()).collect();
    assert_eq!(
        links,
        [
            format!("{url}/rest/api/3/attachment/content/1"),
            String::new(),
            String::new()
        ]
    );
    assert_eq!(issue.attachments[0].size, 1234);
    assert_eq!(issue.due, "2026-12-24");
    assert_eq!(issue.created, "2026-11-01T10:00:00.000+0100");
    assert_eq!(issue.updated, "2026-11-28T10:00:00.000+0100");
}

#[test]
fn the_list_brings_type_priority_updated_and_the_browse_link() {
    let (url, seen) = server(vec![(
        200,
        "",
        serde_json::json!({ "isLast": true, "issues": [
            { "key": "ABC-1", "fields": { "summary": "S", "status": { "name": "To Do" },
              "issuetype": { "name": "Story" }, "priority": { "name": "Low" },
              "updated": "2026-11-28T10:00:00.000+0100" } },
            { "key": "bad key", "fields": { "summary": "S" } } ] })
        .to_string(),
    )]);
    let (issues, _) = block(client(&url).search("x")).unwrap();
    assert_eq!(
        (
            issues[0].issue_type.as_str(),
            issues[0].priority.as_str(),
            issues[0].updated.as_str()
        ),
        ("Story", "Low", "2026-11-28T10:00:00.000+0100")
    );
    assert_eq!(issues[0].url, format!("{url}/browse/ABC-1"));
    assert_eq!(issues[1].url, "", "no link for a key that is not one");
    let body: serde_json::Value = serde_json::from_str(&seen.lock().unwrap()[0].body).unwrap();
    assert_eq!(
        body["fields"],
        serde_json::json!(["summary", "status", "issuetype", "priority", "updated"])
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
    assert!(block(client(&url).transition("ABC-7", "21", Some("Done"))).is_err());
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

// --- T-INV-42 (WA-26): a status change whose answer did not come back is checked, never sent again ---

/// The issue as `GET /issue/{key}?fields=status` answers it, in status `status`.
fn status_answer(status: &str) -> String {
    serde_json::json!({ "key": "ABC-7", "fields": {
        "status": { "name": status, "statusCategory": { "key": "done" } } } })
    .to_string()
}

#[test]
fn a_transition_that_timed_out_and_shows_the_target_status_moved() {
    let (url, seen) = routing_server(|method, path| match (method, path) {
        ("POST", _) => Answer::Hang,
        ("GET", "/rest/api/3/issue/ABC-7?fields=status") => {
            Answer::Reply(200, "", status_answer("Done"))
        }
        _ => Answer::Reply(404, "", "{}".into()),
    });
    let out = block(short_client(&url).transition("ABC-7", "31", Some("Done"))).unwrap();
    assert!(
        matches!(
            out,
            TransitionOutcome::MovedAfterFailure(JiraError::Offline { .. })
        ),
        "{out:?}"
    );
    assert_eq!(posts(&seen), 1, "exactly one POST");
}

#[test]
fn a_transition_after_a_server_error_that_left_the_status_did_not_move() {
    let (url, seen) = routing_server(|method, _| match method {
        "POST" => Answer::Reply(504, "", "{}".into()),
        _ => Answer::Reply(200, "", status_answer("In Progress")),
    });
    let out = block(short_client(&url).transition("ABC-7", "31", Some("Done"))).unwrap();
    assert_eq!(
        out,
        TransitionOutcome::NotMoved {
            error: JiraError::Server { status: 504 },
            status: "In Progress".into()
        }
    );
    assert_eq!(posts(&seen), 1);
    let gets: Vec<String> = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|s| s.method == "GET")
        .map(|s| s.path.clone())
        .collect();
    assert_eq!(gets, ["/rest/api/3/issue/ABC-7?fields=status"]);
}

#[test]
fn a_transition_whose_check_fails_or_has_no_target_is_unknown() {
    // The read after the failure fails as well.
    let (url, seen) = routing_server(|method, _| match method {
        "POST" => Answer::Reply(502, "", "{}".into()),
        _ => Answer::Reply(500, "", "{}".into()),
    });
    let out = block(short_client(&url).transition("ABC-7", "31", Some("Done"))).unwrap();
    assert_eq!(
        out,
        TransitionOutcome::Unknown(JiraError::Server { status: 502 })
    );
    assert_eq!(posts(&seen), 1);
    // No target status named: nothing to compare with, so not read.
    let (url, seen) = routing_server(|method, _| match method {
        "POST" => Answer::Reply(503, "", "{}".into()),
        _ => Answer::Reply(200, "", status_answer("Done")),
    });
    let out = block(short_client(&url).transition("ABC-7", "31", None)).unwrap();
    assert_eq!(
        out,
        TransitionOutcome::Unknown(JiraError::Server { status: 503 })
    );
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[test]
fn a_refused_transition_is_not_checked_or_sent_again() {
    // A 401 (an expired token) and a refusal: nothing moved; one request each, no read afterwards.
    for (status, want) in [
        (401, JiraError::Unauthorized),
        (403, JiraError::Forbidden),
        (
            409,
            JiraError::Rejected {
                status: 409,
                message: "no reason given".into(),
            },
        ),
    ] {
        let (url, seen) = server(vec![(status, "", "{}".into())]);
        let err = block(client(&url).transition("ABC-7", "31", Some("Done"))).unwrap_err();
        assert_eq!(err, want);
        assert_eq!(seen.lock().unwrap().len(), 1, "{status}: one request");
    }
    // A rate limit: refused before anything changed, never waited out and resent (H5).
    let (url, seen) = server(vec![(429, "Retry-After: 1\r\n", "{}".into())]);
    let err = block(client(&url).transition("ABC-7", "31", Some("Done"))).unwrap_err();
    assert_eq!(err, JiraError::RateLimited { seconds: 1 });
    assert_eq!(err.to_string(), "Jira asks to wait 1 s (rate limit)");
    assert_eq!(seen.lock().unwrap().len(), 1);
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
