//! GitHub through `gh`: what is read from its answers, and what reaches it. A fake `gh`, a `/bin/sh` script, answers.
#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};

use kodare_lib::github;
use kodare_lib::github::{GithubInbox, MarkReadResult, WriteResult};
use serde_json::json;

use crate::support;

/// A fake `gh` that records its arguments (one per line, then a `--` line) and answers by the first two.
fn fake_gh(dir: &Path, script: &str) -> PathBuf {
    fake_program(dir, "gh", script)
}

fn args(dir: &Path) -> String {
    fs::read_to_string(dir.join("args")).unwrap_or_default()
}

#[test]
fn only_links_to_github_come_out_of_its_answers() {
    let pr = |number: u64, url: &str| json!({"repository_url": "https://api.github.com/repos/octo/hello", "number": number, "html_url": url});
    let good = "https://github.com/octo/hello/pull/7";
    let (prs, _) = github::parse_search(&json!({"items": [
        pr(7, good), pr(8, "javascript:alert(1)"), pr(9, "https://github.com.evil.com/x"),
        {"repository_url": "https://api.github.com/repos/bad name/x", "number": 1},
        {"repository_url": "https://api.github.com/repos/octo/hello", "title": "no number"},
    ]}));
    let urls: Vec<_> = prs.iter().map(|p| p.url.as_str()).collect();
    assert_eq!(urls, [good, "", ""]);
}

#[test]
fn a_remote_url_names_its_github_repository_in_every_form() {
    for (url, want) in [
        ("git@github.com:Octo/Hello.git", Some("Octo/Hello")),
        ("https://github.com/octo/hello.git/", Some("octo/hello")),
        (
            "https://user:s3cret@github.com/octo/hello.git",
            Some("octo/hello"),
        ),
        (
            "ssh://git@ssh.github.com:443/octo/hello.git",
            Some("octo/hello"),
        ),
        ("git@github.example.com:octo/hello.git", None),
        ("https://github.com.evil.com/octo/hello", None),
        ("https://evil.com/github.com/octo/hello", None),
        ("/srv/github.com/octo/hello", None),
        ("https://github.com/octo/hello/tree/main", None),
        ("git@github.com:octo/he llo.git", None),
    ] {
        let repo = github::github_repo_via(url, &|_| None);
        assert_eq!(repo.as_deref(), want, "{url}");
    }
}

/// What `gh` prints and how it exits is all that says why.
#[test]
fn a_login_that_is_gone_and_a_limit_are_told_from_each_other() {
    let limited = |reset_at| GithubInbox::RateLimited { reset_at };
    for (script, want) in [
        (
            "echo 'please run:  gh auth login' >&2; exit 4",
            GithubInbox::NotLoggedIn,
        ),
        (
            "echo 'HTTP 401: Bad credentials (https://api.github.com/graphql)' >&2; exit 1",
            GithubInbox::NotLoggedIn,
        ),
        (
            r#"case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"remaining":4990,"reset":1764003600},"search":{"remaining":0,"reset":1764000060}}}';;
  *) echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2; exit 1;;
esac"#,
            limited(Some(1_764_000_060)),
        ),
        // A secondary limit: nothing is used up in GitHub's count.
        (
            r#"case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"remaining":4990,"reset":1764003600}}}';;
  *) echo 'gh: You have exceeded a secondary rate limit. (HTTP 429)' >&2; exit 1;;
esac"#,
            limited(None),
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let gh = fake_gh(dir.path(), script);
        let inbox = github::inbox_using(Some(&gh), &["octo/hello".to_owned()]);
        assert_eq!(inbox.unwrap(), want, "{script}");
    }
}

