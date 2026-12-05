//! T-CHG-13 — GitHub through `gh` (D-098): parsing, checks on what reaches `gh`, and a fake `gh` for the runs.

use std::path::Path;
#[cfg(unix)] // used by the fake-program tests only
use std::{fs, path::PathBuf};

use kodare_lib::github;
#[cfg(unix)] // used by the fake-program tests only
use kodare_lib::github::{GithubInbox, MarkReadResult, PullRequestResult, WriteResult};
use serde_json::json;

mod support;

/// A fake `gh` that records its arguments (one per line, then a `--` line) and answers by the first two.
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn fake_gh(dir: &Path, script: &str) -> PathBuf {
    fake_program(dir, "gh", script)
}

/// Runs `f` again while the fake script is "Text file busy": another test thread forked while it was being written and
/// its child still holds the write handle until it execs (ETXTBSY, a race of tests only — Kodare never writes `gh`).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn settled<T, E: std::fmt::Debug>(f: impl Fn() -> Result<T, E>) -> Result<T, E> {
    for _ in 0..50 {
        match f() {
            Err(e) if format!("{e:?}").contains("busy") => {
                std::thread::sleep(std::time::Duration::from_millis(20))
            }
            other => return other,
        }
    }
    f()
}

/// A write with the fake `gh`, again while the script is busy (see [`settled`]).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn write(f: impl Fn() -> WriteResult) -> WriteResult {
    settled(|| match f() {
        WriteResult::Failed { message } if message.contains("busy") => Err(message),
        other => Ok(other),
    })
    .unwrap()
}

/// The mutations `gh` was run with (the writes sent).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn mutations(dir: &Path) -> usize {
    args(dir).matches("query=mutation").count()
}

#[cfg(unix)] // used by the fake-program tests only (Unix)
fn args(dir: &Path) -> String {
    fs::read_to_string(dir.join("args")).unwrap_or_default()
}

#[test]
fn repository_names_and_node_ids_are_checked() {
    for ok in ["octo/hello", "a-b/c.d_e", "O/N"] {
        assert!(github::valid_repo(ok), "{ok}");
    }
    for bad in [
        "octo", "/x", "x/", "a/b/c", "-a/b", "a/..", "a b/c", "a/b;rm", "../x",
    ] {
        assert!(!github::valid_repo(bad), "{bad}");
    }
    assert!(github::valid_node_id("PRRT_kwDOABC-12_="));
    assert!(!github::valid_node_id("a b"));
    assert!(!github::valid_node_id(""));
    assert!(github::valid_reply("thanks").is_ok());
    assert!(github::valid_reply("  ").is_err());
    assert!(github::valid_reply("a\0b").is_err());
}

#[test]
fn lists_and_notifications_are_parsed_defensively() {
    let (prs, total) = github::parse_search(&json!({"total_count": 3, "items": [
        {"repository_url": "https://api.github.com/repos/octo/hello", "number": 7, "title": "Fix",
         "html_url": "https://github.com/octo/hello/pull/7", "user": {"login": "ann"}, "draft": true,
         "updated_at": "2026-11-27T10:00:00Z", "pull_request": {"url": "x"}},
        {"repository_url": "https://api.github.com/repos/bad name/x", "number": 1},
        {"repository_url": "https://api.github.com/repos/octo/hello", "title": "no number"},
        {"repository_url": "https://api.github.com/repos/octo/x", "number": 2, "html_url": "javascript:alert(1)"}
    ]}));
    assert_eq!(total, 4, "never fewer than the items given");
    assert_eq!(prs.len(), 2);
    assert_eq!(prs[0].author, "ann");
    assert!(prs[0].draft);
    assert!(prs[0].pull_request);
    assert!(!prs[1].pull_request, "an issue");
    assert_eq!(prs[1].url, "", "only github.com links");

    let n = github::parse_notifications(&json!([
        {"repository": {"full_name": "octo/hello"}, "reason": "review_requested", "updated_at": "t",
         "subject": {"title": "Fix", "type": "PullRequest", "url": "https://api.github.com/repos/octo/hello/pulls/7"}},
        {"repository": {"full_name": "octo/hello"}, "reason": "mention",
         "subject": {"title": "Bug", "type": "Issue", "url": "https://api.github.com/repos/octo/hello/issues/3"}},
        {"repository": {"full_name": "octo/hello"}, "reason": "subscribed",
         "subject": {"title": "v1", "type": "Release", "url": "https://api.github.com/repos/octo/hello/releases/9"}}
    ]));
    assert_eq!(n[0].pr_number, Some(7));
    assert_eq!(
        n[0].url.as_deref(),
        Some("https://github.com/octo/hello/pull/7")
    );
    assert_eq!(n[1].pr_number, None);
    assert_eq!(
        n[1].url.as_deref(),
        Some("https://github.com/octo/hello/issues/3")
    );
    assert_eq!(n[2].url.as_deref(), Some("https://github.com/octo/hello"));
}

#[test]
fn a_pull_request_with_reviews_comments_and_threads() {
    let v = json!({"data": {"repository": {"pullRequest": {
        "number": 7, "title": "Fix", "body": "Body", "url": "https://github.com/octo/hello/pull/7", "state": "OPEN",
        "isDraft": false, "author": {"login": "ann"}, "headRefName": "fix", "baseRefName": "main",
        "reviews": {"nodes": [{"author": {"login": "bo"}, "state": "CHANGES_REQUESTED", "body": "Hm", "submittedAt": "t"}]},
        "comments": {"nodes": [{"author": {"login": "cy"}, "body": "Nice", "createdAt": "t"}]},
        "reviewThreads": {"nodes": [
            {"id": "PRRT_1", "isResolved": false, "isOutdated": false, "path": "src/a.rs", "line": null, "originalLine": 12,
             "comments": {"nodes": [{"author": {"login": "bo"}, "body": "Why?", "createdAt": "t", "diffHunk": "@@ -1 +1 @@\n-a\n+b"}]}},
            {"id": "bad id", "comments": {"nodes": []}}
        ]}
    }}}});
    let pr = github::parse_pr(&v, "octo/hello", true).unwrap();
    assert_eq!(pr.reviews[0].state, "CHANGES_REQUESTED");
    assert_eq!(pr.comments[0].author, "cy");
    assert_eq!(pr.threads.len(), 1);
    assert_eq!(pr.threads[0].line, Some(12));
    assert!(pr.threads[0].diff_hunk.starts_with("@@"));
    assert_eq!(pr.clone_url, "https://github.com/octo/hello.git");
    assert!(pr.in_project);
    assert!(github::parse_pr(
        &json!({"data": {"repository": {"pullRequest": null}}}),
        "o/r",
        false
    )
    .is_none());
}

#[test]
fn remotes_match_in_https_and_ssh_forms() {
    let urls = |u: &[&str]| u.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert!(github::remote_matches(
        &urls(&["git@github.com:Octo/Hello.git"]),
        "octo/hello"
    ));
    assert!(github::remote_matches(
        &urls(&["https://github.com/octo/hello"]),
        "octo/hello"
    ));
    assert!(github::remote_matches(
        &urls(&["ssh://git@github.com/octo/hello.git"]),
        "octo/hello"
    ));
    assert!(!github::remote_matches(
        &urls(&["https://github.com/octo/hello-world"]),
        "octo/hello"
    ));
    assert!(!github::remote_matches(
        &urls(&["https://gitlab.com/octo/hello"]),
        "octo/hello"
    ));
}

