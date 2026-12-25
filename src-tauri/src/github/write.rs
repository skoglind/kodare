//! Writes in a pull request: a reply, (un)resolving a thread, a conversation comment. One `gh` run
//! each, never repeated by Kodare.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::{cut, nodes, run_json, run_json_for, GhError, MAX_LINE, TIMEOUT};

/// GitHub's own limit.
pub const MAX_REPLY: usize = 65_536;

/// A GraphQL node id: letters, digits, `_`, `-`, `=`.
pub fn valid_node_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '='))
}

/// Not empty, not too long, no NUL.
pub fn valid_reply(body: &str) -> Result<(), String> {
    if body.trim().is_empty() {
        return Err("the reply is empty".to_owned());
    }
    if body.chars().count() > MAX_REPLY {
        return Err(format!("a reply has at most {MAX_REPLY} characters"));
    }
    if body.contains('\0') {
        return Err("the reply contains a NUL character".to_owned());
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum WriteResult {
    Done,
    /// `gh` ended without a clear answer, but it was done: not to be sent again.
    FoundAfterFailure {
        message: String,
    },
    /// `gh` ended without a clear answer, and it could not be seen whether it was done: check on
    /// GitHub before trying again.
    Unknown {
        message: String,
    },
    /// Nothing was done.
    Failed {
        message: String,
    },
}

/// Whether the write may have been made: every failure, unless `gh` clearly refused before sending
/// or GitHub clearly refused. An unknown wording is "maybe": the thread is read again, rather than
/// the user sending it twice.
pub(super) fn maybe_applied(e: &GhError) -> bool {
    match e {
        GhError::Interrupted(_) => true,
        GhError::Failed(m) => !clearly_refused(m),
        GhError::Missing | GhError::NotLoggedIn | GhError::RateLimited | GhError::Refused(_) => {
            false
        }
    }
}

/// A 4xx other than 408 (request timeout), or a request that never left.
fn clearly_refused(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    let http_4xx = m.match_indices("http 4").any(|(i, _)| {
        let code = &m[i + 5..];
        code.len() >= 3
            && code.as_bytes()[..3].iter().all(u8::is_ascii_digit)
            && &code[..3] != "408"
    });
    http_4xx
        || [
            "bad credentials",
            "requires authentication",
            "resource not accessible",
            "must have",
            "permission",
            "unknown flag",
            "unknown command",
            "no such host",
            "could not resolve host",
            "connection refused",
        ]
        .iter()
        .any(|s| m.contains(s))
}

/// Runs `query` once; on an unclear end, `check` says whether it was done.
fn mutate(
    gh: Option<&Path>,
    query: &str,
    fields: &[(&str, &str)],
    timeout: Duration,
    check: impl FnOnce(&Path) -> Result<bool, GhError>,
) -> WriteResult {
    let Some(gh) = gh else {
        return WriteResult::Failed {
            message: GhError::Missing.message(),
        };
    };
    let mut args: Vec<String> = vec![
        "api".into(),
        "graphql".into(),
        "-f".into(),
        format!("query={query}"),
    ];
    for (k, v) in fields {
        args.push("-f".into());
        args.push(format!("{k}={v}"));
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match run_json_for(gh, &args, timeout) {
        Ok(v) => match v["errors"].as_array().and_then(|a| a.first()) {
            Some(e) => WriteResult::Failed {
                message: cut(
                    e["message"].as_str().unwrap_or("GitHub refused it"),
                    MAX_LINE,
                ),
            },
            None => WriteResult::Done,
        },
        Err(e) if maybe_applied(&e) => {
            let message = e.message();
            match check(gh) {
                Ok(true) => WriteResult::FoundAfterFailure { message },
                Ok(false) | Err(_) => WriteResult::Unknown { message },
            }
        }
        Err(e) => WriteResult::Failed {
            message: e.message(),
        },
    }
}

const THREAD_QUERY: &str =
    "query($id:ID!){viewer{login} node(id:$id){... on PullRequestReviewThread{isResolved \
comments(last:100){nodes{author{login} body createdAt}}}}}";

/// The viewer's login and the node `id`, as `query` reads them.
fn read_node(gh: &Path, query: &str, id: &str) -> Result<Value, GhError> {
    let query = format!("query={query}");
    let id = format!("id={id}");
    run_json(gh, &["api", "graphql", "-f", &query, "-f", &id])
}

/// At `started` or later.
fn viewer_wrote(v: &Value, body: &str, started: i64) -> bool {
    let me = v["data"]["viewer"]["login"].as_str().unwrap_or("");
    !me.is_empty()
        && nodes(&v["data"]["node"], "comments").any(|c| {
            c["author"]["login"].as_str() == Some(me)
                && same_text(c["body"].as_str().unwrap_or(""), body)
                && crate::iso_time::created_since(&c["createdAt"], started)
        })
}

/// As GitHub stores it: line ends as `\n`, no surrounding white space.
fn same_text(a: &str, b: &str) -> bool {
    a.replace("\r\n", "\n").trim() == b.replace("\r\n", "\n").trim()
}

/// A reply in review thread `thread`.
pub fn reply_using(gh: Option<&Path>, thread: &str, body: &str) -> WriteResult {
    reply_with_timeout(gh, thread, body, TIMEOUT)
}

pub fn reply_with_timeout(
    gh: Option<&Path>,
    thread: &str,
    body: &str,
    timeout: Duration,
) -> WriteResult {
    if !valid_node_id(thread) {
        return WriteResult::Failed {
            message: "not a review thread id".to_owned(),
        };
    }
    if let Err(message) = valid_reply(body) {
        return WriteResult::Failed { message };
    }
    // Only a reply created after this moment can be the one sent.
    let started = crate::activity::now_ms();
    mutate(
        gh,
        "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}",
        &[("id", thread), ("body", body)],
        timeout,
        |gh| {
            Ok(viewer_wrote(&read_node(gh, THREAD_QUERY, thread)?, body, started))
        },
    )
}

pub fn resolve_using(gh: Option<&Path>, thread: &str, resolved: bool) -> WriteResult {
    if !valid_node_id(thread) {
        return WriteResult::Failed {
            message: "not a review thread id".to_owned(),
        };
    }
    mutate(
        gh,
        if resolved {
            "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}"
        } else {
            "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{isResolved}}}"
        },
        &[("id", thread)],
        TIMEOUT,
        |gh| {
            let v = read_node(gh, THREAD_QUERY, thread)?;
            Ok(v["data"]["node"]["isResolved"].as_bool() == Some(resolved))
        },
    )
}

const PR_COMMENTS_QUERY: &str = "query($id:ID!){viewer{login} node(id:$id){... on PullRequest{\
comments(last:100){nodes{author{login} body createdAt}}}}}";

/// On the pull request whose node id is `subject`. After an unclear end, one of its last 100
/// comments, by the user with this text and created since the start, is it.
pub fn comment_using(gh: Option<&Path>, subject: &str, body: &str) -> WriteResult {
    if !valid_node_id(subject) {
        return WriteResult::Failed {
            message: "not a pull request id".to_owned(),
        };
    }
    if let Err(message) = valid_reply(body) {
        return WriteResult::Failed {
            message: message.replace("reply", "comment"),
        };
    }
    // Only a comment created after this moment can be the one sent.
    let started = crate::activity::now_ms();
    mutate(
        gh,
        "mutation($id:ID!,$body:String!){addComment(input:{subjectId:$id,body:$body}){commentEdge{node{id}}}}",
        &[("id", subject), ("body", body)],
        TIMEOUT,
        |gh| {
            Ok(viewer_wrote(&read_node(gh, PR_COMMENTS_QUERY, subject)?, body, started))
        },
    )
}
