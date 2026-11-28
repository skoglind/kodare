//! T-CHG-13 — GitHub through `gh` (D-098): parsing, checks on what reaches `gh`, and a fake `gh` for the runs.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use kodare_lib::github::{self, GithubInbox, PullRequestResult, WriteResult};
use serde_json::json;

/// A fake `gh` that records its arguments (one per line, then a `--` line) and answers by the first two.
fn fake_gh(dir: &Path, script: &str) -> PathBuf {
    let gh = dir.join("gh");
    fs::write(
        &gh,
        format!(
            "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\" >> '{log}'; done\necho -- >> '{log}'\n{script}\n",
            log = dir.join("args").display()
        ),
    )
    .unwrap();
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
    gh
}

/// Runs `f` again while the fake script is "Text file busy": another test thread forked while it was being written and
/// its child still holds the write handle until it execs (ETXTBSY, a race of tests only — Kodare never writes `gh`).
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
fn write(f: impl Fn() -> WriteResult) -> WriteResult {
    settled(|| match f() {
        WriteResult::Failed { message } if message.contains("busy") => Err(message),
        other => Ok(other),
    })
    .unwrap()
}

/// The mutations `gh` was run with (the writes sent).
fn mutations(dir: &Path) -> usize {
    args(dir).matches("query=mutation").count()
}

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

fn note(repo: &str, reason: &str, updated: &str, title: &str) -> serde_json::Value {
    json!({"repository": {"full_name": repo}, "reason": reason, "updated_at": updated,
           "subject": {"title": title, "type": "PullRequest",
                       "url": format!("https://api.github.com/repos/{repo}/pulls/3")}})
}

/// AC-M11-13: only the project's repositories, review requests and mentions first, nothing global.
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