#[test]
fn a_remote_url_names_its_github_repository_in_every_form() {
    for (url, want) in [
        ("git@github.com:Octo/Hello.git", Some("Octo/Hello")),
        ("github.com:octo/hello", Some("octo/hello")),
        ("https://github.com/octo/hello", Some("octo/hello")),
        ("https://github.com/octo/hello.git/", Some("octo/hello")),
        ("http://GitHub.com/octo/hello", Some("octo/hello")),
        (
            "https://user:s3cret@github.com/octo/hello.git",
            Some("octo/hello"),
        ),
        ("ssh://git@github.com/octo/hello.git", Some("octo/hello")),
        (
            "ssh://git@ssh.github.com:443/octo/hello.git",
            Some("octo/hello"),
        ),
        ("git://github.com/octo/hello.git", Some("octo/hello")),
        ("  https://www.github.com/octo/hello  ", Some("octo/hello")),
        ("https://gitlab.com/octo/hello", None),
        ("git@github.example.com:octo/hello.git", None),
        ("https://github.com.evil.com/octo/hello", None),
        ("https://evil.com/github.com/octo/hello", None),
        ("file:///srv/github.com/octo/hello", None),
        ("/srv/git/hello.git", None),
        ("../hello", None),
        ("https://github.com/octo", None),
        ("https://github.com/octo/hello/tree/main", None),
        ("git@github.com:octo/he llo.git", None),
    ] {
        assert_eq!(github::github_repo_of(url).as_deref(), want, "{url}");
    }
}

#[test]
fn the_project_repositories_come_from_its_remotes_origin_first() {
    let r = |name: &str, url: &str| (name.to_owned(), url.to_owned());
    assert_eq!(
        github::project_repos(&[
            r("upstream", "https://github.com/octo/hello.git"),
            r("gitlab", "https://gitlab.com/me/hello.git"),
            r("origin", "git@github.com:me/hello.git"),
            r("mirror", "https://github.com/Octo/Hello"),
        ]),
        ["me/hello", "octo/hello"]
    );
    assert!(github::project_repos(&[r("origin", "https://gitlab.com/a/b")]).is_empty());
    let many: Vec<_> = (0..9)
        .map(|i| r(&format!("r{i}"), &format!("https://github.com/o/r{i}")))
        .collect();
    assert_eq!(github::project_repos(&many).len(), github::MAX_REPOS);

    // A real repository's remotes, read without running anything in it.
    let dir = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir.path())
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .status()
            .unwrap()
            .success();
        assert!(ok, "{args:?}");
    };
    git(&["init", "-q"]);
    git(&[
        "remote",
        "add",
        "upstream",
        "https://github.com/octo/hello.git",
    ]);
    git(&["remote", "add", "origin", "git@github.com:me/hello.git"]);
    assert_eq!(
        github::project_repos(&kodare_lib::git::remotes(dir.path())),
        ["me/hello", "octo/hello"]
    );
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn without_a_github_remote_nothing_is_asked() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "echo '[]'");
    assert_eq!(
        github::inbox_using(Some(&gh), &[]).unwrap(),
        GithubInbox::NoRepository
    );
    assert_eq!(
        github::inbox_using(Some(&gh), &["not a repo".to_owned()]).unwrap(),
        GithubInbox::NoRepository
    );
    assert_eq!(
        github::inbox_using(None, &[]).unwrap(),
        GithubInbox::NoRepository
    );
    assert_eq!(args(dir.path()), "", "gh never ran: no global feed");
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn without_gh_or_a_login_the_widget_says_so() {
    let repos = ["octo/hello".to_owned()];
    assert_eq!(
        github::inbox_using(None, &repos).unwrap(),
        GithubInbox::GhMissing
    );
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        "echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4",
    );
    assert_eq!(
        settled(|| github::inbox_using(Some(&gh), &repos)).unwrap(),
        GithubInbox::NotLoggedIn
    );
    assert_eq!(
        settled(|| github::pull_request_using(Some(&gh), "octo/hello", 7, None)).unwrap(),
        PullRequestResult::NotLoggedIn
    );
}

/// A search hit in the REST form (`pr`: a pull request, else an issue).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn hit(repo: &str, number: u64, pr: bool) -> serde_json::Value {
    let mut v = json!({
        "repository_url": format!("https://api.github.com/repos/{repo}"),
        "number": number,
        "title": format!("T{number}"),
        "html_url": format!("https://github.com/{repo}/pull/{number}"),
        "user": {"login": "ann"},
        "updated_at": "2026-11-27T10:00:00Z"
    });
    if pr {
        v["pull_request"] = json!({"url": "x"});
    }
    v
}

#[cfg(unix)] // used by the fake-program tests only (Unix)
fn note(repo: &str, reason: &str, updated: &str, title: &str) -> serde_json::Value {
    json!({"repository": {"full_name": repo}, "reason": reason, "updated_at": updated,
           "subject": {"title": title, "type": "PullRequest",
                       "url": format!("https://api.github.com/repos/{repo}/pulls/3")}})
}

/// AC-M11-13: only the project's repositories, review requests and mentions first, nothing global.
#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn the_inbox_lists_only_the_project_repositories_review_requests_first() {
    let dir = tempfile::tempdir().unwrap();
    let answers = dir.path().join("answers");
    fs::create_dir(&answers).unwrap();
    let put = |name: &str, v: serde_json::Value| {
        fs::write(answers.join(name), v.to_string()).unwrap();
    };
    put(
        "review",
        json!({"total_count": 120, "items": [hit("octo/hello", 1, true), hit("other/elsewhere", 8, true)]}),
    );
    put(
        "mine",
        json!({"total_count": 1, "items": [hit("octo/fork", 2, true)]}),
    );
    put(
        "mentions",
        json!({"total_count": 3, "items": [hit("octo/hello", 1, true), hit("octo/hello", 5, false), hit("octo/hello", 6, true)]}),
    );
    put(
        "hello",
        json!([
            note("octo/hello", "subscribed", "2026-11-27T12:00:00Z", "later"),
            note("octo/hello", "mention", "2026-11-27T09:00:00Z", "mentioned"),
            note(
                "other/elsewhere",
                "review_requested",
                "2026-11-27T13:00:00Z",
                "foreign"
            ),
            note(
                "octo/hello",
                "review_requested",
                "2026-11-27T08:00:00Z",
                "review me"
            )
        ]),
    );
    put("fork", json!([]));
    let gh = fake_gh(
        dir.path(),
        &format!(
            r#"a="{a}"; case "$*" in *review-requested:@me*) cat "$a/review";; *author:@me*) cat "$a/mine";; *mentions:@me*) cat "$a/mentions";; *repos/octo/hello/notifications*) cat "$a/hello";; *repos/octo/fork/notifications*) cat "$a/fork";; *) echo unexpected >&2; exit 1;; esac"#,
            a = answers.display()
        ),
    );
    let repos = ["octo/hello".to_owned(), "octo/fork".to_owned()];
    match settled(|| github::inbox_using(Some(&gh), &repos)).unwrap() {
        GithubInbox::Items {
            repos: asked,
            review_requests,
            total_review_requests,
            mentions,
            total_mentions,
            mine,
            total_mine,
            notifications,
            more_notifications,
        } => {
            assert_eq!(asked, repos);
            let numbers = |l: &[github::PrItem]| l.iter().map(|p| p.number).collect::<Vec<_>>();
            assert_eq!(
                numbers(&review_requests),
                [1],
                "nothing from other repositories"
            );
            assert_eq!(total_review_requests, 120, "showing 1 of 120");
            assert_eq!(numbers(&mine), [2]);
            assert_eq!(total_mine, 1);
            assert_eq!(
                numbers(&mentions),
                [5, 6],
                "#1 is listed as a review request already"
            );
            assert_eq!(total_mentions, 2);
            assert!(!mentions[0].pull_request && mentions[1].pull_request);
            let titles: Vec<_> = notifications.iter().map(|n| n.title.as_str()).collect();
            assert_eq!(titles, ["review me", "mentioned", "later"]);
            assert!(!more_notifications);
        }
        other => panic!("{other:?}"),
    }
    let a = args(dir.path());
    assert!(
        a.contains("api\n--method\nGET\nsearch/issues\n-f\nq=is:open is:pr review-requested:@me repo:octo/hello repo:octo/fork\n"),
        "{a}"
    );
    assert!(
        a.contains("q=is:open is:pr author:@me repo:octo/hello repo:octo/fork\n"),
        "{a}"
    );
    assert!(
        a.contains("q=is:open mentions:@me repo:octo/hello repo:octo/fork\n"),
        "{a}"
    );
    assert!(a.contains("per_page=50\n"), "{a}");
    assert!(
        a.contains("repos/octo/hello/notifications?per_page=50\n"),
        "{a}"
    );
    assert!(
        !a.lines().any(|l| l.starts_with("notifications")),
        "no global notifications: {a}"
    );
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_full_page_of_notifications_says_there_may_be_more() {
    let dir = tempfile::tempdir().unwrap();
    let page: Vec<_> = (0..50)
        .map(|i| {
            note(
                "octo/hello",
                "comment",
                &format!("2026-11-27T10:{i:02}:00Z"),
                "n",
            )
        })
        .collect();
    fs::write(
        dir.path().join("page"),
        serde_json::Value::from(page).to_string(),
    )
    .unwrap();
    let gh = fake_gh(
        dir.path(),
        &format!(
            r#"case "$*" in *search/issues*) echo '{{"total_count":0,"items":[]}}';; *) cat "{}";; esac"#,
            dir.path().join("page").display()
        ),
    );
    match settled(|| github::inbox_using(Some(&gh), &["octo/hello".to_owned()])).unwrap() {
        GithubInbox::Items {
            notifications,
            more_notifications,
            ..
        } => {
            assert_eq!(notifications.len(), 50);
            assert!(more_notifications);
            assert_eq!(
                notifications[0].updated_at, "2026-11-27T10:49:00Z",
                "newest first"
            );
        }
        other => panic!("{other:?}"),
    }
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_reply_goes_as_a_raw_field_and_bad_ids_never_reach_gh() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), r#"echo '{"data":{}}'"#);
    assert_eq!(
        write(|| github::reply_using(Some(&gh), "PRRT_1", "@/etc/passwd\nsecond line")),
        WriteResult::Done
    );
    let a = args(dir.path());
    assert!(
        a.contains("-f\nid=PRRT_1\n-f\nbody=@/etc/passwd\nsecond line\n"),
        "{a}"
    );
    assert!(!a.contains("-F\nbody"), "{a}");
    assert_eq!(
        write(|| github::resolve_using(Some(&gh), "PRRT_1", true)),
        WriteResult::Done
    );
    assert!(args(dir.path()).contains("resolveReviewThread"));
    fs::remove_file(dir.path().join("args")).unwrap();
    assert!(matches!(
        github::reply_using(Some(&gh), "x; rm", "hi"),
        WriteResult::Failed { .. }
    ));
    assert!(matches!(
        github::resolve_using(Some(&gh), "", false),
        WriteResult::Failed { .. }
    ));
    assert!(github::pull_request_using(Some(&gh), "../x", 1, None).is_err());
    assert_eq!(args(dir.path()), "", "nothing ran");
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_graphql_error_on_a_mutation_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"echo '{"errors":[{"message":"Resource not accessible"}]}'"#,
    );
    assert_eq!(
        write(|| github::resolve_using(Some(&gh), "PRRT_1", true)),
        WriteResult::Failed {
            message: "Resource not accessible".into()
        }
    );
    assert_eq!(mutations(dir.path()), 1, "a refusal is not sent again");
}

