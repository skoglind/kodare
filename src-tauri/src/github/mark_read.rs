//! Marking notifications as read: only on the user's click, and never sent again by Kodare.

use std::ffi::OsStr;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{
    cut, maybe_applied, rate_limit_reset, run_for, valid_repo, valid_thread_id, GhError, MAX_LINE,
    MAX_REPOS, TIMEOUT,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum MarkReadResult {
    Done,
    GhMissing,
    NotLoggedIn,
    /// Nothing (more) was marked; `reset_at` as in [`super::GithubInbox::RateLimited`].
    RateLimited {
        reset_at: Option<u64>,
    },
    /// `gh` ended without a clear answer: it may have been marked.
    Unknown {
        message: String,
    },
    /// Nothing (more) was marked.
    Failed {
        message: String,
    },
}

/// Per call; an item has one thread, rarely a few.
pub const MAX_MARK_THREADS: usize = 10;

/// `YYYY-MM-DDTHH:MM:SSZ`, as GitHub's `updated_at` gives it.
pub fn valid_read_at(at: &str) -> bool {
    let b = at.as_bytes();
    b.len() == 20
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            10 => *c == b'T',
            13 | 16 => *c == b':',
            19 => *c == b'Z',
            _ => c.is_ascii_digit(),
        })
}

/// Every notification of `repo` updated at `last_read_at` or before: the newest one the user saw,
/// by GitHub's clock, so one that came later stays unread.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoRead {
    pub repo: String,
    pub last_read_at: String,
}

/// The answer is not needed: GitHub gives 205 without a body, or 202 when it marks in the
/// background.
fn mark_once(gh: &Path, args: &[&str]) -> Result<(), GhError> {
    let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    run_for(gh, &args, TIMEOUT).map(|_| ())
}

/// Unknown when the request may have been made ([`maybe_applied`]), failed when it clearly was not.
/// `done` of `total` requests were made before it.
fn mark_failure(gh: &Path, e: GhError, done: usize, total: usize) -> MarkReadResult {
    let before = |message: String| {
        if done > 0 {
            format!("{done} of {total} marked, then: {message}")
        } else {
            message
        }
    };
    match e {
        GhError::Missing => MarkReadResult::GhMissing,
        GhError::NotLoggedIn => MarkReadResult::NotLoggedIn,
        GhError::RateLimited => MarkReadResult::RateLimited {
            reset_at: rate_limit_reset(gh),
        },
        e if maybe_applied(&e) => MarkReadResult::Unknown {
            message: before(e.message()),
        },
        e => MarkReadResult::Failed {
            message: before(e.message()),
        },
    }
}

/// One request each, in order; the first failure stops the rest. Every id is checked before
/// anything is sent.
pub fn mark_read_using(gh: Option<&Path>, threads: &[String]) -> MarkReadResult {
    if threads.is_empty() || threads.len() > MAX_MARK_THREADS {
        return MarkReadResult::Failed {
            message: format!(
                "between 1 and {MAX_MARK_THREADS} notifications can be marked at once"
            ),
        };
    }
    if let Some(bad) = threads.iter().find(|t| !valid_thread_id(t)) {
        return MarkReadResult::Failed {
            message: format!("\"{}\" is not a notification thread id", cut(bad, 40)),
        };
    }
    let Some(gh) = gh else {
        return MarkReadResult::GhMissing;
    };
    for (done, thread) in threads.iter().enumerate() {
        let path = format!("notifications/threads/{thread}");
        if let Err(e) = mark_once(gh, &["api", "--method", "PATCH", &path]) {
            return mark_failure(gh, e, done, threads.len());
        }
    }
    MarkReadResult::Done
}

/// One request per repository in `marks`, each of which must be one of `project_repos`; the first
/// failure stops the rest. Everything is checked before anything is sent.
pub fn mark_repos_read_using(
    gh: Option<&Path>,
    marks: &[RepoRead],
    project_repos: &[String],
) -> MarkReadResult {
    if marks.is_empty() || marks.len() > MAX_REPOS {
        return MarkReadResult::Failed {
            message: format!("between 1 and {MAX_REPOS} repositories can be marked at once"),
        };
    }
    for m in marks {
        if !valid_repo(&m.repo)
            || !project_repos
                .iter()
                .any(|r| r.eq_ignore_ascii_case(&m.repo))
        {
            return MarkReadResult::Failed {
                message: format!(
                    "\"{}\" is not one of this project's GitHub repositories",
                    cut(&m.repo, MAX_LINE)
                ),
            };
        }
        if !valid_read_at(&m.last_read_at) {
            return MarkReadResult::Failed {
                message: format!(
                    "\"{}\" is not a time GitHub reads",
                    cut(&m.last_read_at, 64)
                ),
            };
        }
    }
    let Some(gh) = gh else {
        return MarkReadResult::GhMissing;
    };
    for (done, m) in marks.iter().enumerate() {
        let path = format!("repos/{}/notifications", m.repo);
        let at = format!("last_read_at={}", m.last_read_at);
        if let Err(e) = mark_once(gh, &["api", "--method", "PUT", &path, "-f", &at]) {
            return mark_failure(gh, e, done, marks.len());
        }
    }
    MarkReadResult::Done
}
