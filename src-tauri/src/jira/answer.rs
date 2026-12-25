//! The client for a site, and what the commands answer.

use serde::Serialize;

use super::{Client, CommentsPage, Issue, IssueDetail, JiraError, Transition};
use crate::jira_site::RefusedSetting;
use crate::secrets::Secret;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum TransitionsResult {
    Transitions {
        transitions: Vec<Transition>,
    },
    Done,
    /// The request failed after it left, but the issue shows the target status now: not to be sent
    /// again.
    MovedAfterFailure {
        message: String,
    },
    /// The request failed after it left, and the issue still shows `status`.
    NotMoved {
        message: String,
        status: String,
    },
    /// The request failed after it left and the issue could not be read again: it may or may not
    /// have moved.
    Unknown {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum IssueResult {
    Issue { issue: Box<IssueDetail> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum SearchResult {
    Issues {
        issues: Vec<Issue>,
        /// More matched than [`super::MAX_ISSUES`].
        truncated: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum TestResult {
    Ok { display_name: String },
}

/// What the settings and the token store make of a site.
pub enum Configured {
    Client(Client),
    Missing {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// A host only the project's file names: no request, no token lookup.
    Unconfirmed(String),
}

/// The environment's token is used only for the global file's site.
pub fn configured(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> Result<Configured, JiraError> {
    if let Some(host) = site.unconfirmed_host() {
        return Ok(Configured::Unconfirmed(host.to_owned()));
    }
    // The credential store is a blocking D-Bus call: not on an async worker as it is.
    tokio::task::block_in_place(|| configured_blocking(site, secrets))
}

fn configured_blocking(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> Result<Configured, JiraError> {
    let settings = &site.settings;
    let mut missing = Vec::new();
    // A refused value is named as refused, not again as missing.
    let refused = |key: &str| site.refused.iter().any(|r| r.key == key);
    if settings.url.is_none() && !refused("jira.url") {
        missing.push("jira.url".to_owned());
    }
    if settings.email.is_none() && !refused("jira.email") {
        missing.push("jira.email".to_owned());
    }
    let token = match site
        .host
        .as_deref()
        .map(|h| secrets.token_for(h, site.env_ok))
        .unwrap_or(Ok(None))
    {
        Ok(Some(t)) => Some(t),
        Ok(None) => {
            missing.push("the API token".to_owned());
            None
        }
        Err(reason) => {
            missing.push(format!("the API token ({reason})"));
            None
        }
    };
    match (&settings.url, &settings.email, token) {
        (Some(url), Some(email), Some(token)) if missing.is_empty() => {
            Ok(Configured::Client(client_for(url, email, token)?))
        }
        _ => Ok(Configured::Missing {
            missing,
            refused: site.refused.clone(),
        }),
    }
}

/// The E2E build sends to its local fake Jira instead; host and token lookup stay the configured
/// site's.
fn client_for(url: &str, email: &str, token: Secret) -> Result<Client, JiraError> {
    #[cfg(feature = "test-support")]
    if let Some(fake) = crate::test_support::jira_base() {
        return Client::local_for_tests(fake, email, token);
    }
    Client::new(url, email, token)
}

/// Its own result `T`, or one of the three answers the commands share. `T` is serialized as it is,
/// so the JSON is `T`'s own `kind` or one of these.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum JiraAnswer<T> {
    /// Which settings, or the token, are missing or were refused.
    NotConfigured {
        missing: Vec<String>,
        refused: Vec<RefusedSetting>,
    },
    /// Nothing was sent.
    Unconfirmed { host: String },
    /// Refused or not sent, or the request failed; each kind is its own state in the widget.
    Failed { error: JiraError, message: String },
    #[serde(untagged)]
    Answer(T),
}

impl<T> JiraAnswer<T> {
    fn failed(error: JiraError) -> Self {
        Self::Failed {
            message: error.to_string(),
            error,
        }
    }
}

/// Runs `run` with `site`'s client, or answers why there is none.
pub(super) async fn with_client<T, F, Fut>(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    run: F,
) -> JiraAnswer<T>
where
    F: FnOnce(Client) -> Fut,
    Fut: std::future::Future<Output = Result<T, JiraError>>,
{
    match configured(site, secrets) {
        Ok(Configured::Client(c)) => run(c)
            .await
            .map_or_else(JiraAnswer::failed, JiraAnswer::Answer),
        Ok(Configured::Missing { missing, refused }) => {
            JiraAnswer::NotConfigured { missing, refused }
        }
        Ok(Configured::Unconfirmed(host)) => JiraAnswer::Unconfirmed { host },
        Err(e) => JiraAnswer::failed(e),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CommentsResult {
    Comments { page: CommentsPage },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum CommentResult {
    Posted,
    /// The request failed after it left, but the comment is on the issue now: not to be sent again.
    FoundAfterFailure {
        message: String,
    },
    /// The request failed after it left and the comment was not found: check the issue before
    /// posting again.
    Unknown {
        message: String,
    },
}