// --- T-SAFE-04: one write, and a check of the thread when the outcome is unclear ---

/// A fake `gh` whose mutation does `on_mutation` and whose thread query answers `thread` (the viewer is `me`).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn unclear_gh(dir: &Path, on_mutation: &str, thread: &str) -> PathBuf {
    fake_gh(
        dir,
        &format!(
            // printf, not echo: dash's echo (Ubuntu's /bin/sh, the CI runners) turns the `\r\n` in a thread into
            // real control characters, which is not JSON.
            "case \"$*\" in *mutation*) {on_mutation} ;; *) printf '%s\\n' '{{\"data\":{{\"viewer\":{{\"login\":\"me\"}},\"node\":{thread}}}}}' ;; esac"
        ),
    )
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_reply_that_timed_out_is_looked_for_and_never_sent_twice() {
    // A reply created now (in the far future, as the fake's clock goes) is the one sent.
    let found = r#"{"isResolved":false,"comments":{"nodes":[{"author":{"login":"me"},"body":"Because.\r\n","createdAt":"2999-01-01T00:00:00Z"}]}}"#;
    let missing = r#"{"isResolved":false,"comments":{"nodes":[{"author":{"login":"other"},"body":"Because."}]}}"#;
    let short = std::time::Duration::from_secs(1);
    for (thread, found_it) in [(found, true), (missing, false)] {
        let dir = tempfile::tempdir().unwrap();
        let gh = unclear_gh(dir.path(), "sleep 5", thread);
        let r = write(|| github::reply_with_timeout(Some(&gh), "PRRT_1", "Because.", short));
        match (found_it, &r) {
            (true, WriteResult::FoundAfterFailure { .. })
            | (false, WriteResult::Unknown { .. }) => {}
            _ => panic!("{r:?}"),
        }
        assert_eq!(mutations(dir.path()), 1, "one write only");
        assert!(
            args(dir.path()).contains("viewer{login}"),
            "the thread was read again"
        );
    }
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_server_error_on_a_write_is_unclear_and_a_refusal_is_not() {
    let dir = tempfile::tempdir().unwrap();
    let gh = unclear_gh(
        dir.path(),
        "echo 'HTTP 502: Bad Gateway' >&2; exit 1",
        r#"{"isResolved":true,"comments":{"nodes":[]}}"#,
    );
    // Resolved after all: the check sees it.
    assert!(matches!(
        write(|| github::resolve_using(Some(&gh), "PRRT_1", true)),
        WriteResult::FoundAfterFailure { .. }
    ));
    // The reply is not in the thread: unknown, not "failed" (the user is told to check first).
    assert!(matches!(
        write(|| github::reply_using(Some(&gh), "PRRT_1", "Yes")),
        WriteResult::Unknown { .. }
    ));
    assert_eq!(mutations(dir.path()), 2);

    let dir = tempfile::tempdir().unwrap();
    let gh = unclear_gh(
        dir.path(),
        "echo 'gh: Must have push access (HTTP 403)' >&2; exit 1",
        "null",
    );
    assert!(matches!(
        write(|| github::reply_using(Some(&gh), "PRRT_1", "Yes")),
        WriteResult::Failed { .. }
    ));
    assert!(
        !args(dir.path()).contains("viewer{login}"),
        "a refusal needs no check"
    );
}

#[test]
fn a_pull_request_says_how_many_items_github_has() {
    let nodes = |n: usize| -> Vec<serde_json::Value> {
        (0..n)
            .map(|i| json!({"author": {"login": "a"}, "body": format!("c{i}"), "createdAt": "t"}))
            .collect()
    };
    let v = json!({"data": {"repository": {"pullRequest": {
        "number": 7,
        "reviews": {"totalCount": 1, "pageInfo": {"hasNextPage": false}, "nodes": [{"state": "APPROVED"}]},
        "comments": {"totalCount": 240, "pageInfo": {"hasNextPage": true}, "nodes": nodes(100)},
        "reviewThreads": {"pageInfo": {"hasNextPage": true}, "nodes": [
            {"id": "PRRT_1", "path": "a", "comments": {"totalCount": 130, "pageInfo": {"hasNextPage": true}, "nodes": nodes(100)}}
        ]}
    }}}});
    let pr = github::parse_pr(&v, "o/r", false).unwrap();
    assert_eq!((pr.reviews.len(), pr.total_reviews), (1, 1));
    assert_eq!((pr.comments.len(), pr.total_comments), (100, 240));
    // No count but a next page: at least one more than shown.
    assert_eq!((pr.threads.len(), pr.total_threads), (1, 2));
    assert_eq!(
        (pr.threads[0].comments.len(), pr.threads[0].total_comments),
        (100, 130)
    );
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn the_pull_request_query_asks_for_totals_and_next_pages() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"echo '{"data":{"repository":{"pullRequest":null}}}'"#,
    );
    let _ = settled(|| github::pull_request_using(Some(&gh), "o/r", 7, None));
    let a = args(dir.path());
    for list in ["reviews", "comments", "reviewThreads"] {
        assert!(
            a.contains(&format!(
                "{list}(first:100){{totalCount pageInfo{{hasNextPage}}"
            )),
            "{list}: {a}"
        );
    }
}