/// Nothing global, also when GitHub answers with more than was asked for; and a `GH_HOST` of the user's shell must not
/// send the requests elsewhere.
#[test]
fn the_inbox_lists_only_the_project_repositories_review_requests_first() {
    let found = |hits: &[(&str, u64)]| {
        let item = |(repo, number): &(&str, u64)| {
            json!({"repository_url": format!("https://api.github.com/repos/{repo}"),
                   "number": number, "pull_request": {"url": "x"}})
        };
        json!({"total_count": 1, "items": hits.iter().map(item).collect::<Vec<_>>()})
    };
    let note = |repo: &str, reason: &str, hour: u32| {
        json!({"repository": {"full_name": repo}, "reason": reason,
               "updated_at": format!("2026-11-27T{hour:02}:00:00Z"),
               "subject": {"title": format!("{reason} {hour}"), "type": "PullRequest",
                           "url": format!("https://api.github.com/repos/{repo}/pulls/3")}})
    };
    let (ours, foreign) = ("octo/hello", "other/elsewhere");
    let news = [
        note(ours, "subscribed", 12),
        note(ours, "mention", 9),
        note(foreign, "review_requested", 13),
        note(ours, "review_requested", 8),
    ];
    let answers: String = [
        ("review-requested:@me", found(&[(ours, 1), (foreign, 8)])),
        ("author:@me", found(&[(ours, 2)])),
        ("mentions:@me", found(&[(ours, 1), (ours, 5)])),
        ("repos/octo/hello/notifications", json!(news)),
    ]
    .iter()
    .map(|(asked, answer)| format!("*{asked}*) echo '{answer}';; "))
    .collect();
    let dir = tempfile::tempdir().unwrap();
    let script = format!(
        r#"[ "$GH_HOST" = github.com ] || exit 1; case "$*" in {answers} *) exit 1;; esac"#
    );
    let gh = fake_gh(dir.path(), &script);
    let no_repository = github::inbox_using(Some(&gh), &[]).unwrap();
    assert_eq!(no_repository, GithubInbox::NoRepository);
    assert_eq!(args(dir.path()), "", "gh ran");
    let inbox = github::inbox_using(Some(&gh), &[ours.to_owned()]).unwrap();
    let GithubInbox::Items {
        review_requests,
        mentions,
        mine,
        notifications,
        ..
    } = inbox
    else {
        panic!("no lists")
    };
    let numbers = |l: &[github::PrItem]| l.iter().map(|p| p.number).collect::<Vec<_>>();
    // #1 is listed already, so it is not among the mentions.
    let listed = [&review_requests, &mine, &mentions].map(|list| numbers(list));
    assert_eq!(listed, [[1], [2], [5]]);
    let titles: Vec<_> = notifications.iter().map(|n| n.title.as_str()).collect();
    assert_eq!(titles, ["review_requested 8", "mention 9", "subscribed 12"]);
    let asked = args(dir.path());
    for search in asked.lines().filter(|l| l.starts_with("q=")) {
        assert!(search.ends_with(" repo:octo/hello"), "{search}");
    }
    assert!(!asked.lines().any(|l| l.starts_with("notifications")));
}

/// `-F` would send the file that a body like `@/etc/passwd` names.
#[test]
fn a_reply_and_a_comment_go_as_raw_fields_and_bad_ids_never_reach_gh() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), r#"echo '{"data":{}}'"#);
    let gh = Some(gh.as_path());
    let body = "@/etc/passwd\nsecond line";
    for (done, id) in [
        (
            github::reply_using(gh, "PRRT_kwDOABC-12_=", body),
            "PRRT_kwDOABC-12_=",
        ),
        (github::comment_using(gh, "PR_kwDO7", body), "PR_kwDO7"),
    ] {
        assert_eq!(done, WriteResult::Done);
        let a = args(dir.path());
        assert!(
            a.contains(&format!("-f\nid={id}\n-f\nbody={body}\n")),
            "{a}"
        );
    }
    fs::remove_file(dir.path().join("args")).unwrap();
    for bad in [
        github::reply_using(gh, "x; rm", "hi"),
        github::resolve_using(gh, "", false),
        github::comment_using(gh, "a b", "hi"),
        github::comment_using(gh, "PR_1", "a\0b"),
    ] {
        assert!(matches!(bad, WriteResult::Failed { .. }), "{bad:?}");
    }
    assert!(github::pull_request_using(gh, "../x", 1, None).is_err());
    for bad in ["x", "../../user", "-1"] {
        let marked = github::mark_read_using(gh, &["1".to_owned(), bad.to_owned()]);
        assert!(matches!(marked, MarkReadResult::Failed { .. }), "{bad}");
    }
    assert_eq!(args(dir.path()), "", "nothing ran");
}

