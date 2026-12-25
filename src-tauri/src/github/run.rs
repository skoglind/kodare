//! Running `gh`: its environment, why a run failed, and reading text and links out of its answers.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use crate::proc::{self, ProcError, Spec};

pub(super) const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
/// Characters kept of a description, comment or review.
pub const MAX_BODY: usize = 65_536;
/// Characters kept of a title, name or path.
pub(super) const MAX_LINE: usize = 1_000;

/// Absolute `PATH` entries only: a relative one could run a program the project brings.
pub fn find_gh() -> Option<PathBuf> {
    proc::find_on_path("gh")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GhError {
    Missing,
    /// No login, or an expired or revoked token.
    NotLoggedIn,
    /// A primary or secondary limit (HTTP 403 / 429): nothing was done.
    RateLimited,
    /// Whether GitHub got a request is not clear.
    Failed(String),
    /// Nothing was done: `gh` could not be started or found no network, or GitHub answered with GraphQL `errors`.
    Refused(String),
    /// Stopped for a timeout or too much output: a write may or may not have been made.
    Interrupted(String),
}

impl GhError {
    pub(super) fn message(self) -> String {
        match self {
            GhError::Missing => "the GitHub CLI (gh) was not found".to_owned(),
            GhError::NotLoggedIn => {
                "gh is not logged in, or GitHub no longer accepts its login (run gh auth login)"
                    .to_owned()
            }
            GhError::RateLimited => {
                "GitHub's rate limit is reached: wait a few minutes and try again".to_owned()
            }
            GhError::Failed(m) | GhError::Refused(m) | GhError::Interrupted(m) => m,
        }
    }
}

/// `gh`'s exit code 4 or its hint, or GitHub's 401. `stderr` and `body` (the answer's `message`)
/// are in lower case.
fn needs_login(code: Option<i32>, stderr: &str, body: &str) -> bool {
    code == Some(4)
        || stderr.contains("gh auth login")
        || stderr.contains("http 401")
        || stderr.contains("bad credentials")
        || body.contains("bad credentials")
}

/// `stderr` and `body` are in lower case; `answer` is the parsed output.
fn rate_limited(stderr: &str, body: &str, answer: Option<&Value>) -> bool {
    stderr.contains("rate limit")
        || stderr.contains("http 429")
        || body.contains("rate limit")
        || answer
            .and_then(|v| v["errors"].as_array())
            .is_some_and(|errors| {
                errors.iter().any(|e| {
                    e["type"].as_str() == Some("RATE_LIMITED")
                        || e["message"]
                            .as_str()
                            .is_some_and(|m| m.to_ascii_lowercase().contains("rate limit"))
                })
            })
}

/// `gh`'s own words, or those of its HTTP client, from before anything was sent. `stderr` is in lower case.
fn no_connection(stderr: &str) -> bool {
    [
        "error connecting to",
        "no such host",
        "dial tcp",
        "network is unreachable",
        "tls handshake timeout",
    ]
    .iter()
    .any(|words| stderr.contains(words))
}

pub(super) fn run_for(
    gh: &Path,
    args: &[&OsStr],
    timeout: Duration,
) -> Result<proc::Output, GhError> {
    let home = crate::xdg::home();
    let cwd = home.as_deref().unwrap_or(Path::new("/"));
    let out = proc::run(&Spec {
        program: gh.as_os_str(),
        args: args.to_vec(),
        cwd,
        env: [
            ("GH_PROMPT_DISABLED", "1"),
            ("GH_NO_UPDATE_NOTIFIER", "1"),
            ("GH_SPINNER_DISABLED", "1"),
            ("NO_COLOR", "1"),
            ("CLICOLOR", "0"),
            ("GH_PAGER", "cat"),
            ("PAGER", "cat"),
            // A `GH_HOST` of the user's shell would send the request, and the token, elsewhere.
            ("GH_HOST", "github.com"),
        ]
        .map(|(k, v)| (k, OsStr::new(v)))
        .to_vec(),
        // A repository named by the environment would change what `gh` reads.
        env_remove: vec!["GH_REPO"],
        timeout,
        max_stdout: MAX_OUTPUT,
        memory_limit: None,
    })
    .map_err(|e| match e {
        ProcError::NotFound(_) => GhError::Missing,
        ProcError::Io(..) => GhError::Refused(e.to_string()),
        ProcError::Timeout(..) | ProcError::OutputTooLarge(_) => {
            GhError::Interrupted(e.to_string())
        }
    })?;
    if out.success() {
        return Ok(out);
    }
    let answer = serde_json::from_slice::<Value>(&out.stdout).ok();
    let stderr = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    let body = answer
        .as_ref()
        .and_then(|v| v["message"].as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    // `gh` exits 4 when it needs `gh auth login`; an expired or revoked token is GitHub's 401.
    if needs_login(out.code, &stderr, &body) {
        return Err(GhError::NotLoggedIn);
    }
    if rate_limited(&stderr, &body, answer.as_ref()) {
        return Err(GhError::RateLimited);
    }
    // `gh api graphql` exits 1 on GraphQL errors and prints the answer: GitHub refused.
    if let Some(message) = answer
        .and_then(|v| v["errors"].as_array()?.first().cloned())
        .map(|e| {
            cut(
                e["message"].as_str().unwrap_or("GitHub refused it"),
                MAX_LINE,
            )
        })
    {
        return Err(GhError::Refused(message));
    }
    if no_connection(&stderr) {
        return Err(GhError::Refused("No connection to GitHub".to_owned()));
    }
    let line = out.stderr_line();
    Err(GhError::Failed(if line.is_empty() {
        format!("gh exited with code {:?}", out.code)
    } else {
        format!("gh: {line}")
    }))
}

pub(super) fn run_json(gh: &Path, args: &[&str]) -> Result<Value, GhError> {
    run_json_for(gh, args, TIMEOUT)
}

pub(super) fn run_json_for(gh: &Path, args: &[&str], timeout: Duration) -> Result<Value, GhError> {
    let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    let out = run_for(gh, &args, timeout)?;
    serde_json::from_slice(&out.stdout)
        .map_err(|_| GhError::Failed("gh did not answer with JSON".to_owned()))
}

pub(super) fn cut(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

pub(super) fn text(v: &Value, path: &[&str], max: usize) -> String {
    let mut at = v;
    for k in path {
        at = &at[*k];
    }
    at.as_str().map(|s| cut(s, max)).unwrap_or_default()
}

/// Only `https://github.com/…` addresses are passed on.
pub(super) fn github_url(s: &str) -> Option<String> {
    (s.starts_with("https://github.com/") && !s.chars().any(char::is_control) && s.len() <= 2000)
        .then(|| s.to_owned())
}