// --- T-SAFE-06 ---

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn an_older_identical_reply_does_not_count_as_found() {
    // RV-06: the same text by the same user from before the request (an earlier "LGTM") is not this reply; nor is one
    // without a readable time.
    let short = std::time::Duration::from_secs(1);
    for created in [r#""2020-01-01T00:00:00Z""#, r#""t""#, "null"] {
        let thread = format!(
            r#"{{"isResolved":false,"comments":{{"nodes":[{{"author":{{"login":"me"}},"body":"LGTM","createdAt":{created}}}]}}}}"#
        );
        let dir = tempfile::tempdir().unwrap();
        let gh = unclear_gh(dir.path(), "sleep 5", &thread);
        let r = write(|| github::reply_with_timeout(Some(&gh), "PRRT_1", "LGTM", short));
        assert!(matches!(r, WriteResult::Unknown { .. }), "{created}: {r:?}");
        assert_eq!(mutations(dir.path()), 1);
    }
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn an_unclear_gh_failure_on_a_write_is_maybe_applied() {
    // RV-11: a wording Kodare does not know is not "failed" (which invites a second send): the thread is read again.
    let dir = tempfile::tempdir().unwrap();
    let gh = unclear_gh(
        dir.path(),
        "echo 'gh: stream error: something unexpected' >&2; exit 1",
        r#"{"isResolved":true,"comments":{"nodes":[]}}"#,
    );
    assert!(matches!(
        write(|| github::resolve_using(Some(&gh), "PRRT_1", true)),
        WriteResult::FoundAfterFailure { .. }
    ));
    assert!(matches!(
        write(|| github::reply_using(Some(&gh), "PRRT_1", "Yes")),
        WriteResult::Unknown { .. }
    ));
    assert_eq!(mutations(dir.path()), 2);
    assert!(args(dir.path()).contains("viewer{login}"));
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn clear_refusals_on_a_write_are_failed_without_a_check() {
    // GraphQL errors printed by a `gh` that exits 1, a 422 validation, a 401, a host not found: nothing was done.
    for on_mutation in [
        r#"echo '{"data":null,"errors":[{"message":"Could not resolve to a node with the global id"}]}'; echo 'gh: Could not resolve' >&2; exit 1"#,
        "echo 'gh: Validation Failed (HTTP 422)' >&2; exit 1",
        "echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1",
        "echo 'error connecting to api.github.com: dial tcp: lookup api.github.com: no such host' >&2; exit 1",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let gh = unclear_gh(dir.path(), on_mutation, "null");
        let r = write(|| github::reply_using(Some(&gh), "PRRT_1", "Yes"));
        assert!(matches!(r, WriteResult::Failed { .. }), "{on_mutation}: {r:?}");
        assert!(
            !args(dir.path()).contains("viewer{login}"),
            "{on_mutation}: a refusal needs no check"
        );
        assert_eq!(mutations(dir.path()), 1);
    }
    // The GraphQL error's own message is shown.
    let dir = tempfile::tempdir().unwrap();
    let gh = unclear_gh(
        dir.path(),
        r#"echo '{"errors":[{"message":"Thread is outdated"}]}'; exit 1"#,
        "null",
    );
    assert_eq!(
        write(|| github::reply_using(Some(&gh), "PRRT_1", "Yes")),
        WriteResult::Failed {
            message: "Thread is outdated".into()
        }
    );
}

// --- T-INV-37: GitHub correctness (WA-19, WA-22, BUG-05) ---

/// A fake executable `name` in `dir` running `script` (recording its arguments like [`fake_gh`]).
#[cfg(unix)] // used by the fake-program tests only (Unix)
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

/// A fresh repository in `dir` (no global or system configuration while it is set up).
fn repo_with(dir: &Path, setup: &[&[&str]]) {
    let git = |args: &[&str]| {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .status()
            .unwrap()
            .success();
        assert!(ok, "{args:?}");
    };
    git(&["init", "-q"]);
    for args in setup {
        git(args);
    }
}

#[test]
fn insteadof_rewrites_are_applied_as_git_applies_them() {
    let r: Vec<(String, String)> = [
        ("git@github.com:", "gh:"),
        ("https://github.com/", "https://mirror.example/"),
        ("https://github.com/octo/", "https://mirror.example/octo/"),
        ("unused", ""),
    ]
    .iter()
    .map(|(b, i)| (b.to_string(), i.to_string()))
    .collect();
    assert_eq!(
        kodare_lib::git::rewrite_url("gh:octo/hello", &r),
        "git@github.com:octo/hello"
    );
    assert_eq!(
        kodare_lib::git::rewrite_url("https://mirror.example/octo/hello", &r),
        "https://github.com/octo/hello",
        "the longest insteadOf wins"
    );
    assert_eq!(
        kodare_lib::git::rewrite_url("https://gitlab.com/a/b", &r),
        "https://gitlab.com/a/b",
        "an empty insteadOf matches nothing"
    );
    // `config --null --get-regexp`: `key\nvalue\0`; a name or a base may hold dots and spaces.
    let out = b"remote.origin.url\ngh:octo/hello\0url.git@github.com:.insteadof\ngh:\0remote.my fork.url\nhttps://github.com/me/hello\0";
    assert_eq!(
        kodare_lib::git::parse_remote_config(out),
        [
            ("origin".to_owned(), "git@github.com:octo/hello".to_owned()),
            (
                "my fork".to_owned(),
                "https://github.com/me/hello".to_owned()
            ),
        ]
    );
}

/// BUG-05 (1): a shorthand remote (`gh:owner/name` with `url."git@github.com:".insteadOf gh:`) names its repository.
#[test]
fn a_shorthand_remote_through_insteadof_is_a_github_repository() {
    let dir = tempfile::tempdir().unwrap();
    repo_with(
        dir.path(),
        &[
            &["config", "url.git@github.com:.insteadOf", "gh:"],
            &["remote", "add", "origin", "gh:octo/hello"],
        ],
    );
    let remotes = kodare_lib::git::remotes(dir.path());
    assert_eq!(
        remotes,
        [("origin".to_owned(), "git@github.com:octo/hello".to_owned())]
    );
    assert_eq!(github::project_repos(&remotes), ["octo/hello"]);
    assert!(github::remote_matches(
        &kodare_lib::git::remote_urls(dir.path()),
        "octo/hello"
    ));
}

/// BUG-05 (2): an SSH host alias whose `ssh -G` reports `hostname github.com` (a fake `ssh`).
#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn an_ssh_host_alias_of_github_is_resolved_with_ssh_g() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = fake_program(
        dir.path(),
        "ssh",
        r#"case "$3" in github-work) printf 'host github-work\nuser git\nhostname github.com\nport 22\n';; *) printf 'host %s\nhostname %s\n' "$3" "$3";; esac"#,
    );
    // Every host this fake knows has a name: None is only the "Text file busy" race of [`settled`].
    let lookup = |host: &str| {
        (0..50).find_map(|_| {
            let name = github::ssh_hostname_using(&ssh, host);
            if name.is_none() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            name
        })
    };
    assert_eq!(lookup("github-work").as_deref(), Some("github.com"));
    assert!(
        args(dir.path()).starts_with("-G\n--\ngithub-work\n"),
        "{}",
        args(dir.path())
    );
    let r = |name: &str, url: &str| (name.to_owned(), url.to_owned());
    let remotes = [
        r("origin", "git@github-work:octo/hello.git"),
        r("other", "ssh://git@github-work/me/tool"),
        r("lab", "git@gitlab.com:a/b.git"),
        r("web", "https://github-work/x/y"),
    ];
    assert_eq!(
        github::project_repos_via(&remotes, &lookup),
        ["octo/hello", "me/tool"],
        "only SSH addresses are aliases; another real host stays another host"
    );
    assert!(github::remote_matches_via(
        &["git@github-work:Octo/Hello".to_owned()],
        "octo/hello",
        &lookup
    ));
    assert!(
        github::project_repos(&remotes[..1]).is_empty(),
        "not resolved without ssh"
    );

    // A host that could be an option, or with odd characters, never reaches `ssh`.
    let dir = tempfile::tempdir().unwrap();
    let ssh = fake_program(dir.path(), "ssh", "echo 'hostname github.com'");
    for bad in ["-oProxyCommand=x", "a b", "", "host;x", "h\u{0}"] {
        assert!(!github::plain_host(bad), "{bad:?}");
        assert_eq!(github::ssh_hostname_using(&ssh, bad), None, "{bad:?}");
    }
    assert_eq!(args(dir.path()), "", "ssh never ran");
    assert!(github::plain_host("github-work.example_1"));
    assert_eq!(
        github::parse_ssh_hostname("host x\nhostname  \nuser git\n"),
        None
    );
}