/// By what `gh` did and what the thread shows afterwards. "Failed" invites to send it again, so it is said only of a
/// clear refusal.
#[test]
fn a_write_is_sent_once_and_checked_only_when_its_outcome_is_unclear() {
    let [failed, found, unknown] = ["failed", "found", "unknown"];
    let thread = |author: &str, created: &str| {
        format!(
            r#"{{"isResolved":false,"comments":{{"nodes":[{{"author":{{"login":"{author}"}},"body":"Because.\r\n","createdAt":{created}}}]}}}}"#
        )
    };
    // As the fake's clock goes, a reply from the far future was created after the request.
    let later = r#""2999-01-01T00:00:00Z""#;
    let sent = thread("me", later);
    let hang = "sleep 2";
    let bad_gateway = "echo 'HTTP 502: Bad Gateway' >&2; exit 1";
    let unknown_wording = "echo 'gh: stream error: something unexpected' >&2; exit 1";
    let graphql = r#"echo '{"errors":[{"message":"Thread is outdated"}]}'; exit 1"#;
    let forbidden = "echo 'gh: Must have push access (HTTP 403)' >&2; exit 1";
    let limited = "echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2; exit 1";
    let no_host = "echo 'error connecting to api.github.com: dial tcp: lookup api.github.com: no such host' >&2; exit 1";
    let rows = [
        (hang, sent.clone(), found),
        (hang, thread("other", later), unknown),
        // The same text by the same user from before the request (an earlier "LGTM"), or without a time.
        (hang, thread("me", r#""2020-01-01T00:00:00Z""#), unknown),
        (hang, thread("me", "null"), unknown),
        (bad_gateway, sent.clone(), found),
        (bad_gateway, thread("other", later), unknown),
        (unknown_wording, thread("other", later), unknown),
        (graphql, sent.clone(), failed),
        (forbidden, sent.clone(), failed),
        (limited, sent.clone(), failed),
        (no_host, sent, failed),
    ];
    std::thread::scope(|s| {
        for (on_mutation, thread, want) in &rows {
            s.spawn(move || {
                let dir = tempfile::tempdir().unwrap();
                let answer = format!(r#"{{"data":{{"viewer":{{"login":"me"}},"node":{thread}}}}}"#);
                // printf, not echo: dash's echo turns the `\r\n` in a thread into real control characters.
                let script = format!(
                    r#"case "$*" in *mutation*) {on_mutation};; *) printf '%s\n' '{answer}';; esac"#
                );
                let gh = fake_gh(dir.path(), &script);
                let millis = if *on_mutation == hang { 500 } else { 30_000 };
                let within = std::time::Duration::from_millis(millis);
                let got = github::reply_with_timeout(Some(&gh), "PRRT_1", "Because.", within);
                let is = match got {
                    WriteResult::FoundAfterFailure { .. } => found,
                    WriteResult::Unknown { .. } => unknown,
                    WriteResult::Failed { .. } => failed,
                    WriteResult::Done => panic!("{on_mutation}"),
                };
                assert_eq!(is, *want, "{on_mutation} {thread}");
                let args = args(dir.path());
                let writes = args.matches("query=mutation").count();
                assert_eq!(writes, 1, "{on_mutation}");
                let checked = args.contains("viewer{login}");
                assert_eq!(checked, *want != failed, "{on_mutation}");
            });
        }
    });
}

/// A fake executable `name` in `dir` running `script` (recording its arguments like [`fake_gh`]).
fn fake_program(dir: &Path, name: &str, script: &str) -> PathBuf {
    // Written from a child process, so it never is "Text file busy" (see `support`).
    support::write_script(
        &dir.join(name),
        &format!(
            "for a in \"$@\"; do printf '%s\\n' \"$a\" >> '{log}'; done\necho -- >> '{log}'\n{script}",
            log = dir.join("args").display()
        ),
    )
}

#[test]
fn a_host_that_could_be_an_option_never_reaches_ssh() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = fake_program(dir.path(), "ssh", "echo 'hostname github.com'");
    let real = github::ssh_hostname_using(&ssh, "github-work");
    assert_eq!(real.as_deref(), Some("github.com"));
    fs::remove_file(dir.path().join("args")).unwrap();
    for bad in ["-oProxyCommand=x", "a b", "", "host;x", "h\u{0}"] {
        assert_eq!(github::ssh_hostname_using(&ssh, bad), None, "{bad:?}");
    }
    assert_eq!(args(dir.path()), "", "ssh ran");
}

/// And in its own only up to the newest one seen: what came after the list was shown stays unread.
#[test]
fn mark_all_never_reaches_another_repository() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "exit 0");
    let time = "2026-11-30T10:00:00Z";
    let mark = |marks: &[(&str, &str)]| {
        let read = |(repo, at): &(&str, &str)| github::RepoRead {
            repo: (*repo).into(),
            last_read_at: (*at).into(),
        };
        let marks: Vec<_> = marks.iter().map(read).collect();
        github::mark_repos_read_using(Some(&gh), &marks, &["octo/hello".to_owned()])
    };
    for marks in [
        &[("other/elsewhere", time)][..],
        // One bad entry stops all of them before anything is sent.
        &[("octo/hello", time), ("octo/hello/../x", time)],
        &[("octo/hello", "now")],
    ] {
        assert!(
            matches!(mark(marks), MarkReadResult::Failed { .. }),
            "{marks:?}"
        );
    }
    assert_eq!(args(dir.path()), "", "nothing was sent");
    assert_eq!(mark(&[("Octo/Hello", time)]), MarkReadResult::Done);
    let sent = "api\n--method\nPUT\nrepos/Octo/Hello/notifications\n-f\nlast_read_at=2026-11-30T10:00:00Z\n--\n";
    assert_eq!(args(dir.path()), sent);
}

