//! The Jira client against a local mock HTTP server: no test talks to Jira.

use kodare_lib::jira::{Client, CommentOutcome, JiraError, TransitionOutcome};
use kodare_lib::secrets::Secret;

use crate::support;
use support::http::{
    queue_server as server, queue_server_at as server_for, routing_server, Answer, Log,
};

const CANARY: &str = "CANARY-jira-token-0b5e";

fn client(url: &str) -> Client {
    Client::local_for_tests(url, "me@example.com", Secret::new(CANARY.into())).unwrap()
}

fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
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
}

#[test]
fn a_redirect_to_another_host_is_not_followed() {
    let (other, other_seen) = server(vec![(200, "", "{}".into())]);
    let location: &'static str = Box::leak(format!("Location: {other}/steal\r\n").into_boxed_str());
    let (url, _) = server(vec![(307, location, String::new())]);
    // The other "host" differs by port: same-origin only. The redirect is not followed: its 307 is
    // the answer.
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
fn an_issue_comes_with_its_description_as_safe_markdown_and_a_browse_link() {
    let body = serde_json::json!({ "key": "ABC-7", "fields": {
        "summary": "Fix <b>it</b>",
        "status": { "name": "To Do", "statusCategory": { "key": "new" } },
        "description": { "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "<img src=x onerror=alert(1)>" }] } ] } } })
    .to_string();
    let (url, _) = server(vec![
        (200, "", body),
        (200, "", r#"{"comments":[],"total":0}"#.into()),
    ]);
    let issue = block(client(&url).issue("ABC-7")).unwrap();
    assert!(
        issue
            .description
            .contains("&lt;img src\\=x onerror\\=alert\\(1\\)&gt;"),
        "{}",
        issue.description
    );
    assert_eq!(issue.url, format!("{url}/browse/ABC-7"));
    // Keys are checked before any request.
    for bad in ["abc-1", "ABC", "ABC-", "ABC-1/../../x", "A-1"] {
        assert!(block(client(&url).issue(bad)).is_err(), "{bad}");
    }
}

/// Not another server, and not one with credentials in it.
#[test]
fn only_an_attachment_on_the_site_itself_gets_a_link() {
    let (url, _) = server_for(|site| {
        let body = serde_json::json!({ "key": "ABC-7", "fields": {
            "summary": "S", "status": { "name": "In Progress" },
            "attachment": [
                { "filename": "log.txt", "size": 1234, "content": format!("{site}/rest/api/3/attachment/content/1") },
                { "filename": "evil.png", "size": 1, "content": "https://evil.example/x.png" },
                { "filename": "creds.txt", "content": format!("http://u:p@{}/x", &site["http://".len()..]) } ] } })
        .to_string();
        vec![
            (200, "", body),
            (200, "", r#"{"comments":[],"total":0}"#.into()),
        ]
    });
    let issue = block(client(&url).issue("ABC-7")).unwrap();
    let links: Vec<_> = issue.attachments.iter().map(|a| a.url.clone()).collect();
    assert_eq!(
        links,
        [
            format!("{url}/rest/api/3/attachment/content/1"),
            String::new(),
            String::new()
        ]
    );
}

fn posts(seen: &Log) -> usize {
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

/// The issue's comments as Jira lists them: `text` by account `by`, created at `created`.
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

fn status_answer(status: &str) -> String {
    serde_json::json!({ "key": "ABC-7", "fields": {
        "status": { "name": status, "statusCategory": { "key": "done" } } } })
    .to_string()
}

const LATER: &str = "2999-01-01T00:00:00.000+0000";
const COMMENTS: &str = "/rest/api/3/issue/ABC-7/comment?orderBy=-created&maxResults=100";
const STATUS: &str = "/rest/api/3/issue/ABC-7?fields=status";
const ME: &str = "/rest/api/3/myself";

/// The server takes the write and does not answer it; the lists and the status say what became of it.
fn silent_on_writes(
    by: &'static str,
    created: &'static str,
    status: &'static str,
) -> (String, Log) {
    routing_server(move |method, path| match (method, path) {
        ("POST", _) => Answer::Hang,
        (_, ME) => Answer::Reply(200, "", r#"{"accountId":"me-1"}"#.into()),
        (_, COMMENTS) => Answer::Reply(200, "", comment_list_at(by, "Done\nhere", created)),
        (_, STATUS) => Answer::Reply(200, "", status_answer(status)),
        _ => Answer::Reply(404, "", "{}".into()),
    })
}

#[test]
fn a_write_without_a_clear_answer_is_checked_and_never_sent_again() {
    for (by, created, found) in [
        ("me-1", LATER, true),
        ("other", LATER, false),
        // An earlier "LGTM" is not this comment.
        ("me-1", "2020-01-01T10:00:00.000+0000", false),
    ] {
        let (url, seen) = silent_on_writes(by, created, "");
        let got = block(short_client(&url).comment("ABC-7", "Done\nhere")).unwrap();
        let was = matches!(got, CommentOutcome::FoundAfterFailure(_));
        assert_eq!(was, found, "{by} {created}: {got:?}");
        assert!(was || matches!(got, CommentOutcome::Unknown(_)), "{got:?}");
        assert_eq!(posts(&seen), 1, "{by} {created}");
    }
    for (status, moved) in [("Done", true), ("In Progress", false)] {
        let (url, seen) = silent_on_writes("", LATER, status);
        let got = block(short_client(&url).transition("ABC-7", "31", Some("Done"))).unwrap();
        let was = matches!(got, TransitionOutcome::MovedAfterFailure(_));
        assert_eq!(was, moved, "{status}: {got:?}");
        assert!(
            was || matches!(got, TransitionOutcome::NotMoved { .. }),
            "{got:?}"
        );
        assert_eq!(posts(&seen), 1, "{status}");
    }
}

#[test]
fn a_refused_write_is_not_looked_for_checked_or_sent_again() {
    // A refusal, an expired token, a rate limit (never waited out and resent): one request each and
    // no read afterwards.
    let rejected = |status| JiraError::Rejected {
        status,
        message: "no reason given".into(),
    };
    for (status, headers, want) in [
        (400, "", rejected(400)),
        (401, "", JiraError::Unauthorized),
        (
            429,
            "Retry-After: 1\r\n",
            JiraError::RateLimited { seconds: 1 },
        ),
    ] {
        for comment in [true, false] {
            let (url, seen) = server(vec![(status, headers, "{}".into())]);
            let c = client(&url);
            let err = if comment {
                block(c.comment("ABC-7", "Hi")).unwrap_err()
            } else {
                block(c.transition("ABC-7", "31", Some("Done"))).unwrap_err()
            };
            assert_eq!(err, want, "{status} {comment}");
            assert_eq!(seen.lock().unwrap().len(), 1, "{status}: one request");
        }
    }
}