/// WA-19 (1): no Git, no repository and a Git failure are not "no GitHub repository", and `gh` is not run for them.
#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn without_git_or_a_repository_the_widget_says_so() {
    use kodare_lib::git::{self, GitError, RemoteList};
    let not_a_repo = tempfile::tempdir().unwrap();
    assert_eq!(
        git::read_remotes_using("/nonexistent/git".as_ref(), not_a_repo.path()).unwrap(),
        RemoteList::GitMissing
    );
    if let Some(real) = git::find_git() {
        assert_eq!(
            git::read_remotes_using(real.as_os_str(), not_a_repo.path()).unwrap(),
            RemoteList::NotRepository
        );
        let repo = tempfile::tempdir().unwrap();
        repo_with(repo.path(), &[]);
        assert_eq!(
            git::read_remotes_using(real.as_os_str(), repo.path()).unwrap(),
            RemoteList::Remotes(Vec::new()),
            "a repository without remotes"
        );
    }
    // A Git too old to run is an error with its reason, not "no remotes".
    let bin = tempfile::tempdir().unwrap();
    let old = fake_program(bin.path(), "git", "echo 'git version 2.20.0'");
    let err = settled(
        || match git::read_remotes_using(old.as_os_str(), not_a_repo.path()) {
            Err(GitError(m)) if m.contains("busy") => Err(m),
            other => Ok(other),
        },
    )
    .unwrap()
    .unwrap_err();
    assert!(err.0.contains("2.25.0 or newer"), "{err}");

    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "echo '[]'");
    let none: github::SshHostname = &|_| None;
    assert_eq!(
        github::inbox_for_remotes(Ok(RemoteList::GitMissing), Some(&gh), none).unwrap(),
        GithubInbox::GitMissing
    );
    assert_eq!(
        github::inbox_for_remotes(Ok(RemoteList::NotRepository), Some(&gh), none).unwrap(),
        GithubInbox::NotRepository
    );
    assert_eq!(
        github::inbox_for_remotes(Err(GitError("git timed out".into())), Some(&gh), none).unwrap(),
        GithubInbox::GitFailed {
            message: "git timed out".into()
        }
    );
    let gitlab = vec![("origin".to_owned(), "https://gitlab.com/a/b".to_owned())];
    assert_eq!(
        github::inbox_for_remotes(Ok(RemoteList::Remotes(gitlab)), Some(&gh), none).unwrap(),
        GithubInbox::NoRepository
    );
    assert_eq!(args(dir.path()), "", "gh never ran");
}

/// WA-19 (2): an expired or revoked token (HTTP 401, "Bad credentials", exit 1) is "not logged in".
#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn an_expired_token_is_not_logged_in() {
    for script in [
        r#"echo '{"message":"Bad credentials","documentation_url":"https://docs.github.com/rest"}'; echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1"#,
        "echo 'HTTP 401: Bad credentials (https://api.github.com/graphql)' >&2; exit 1",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let gh = fake_gh(dir.path(), script);
        assert_eq!(
            settled(|| github::inbox_using(Some(&gh), &["octo/hello".to_owned()])).unwrap(),
            GithubInbox::NotLoggedIn,
            "{script}"
        );
        assert_eq!(
            settled(|| github::pull_request_using(Some(&gh), "octo/hello", 7, None)).unwrap(),
            PullRequestResult::NotLoggedIn,
            "{script}"
        );
    }
}

/// WA-19 (2): a rate limit is its own state, with the time GitHub's own count gives.
#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_rate_limit_says_until_when() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"limit":5000,"remaining":4990,"reset":1764003600},"search":{"limit":30,"remaining":0,"reset":1764000060}}}';;
  *) echo '{"message":"API rate limit exceeded for user ID 1."}'; echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2; exit 1;;
esac"#,
    );
    assert_eq!(
        settled(|| github::inbox_using(Some(&gh), &["octo/hello".to_owned()])).unwrap(),
        GithubInbox::RateLimited {
            reset_at: Some(1_764_000_060)
        }
    );
    assert!(
        args(dir.path()).contains("api\nrate_limit\n"),
        "{}",
        args(dir.path())
    );

    // A secondary limit (HTTP 429, nothing used up in GitHub's count): no time.
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"remaining":4990,"reset":1764003600}}}';;
  *) echo 'gh: You have exceeded a secondary rate limit. (HTTP 429)' >&2; exit 1;;
esac"#,
    );
    assert_eq!(
        settled(|| github::inbox_using(Some(&gh), &["octo/hello".to_owned()])).unwrap(),
        GithubInbox::RateLimited { reset_at: None }
    );

    // GraphQL's own rate limit, for a pull request: a readable message, not a raw `gh:` line.
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"echo '{"errors":[{"type":"RATE_LIMITED","message":"API rate limit exceeded for user ID 1."}]}'; exit 1"#,
    );
    let err = settled(
        || match github::pull_request_using(Some(&gh), "octo/hello", 7, None) {
            Err(m) if m.contains("busy") => Err(m),
            other => Ok(other),
        },
    )
    .unwrap()
    .unwrap_err();
    assert!(err.starts_with("GitHub's rate limit is reached"), "{err}");

    // A rate-limited write was refused: failed, not sent again, no check.
    let dir = tempfile::tempdir().unwrap();
    let gh = unclear_gh(
        dir.path(),
        "echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2; exit 1",
        "null",
    );
    let r = write(|| github::reply_using(Some(&gh), "PRRT_1", "Yes"));
    assert!(
        matches!(&r, WriteResult::Failed { message } if message.contains("rate limit")),
        "{r:?}"
    );
    assert!(!args(dir.path()).contains("viewer{login}"));
    assert_eq!(mutations(dir.path()), 1);

    assert_eq!(github::parse_rate_limit_reset(&json!({})), None);
}

/// WA-22: a pull request or issue that is listed above is not listed again as a notification; its row is unread.
#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_pull_request_is_listed_and_counted_once() {
    let dir = tempfile::tempdir().unwrap();
    let answers = dir.path().join("answers");
    fs::create_dir(&answers).unwrap();
    let put = |name: &str, v: serde_json::Value| {
        fs::write(answers.join(name), v.to_string()).unwrap();
    };
    let notify = |reason: &str, kind: &str, path: &str, title: &str| {
        json!({"repository": {"full_name": "octo/hello"}, "reason": reason, "updated_at": "2026-11-27T10:00:00Z",
               "subject": {"title": title, "type": kind,
                           "url": format!("https://api.github.com/repos/octo/hello/{path}")}})
    };
    put(
        "review",
        json!({"total_count": 1, "items": [hit("octo/hello", 1, true)]}),
    );
    put(
        "mine",
        json!({"total_count": 1, "items": [hit("octo/hello", 2, true)]}),
    );
    put(
        "mentions",
        json!({"total_count": 1, "items": [hit("octo/hello", 5, false)]}),
    );
    put(
        "hello",
        json!([
            notify("review_requested", "PullRequest", "pulls/1", "review me"),
            notify("mention", "PullRequest", "pulls/1", "review me"),
            notify("comment", "PullRequest", "pulls/2", "mine"),
            notify("mention", "Issue", "issues/5", "mentioned"),
            notify("subscribed", "PullRequest", "pulls/9", "elsewhere"),
            notify("subscribed", "Release", "releases/4", "v1"),
        ]),
    );
    let gh = fake_gh(
        dir.path(),
        &format!(
            r#"a="{a}"; case "$*" in *review-requested:@me*) cat "$a/review";; *author:@me*) cat "$a/mine";; *mentions:@me*) cat "$a/mentions";; *notifications*) cat "$a/hello";; *) exit 1;; esac"#,
            a = answers.display()
        ),
    );
    match settled(|| github::inbox_using(Some(&gh), &["octo/hello".to_owned()])).unwrap() {
        GithubInbox::Items {
            review_requests,
            mentions,
            mine,
            notifications,
            ..
        } => {
            assert!(review_requests[0].unread, "the review request is unread");
            assert!(mentions[0].unread, "the mentioned issue is unread");
            assert!(mine[0].unread, "a comment on the user's own pull request");
            let titles: Vec<_> = notifications.iter().map(|n| n.title.as_str()).collect();
            assert_eq!(
                titles,
                ["elsewhere", "v1"],
                "only notifications about items not listed above"
            );
        }
        other => panic!("{other:?}"),
    }
}