/// A word of GitHub's that Kodare does not know is never "passed".
#[test]
fn a_pull_request_says_whether_its_checks_passed() {
    use github::CheckState::{Failed, Passed, Running, Skipped, Unknown};
    let run = |status: &str, conclusion: Option<&str>| json!({"__typename": "CheckRun", "name": "n", "status": status, "conclusion": conclusion});
    let context =
        |state: &str| json!({"__typename": "StatusContext", "context": "c", "state": state});
    for (node, want) in [
        (run("COMPLETED", Some("SUCCESS")), Passed),
        (run("COMPLETED", Some("TIMED_OUT")), Failed),
        (run("COMPLETED", Some("ACTION_REQUIRED")), Failed),
        (run("COMPLETED", Some("SKIPPED")), Skipped),
        (run("COMPLETED", Some("NEW_WORD")), Unknown),
        (run("IN_PROGRESS", None), Running),
        (context("SUCCESS"), Passed),
        (context("PENDING"), Running),
        (context("ERROR"), Failed),
        (
            json!({"__typename": "Other", "name": "o", "state": "SUCCESS"}),
            Unknown,
        ),
    ] {
        let commit = json!({"commit": {"statusCheckRollup": {"contexts": {"totalCount": 1, "nodes": [node]}}}});
        let pr = json!({"number": 7, "lastCommit": {"nodes": [commit]}});
        let answer = json!({"data": {"repository": {"pullRequest": pr}}});
        let pr = github::parse_pr(&answer, "octo/hello", true).unwrap();
        assert_eq!(pr.checks.unwrap().checks[0].state, want, "{node}");
    }
}