// --- T-INV-39 (WA-16, DEC-000014 `gh_mark_read`): marking notifications as read, one request each, never resent ---

/// A mark with the fake `gh`, again while the script is busy (see [`settled`]).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn mark(f: impl Fn() -> MarkReadResult) -> MarkReadResult {
    settled(|| match f() {
        MarkReadResult::Failed { message } if message.contains("busy") => Err(message),
        other => Ok(other),
    })
    .unwrap()
}

/// The `gh` runs that were writes (PATCH or PUT).
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn writes(dir: &Path) -> usize {
    args(dir)
        .lines()
        .filter(|l| *l == "PATCH" || *l == "PUT")
        .count()
}

#[cfg(unix)] // used by the fake-program tests only (Unix)
fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn thread_ids_and_times_are_checked() {
    for ok in ["1", "123456789012", "00000000000000000000"] {
        assert!(github::valid_thread_id(ok), "{ok}");
    }
    for bad in ["", "1a", "-1", "1 2", "../x", "123456789012345678901"] {
        assert!(!github::valid_thread_id(bad), "{bad}");
    }
    assert!(github::valid_read_at("2026-11-30T10:00:00Z"));
    for bad in [
        "",
        "2026-11-30",
        "2026-11-30T10:00:00",
        "2026-11-30T10:00:00.000Z",
        "2026-11-30T10:00:00+01:00",
        "2026-11-30 10:00:00Z",
        "yesterday",
    ] {
        assert!(!github::valid_read_at(bad), "{bad}");
    }
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_notification_carries_its_thread_and_an_item_the_threads_it_is_unread_by() {
    let list = github::parse_notifications(&json!([
        {"id": "4711", "repository": {"full_name": "octo/hello"}, "reason": "mention", "updated_at": "t",
         "subject": {"title": "a", "type": "Issue", "url": "https://api.github.com/repos/octo/hello/issues/5"}},
        {"id": "47;rm", "repository": {"full_name": "octo/hello"}, "reason": "mention", "updated_at": "t",
         "subject": {"title": "b", "type": "Issue", "url": "https://api.github.com/repos/octo/hello/issues/6"}},
        {"id": 4712, "repository": {"full_name": "octo/hello"}, "reason": "mention", "updated_at": "t",
         "subject": {"title": "c", "type": "Issue", "url": "https://api.github.com/repos/octo/hello/issues/7"}},
    ]));
    let threads: Vec<_> = list.iter().map(|n| n.thread_id.as_deref()).collect();
    assert_eq!(threads, [Some("4711"), None, None]);

    let dir = tempfile::tempdir().unwrap();
    let answers = dir.path().join("answers");
    fs::create_dir(&answers).unwrap();
    fs::write(
        answers.join("review"),
        json!({"total_count": 1, "items": [hit("octo/hello", 1, true)]}).to_string(),
    )
    .unwrap();
    fs::write(
        answers.join("empty"),
        json!({"total_count": 0, "items": []}).to_string(),
    )
    .unwrap();
    let on_one = |id: &str, reason: &str, updated: &str| {
        json!({"id": id, "repository": {"full_name": "octo/hello"}, "reason": reason, "updated_at": updated,
               "subject": {"title": "one", "type": "PullRequest",
                           "url": "https://api.github.com/repos/octo/hello/pulls/1"}})
    };
    fs::write(
        answers.join("hello"),
        json!([
            on_one("31", "review_requested", "2026-11-29T10:00:00Z"),
            on_one("31", "review_requested", "2026-11-29T10:00:00Z"),
            on_one("32", "mention", "2026-11-30T10:00:00Z"),
        ])
        .to_string(),
    )
    .unwrap();
    let gh = fake_gh(
        dir.path(),
        &format!(
            r#"a="{a}"; case "$*" in *review-requested:@me*) cat "$a/review";; *notifications*) cat "$a/hello";; *) cat "$a/empty";; esac"#,
            a = answers.display()
        ),
    );
    match settled(|| github::inbox_using(Some(&gh), &["octo/hello".to_owned()])).unwrap() {
        GithubInbox::Items {
            review_requests,
            notifications,
            ..
        } => {
            assert!(notifications.is_empty());
            assert!(review_requests[0].unread);
            let threads: Vec<_> = review_requests[0]
                .unread_threads
                .iter()
                .map(|t| (t.thread_id.as_str(), t.updated_at.as_str()))
                .collect();
            assert_eq!(
                threads,
                [
                    ("31", "2026-11-29T10:00:00Z"),
                    ("32", "2026-11-30T10:00:00Z")
                ],
                "each thread once"
            );
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(writes(dir.path()), 0, "reading marks nothing read");
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_notification_is_marked_read_with_one_patch() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "exit 0");
    assert_eq!(
        mark(|| github::mark_read_using(Some(&gh), &ids(&["4711"]))),
        MarkReadResult::Done
    );
    assert_eq!(
        args(dir.path()),
        "api\n--method\nPATCH\nnotifications/threads/4711\n--\n"
    );
    assert_eq!(
        github::mark_read_using(None, &ids(&["1"])),
        MarkReadResult::GhMissing
    );
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn bad_thread_ids_never_reach_gh() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "exit 0");
    for threads in [
        ids(&[]),
        ids(&["1", "x"]),
        ids(&["../../user"]),
        (0..=github::MAX_MARK_THREADS)
            .map(|i| i.to_string())
            .collect(),
    ] {
        assert!(
            matches!(
                github::mark_read_using(Some(&gh), &threads),
                MarkReadResult::Failed { .. }
            ),
            "{threads:?}"
        );
    }
    assert_eq!(args(dir.path()), "", "nothing was sent");
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_failure_stops_the_rest_and_nothing_is_sent_again() {
    // The second thread is refused (404): failed, the first said as marked, the third not sent.
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"case "$*" in *threads/2*) echo 'Not Found (HTTP 404)' >&2; exit 1;; *) exit 0;; esac"#,
    );
    let r = mark(|| github::mark_read_using(Some(&gh), &ids(&["1", "2", "3"])));
    assert!(
        matches!(&r, MarkReadResult::Failed { message } if message.starts_with("1 of 3 marked, then: gh: Not Found")),
        "{r:?}"
    );
    assert_eq!(writes(dir.path()), 2);

    // A server error or a timeout: unknown (it may have been marked), sent once, nothing else asked.
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "echo 'HTTP 502: Bad Gateway' >&2; exit 1");
    assert!(matches!(
        mark(|| github::mark_read_using(Some(&gh), &ids(&["1"]))),
        MarkReadResult::Unknown { .. }
    ));
    assert_eq!(writes(dir.path()), 1);
    assert_eq!(args(dir.path()).matches("--\n").count(), 1);
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn an_expired_login_or_a_rate_limit_on_a_mark_is_a_state() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"echo '{"message":"Bad credentials"}'; echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1"#,
    );
    assert_eq!(
        mark(|| github::mark_read_using(Some(&gh), &ids(&["1", "2"]))),
        MarkReadResult::NotLoggedIn
    );
    assert_eq!(writes(dir.path()), 1);

    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(
        dir.path(),
        r#"case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"remaining":0,"reset":1764000060}}}';;
  *) echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2; exit 1;;
esac"#,
    );
    assert_eq!(
        mark(|| github::mark_repos_read_using(
            Some(&gh),
            &[github::RepoRead {
                repo: "octo/hello".into(),
                last_read_at: "2026-11-30T10:00:00Z".into()
            }],
            &["octo/hello".to_owned()],
        )),
        MarkReadResult::RateLimited {
            reset_at: Some(1_764_000_060)
        }
    );
    assert_eq!(writes(dir.path()), 1, "refused, not sent again");
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn mark_all_puts_each_project_repository_up_to_the_newest_notification_seen() {
    let dir = tempfile::tempdir().unwrap();
    // GitHub's 202 answer when it marks in the background is done too.
    let gh = fake_gh(
        dir.path(),
        r#"echo '{"message":"Unread notifications are being marked as read in the background."}'"#,
    );
    let marks = [
        github::RepoRead {
            repo: "octo/hello".into(),
            last_read_at: "2026-11-30T10:00:00Z".into(),
        },
        github::RepoRead {
            repo: "Me/App".into(),
            last_read_at: "2026-11-29T08:00:00Z".into(),
        },
    ];
    let project = ["octo/hello".to_owned(), "me/app".to_owned()];
    assert_eq!(
        mark(|| github::mark_repos_read_using(Some(&gh), &marks, &project)),
        MarkReadResult::Done
    );
    assert_eq!(
        args(dir.path()),
        "api\n--method\nPUT\nrepos/octo/hello/notifications\n-f\nlast_read_at=2026-11-30T10:00:00Z\n--\n\
         api\n--method\nPUT\nrepos/Me/App/notifications\n-f\nlast_read_at=2026-11-29T08:00:00Z\n--\n"
    );
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn mark_all_never_reaches_another_repository() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), "exit 0");
    let project = ["octo/hello".to_owned()];
    let read = |repo: &str, at: &str| github::RepoRead {
        repo: repo.into(),
        last_read_at: at.into(),
    };
    for marks in [
        vec![],
        vec![read("other/elsewhere", "2026-11-30T10:00:00Z")],
        // One bad entry stops all of them before anything is sent.
        vec![
            read("octo/hello", "2026-11-30T10:00:00Z"),
            read("octo/hello/../x", "2026-11-30T10:00:00Z"),
        ],
        vec![read("octo/hello", "now")],
        vec![read("octo/hello", "2026-11-30T10:00:00Z"); github::MAX_REPOS + 1],
    ] {
        assert!(
            matches!(
                github::mark_repos_read_using(Some(&gh), &marks, &project),
                MarkReadResult::Failed { .. }
            ),
            "{marks:?}"
        );
    }
    assert_eq!(
        github::mark_repos_read_using(
            Some(&gh),
            &[read("octo/hello", "2026-11-30T10:00:00Z")],
            &[]
        ),
        MarkReadResult::Failed {
            message: "\"octo/hello\" is not one of this project's GitHub repositories".into()
        },
        "a project without a GitHub remote marks nothing"
    );
    assert_eq!(args(dir.path()), "", "nothing was sent");
}

// --- T-INV-40 (WA-17, WA-18; DEC-000014 `pr_facts`, `pr_comment`) ---

fn pr_with_facts() -> serde_json::Value {
    let oid = "a".repeat(40);
    json!({"data": {"repository": {"pullRequest": {
        "id": "PR_kwDO7", "number": 7, "title": "Fix", "state": "OPEN", "headRefOid": oid,
        "reviewDecision": "CHANGES_REQUESTED", "mergeable": "CONFLICTING",
        "changedFiles": 120, "additions": 10, "deletions": 4,
        "lastCommit": {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE", "contexts": {
            "totalCount": 130, "pageInfo": {"hasNextPage": true}, "nodes": [
                {"__typename": "CheckRun", "name": "build", "status": "COMPLETED", "conclusion": "TIMED_OUT",
                 "detailsUrl": "https://github.com/octo/hello/actions/runs/1"},
                {"__typename": "CheckRun", "name": "test", "status": "IN_PROGRESS", "conclusion": null,
                 "detailsUrl": "javascript:alert(1)"},
                {"__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "SKIPPED"},
                {"__typename": "StatusContext", "context": "ci/circle", "state": "SUCCESS",
                 "targetUrl": "https://circleci.com/x"},
                {"__typename": "StatusContext", "context": "deploy", "state": "PENDING"},
                {"name": "no type"}
            ]}}}}]},
        "commits": {"totalCount": 3, "nodes": [
            {"commit": {"oid": oid, "messageHeadline": "First", "committedDate": "t",
                        "author": {"name": "Ann A", "user": {"login": "ann"}}}},
            {"commit": {"oid": "b".repeat(40), "messageHeadline": "Second", "author": {"name": "Bo B", "user": null}}},
            {"commit": {"oid": "not-a-hash", "messageHeadline": "Bad"}}
        ]}
    }}}})
}

#[test]
fn a_pull_request_says_whether_it_is_ready() {
    use github::CheckState;
    let pr = github::parse_pr(&pr_with_facts(), "octo/hello", true).unwrap();
    assert_eq!(pr.id, "PR_kwDO7");
    assert_eq!(pr.head_oid, "a".repeat(40));
    assert_eq!(pr.review_decision.as_deref(), Some("CHANGES_REQUESTED"));
    assert_eq!(pr.mergeable, "CONFLICTING");
    let checks = pr.checks.unwrap();
    assert_eq!((checks.rollup.as_str(), checks.total), ("FAILURE", 130));
    let states: Vec<(&str, CheckState, &str)> = checks
        .checks
        .iter()
        .map(|c| (c.name.as_str(), c.state, c.outcome.as_str()))
        .collect();
    assert_eq!(
        states,
        [
            ("build", CheckState::Failed, "TIMED_OUT"),
            ("test", CheckState::Running, "IN_PROGRESS"),
            ("lint", CheckState::Skipped, "SKIPPED"),
            ("ci/circle", CheckState::Passed, "SUCCESS"),
            ("deploy", CheckState::Running, "PENDING"),
        ],
        "a node without a type is left out"
    );
    assert_eq!(
        checks.checks[0].url.as_deref(),
        Some("https://github.com/octo/hello/actions/runs/1")
    );
    assert_eq!(checks.checks[1].url, None, "only github.com links");
    assert_eq!(checks.checks[3].url, None, "only github.com links");
    // Commits: a bad hash is left out; the author is the login, else Git's name.
    assert_eq!(pr.commits.len(), 2);
    assert_eq!(pr.commits[0].author, "ann");
    assert_eq!(pr.commits[1].author, "Bo B");
    assert_eq!(pr.total_commits, 3);
    assert_eq!((pr.total_files, pr.additions, pr.deletions), (120, 10, 4));
    assert!(pr.files.is_empty() && pr.files_error.is_none());

    // Without the facts (a commit without checks, unusable ids): nothing made up.
    let bare = github::parse_pr(
        &json!({"data": {"repository": {"pullRequest": {"number": 7, "id": "bad id", "headRefOid": "xyz"}}}}),
        "o/r",
        false,
    )
    .unwrap();
    assert_eq!((bare.id.as_str(), bare.head_oid.as_str()), ("", ""));
    assert_eq!(bare.review_decision, None);
    assert_eq!(bare.checks, None);
    assert!(bare.commits.is_empty());
}

#[test]
fn check_states_and_hashes_are_mapped_strictly() {
    use github::{check_state, CheckState};
    assert_eq!(check_state("CheckRun", "QUEUED", ""), CheckState::Running);
    assert_eq!(
        check_state("CheckRun", "COMPLETED", "ACTION_REQUIRED"),
        CheckState::Failed
    );
    assert_eq!(
        check_state("CheckRun", "COMPLETED", "NEW_WORD"),
        CheckState::Unknown
    );
    assert_eq!(
        check_state("StatusContext", "ERROR", ""),
        CheckState::Failed
    );
    assert_eq!(check_state("Other", "SUCCESS", ""), CheckState::Unknown);
    assert!(github::valid_oid(&"0f".repeat(20)));
    assert!(github::valid_oid(&"a".repeat(64)));
    assert!(!github::valid_oid(&"a".repeat(41)));
    assert!(!github::valid_oid(&"g".repeat(40)));
    assert_eq!(github::parse_checks(&serde_json::Value::Null), None);
}

#[test]
fn changed_files_are_parsed_with_their_patch_cut() {
    let long = "+x".repeat(github::MAX_BODY);
    let files = github::parse_files(&json!([
        {"filename": "src/a.rs", "status": "modified", "additions": 1, "deletions": 1, "patch": "@@ -1 +1 @@\n-a\n+b"},
        {"filename": "new.rs", "previous_filename": "old.rs", "status": "renamed", "additions": 0, "deletions": 0},
        {"filename": "big.txt", "status": "added", "additions": 65536, "patch": long},
        {"status": "added"}
    ]));
    assert_eq!(files.len(), 3, "a file without a name is left out");
    assert_eq!(files[0].patch.as_deref(), Some("@@ -1 +1 @@\n-a\n+b"));
    assert!(!files[0].patch_cut);
    assert_eq!(files[1].previous_path.as_deref(), Some("old.rs"));
    assert_eq!(files[1].patch, None, "binary or too large: no patch");
    assert_eq!(
        files[2].patch.as_ref().map(|p| p.chars().count()),
        Some(github::MAX_BODY)
    );
    assert!(files[2].patch_cut);
    assert!(github::parse_files(&json!({"message": "Not Found"})).is_empty());
}

/// A fake `gh` answering the pull request's GraphQL query with `pr.json` and anything else (the files) by `files`.
#[cfg(unix)] // used by the fake-program tests only (Unix)
fn pr_gh(dir: &Path, files: &str) -> PathBuf {
    fs::write(dir.join("pr.json"), pr_with_facts().to_string()).unwrap();
    fake_gh(
        dir,
        &format!(
            "case \"$*\" in *graphql*) cat '{pr}' ;; *) {files} ;; esac",
            pr = dir.join("pr.json").display()
        ),
    )
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn the_pull_request_reads_its_facts_and_files_and_runs_nothing_but_gh_api() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("files.json"),
        r#"[{"filename":"src/a.rs","status":"modified","additions":1,"deletions":1,"patch":"@@"}]"#,
    )
    .unwrap();
    let gh = pr_gh(
        dir.path(),
        &format!("cat '{}'", dir.path().join("files.json").display()),
    );
    let PullRequestResult::PullRequest(pr) =
        settled(|| github::pull_request_using(Some(&gh), "octo/hello", 7, None)).unwrap()
    else {
        panic!("not read");
    };
    assert_eq!(pr.files.len(), 1);
    assert_eq!(pr.files[0].path, "src/a.rs");
    assert_eq!(pr.total_files, 120, "GitHub's count, not the page's");
    let a = args(dir.path());
    for asked in [
        "statusCheckRollup",
        "reviewDecision",
        "mergeable",
        "headRefOid",
        "commits(first:100){totalCount pageInfo{hasNextPage}",
    ] {
        assert!(a.contains(asked), "{asked}: {a}");
    }
    assert!(
        a.contains("repos/octo/hello/pulls/7/files?per_page=100"),
        "{a}"
    );
    // The checkout is a command the user copies, never run (Git stays read-only, DEC-000014 `git_scope`): every run
    // here is a `gh api` read.
    for run in a.split("--\n").filter(|r| !r.is_empty()) {
        assert!(run.starts_with("api\n"), "{run}");
        assert!(
            !run.contains("checkout") && !run.contains("mutation"),
            "{run}"
        );
    }
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn changed_files_that_cannot_be_read_leave_the_rest_of_the_document() {
    let dir = tempfile::tempdir().unwrap();
    let gh = pr_gh(dir.path(), "echo 'HTTP 502: Bad Gateway' >&2; exit 1");
    let PullRequestResult::PullRequest(pr) =
        settled(|| github::pull_request_using(Some(&gh), "octo/hello", 7, None)).unwrap()
    else {
        panic!("not read");
    };
    assert!(pr.files.is_empty());
    assert!(
        pr.files_error.as_deref().is_some_and(|m| m.contains("502")),
        "{:?}",
        pr.files_error
    );
    assert_eq!(pr.mergeable, "CONFLICTING");
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_comment_goes_as_a_raw_field_and_bad_ids_never_reach_gh() {
    let dir = tempfile::tempdir().unwrap();
    let gh = fake_gh(dir.path(), r#"echo '{"data":{}}'"#);
    assert_eq!(
        write(|| github::comment_using(Some(&gh), "PR_kwDO7", "@/etc/passwd\nsecond line")),
        WriteResult::Done
    );
    let a = args(dir.path());
    assert!(
        a.contains("addComment(input:{subjectId:$id,body:$body})"),
        "{a}"
    );
    assert!(
        a.contains("-f\nid=PR_kwDO7\n-f\nbody=@/etc/passwd\nsecond line\n"),
        "{a}"
    );
    assert!(!a.contains("-F\nbody"), "{a}");
    assert_eq!(mutations(dir.path()), 1);
    fs::remove_file(dir.path().join("args")).unwrap();
    for (subject, body) in [
        ("x; rm", "hi"),
        ("", "hi"),
        ("PR_1", "  "),
        ("PR_1", "a\0b"),
    ] {
        assert!(
            matches!(
                github::comment_using(Some(&gh), subject, body),
                WriteResult::Failed { .. }
            ),
            "{subject:?} {body:?}"
        );
    }
    assert_eq!(args(dir.path()), "", "nothing ran");
    assert!(matches!(
        github::comment_using(None, "PR_1", "hi"),
        WriteResult::Failed { .. }
    ));
}

#[cfg(unix)] // fake `gh`/`git`/`ssh`: `#!/bin/sh` scripts, which Windows cannot start as programs
#[test]
fn a_comment_that_timed_out_is_looked_for_and_never_sent_twice() {
    let found = r#"{"comments":{"nodes":[{"author":{"login":"me"},"body":"Ship it.\r\n","createdAt":"2999-01-01T00:00:00Z"}]}}"#;
    let older = r#"{"comments":{"nodes":[{"author":{"login":"me"},"body":"Ship it.","createdAt":"2020-01-01T00:00:00Z"}]}}"#;
    let other = r#"{"comments":{"nodes":[{"author":{"login":"other"},"body":"Ship it.","createdAt":"2999-01-01T00:00:00Z"}]}}"#;
    let short = std::time::Duration::from_secs(1);
    for (node, found_it) in [(found, true), (older, false), (other, false)] {
        let dir = tempfile::tempdir().unwrap();
        let gh = unclear_gh(dir.path(), "sleep 5", node);
        let r = write(|| github::comment_with_timeout(Some(&gh), "PR_kwDO7", "Ship it.", short));
        match (found_it, &r) {
            (true, WriteResult::FoundAfterFailure { .. })
            | (false, WriteResult::Unknown { .. }) => {}
            _ => panic!("{node}: {r:?}"),
        }
        assert_eq!(mutations(dir.path()), 1, "one write only");
        let a = args(dir.path());
        assert!(
            a.contains("... on PullRequest{") && a.contains("id=PR_kwDO7"),
            "the conversation was read again: {a}"
        );
    }
    // A clear refusal (no access, a locked conversation) needs no check and is not unknown.
    let dir = tempfile::tempdir().unwrap();
    let gh = unclear_gh(
        dir.path(),
        "echo 'gh: Must have push access (HTTP 403)' >&2; exit 1",
        "null",
    );
    assert!(matches!(
        write(|| github::comment_using(Some(&gh), "PR_kwDO7", "Yes")),
        WriteResult::Failed { .. }
    ));
    assert!(!args(dir.path()).contains("viewer{login}"));
}
