//! The Tauri commands of the Jira source, and the same calls for a given site.

use super::{
    comment_adf, with_client, Client, CommentOutcome, CommentResult, CommentsResult, IssueResult,
    JiraAnswer, SearchResult, TestResult, TransitionOutcome, TransitionsResult,
};

/// With `site`'s filters or the project's own JQL. Failures are answers, not errors.
pub async fn search_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> JiraAnswer<SearchResult> {
    with_client(site, secrets, |client| async move {
        // A project's own JQL only chooses which issues are listed: the same read-only search,
        // token, site and limits.
        let jql = Client::effective_jql(&site.settings);
        let (issues, truncated) = client.search(&jql).await?;
        Ok(SearchResult::Issues { issues, truncated })
    })
    .await
}

/// Failures are answers, not errors: each is shown as its own state.
#[tauri::command]
pub async fn jira_search(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: Option<String>,
) -> crate::error::AppResult<JiraAnswer<SearchResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(search_with(&site, &secrets).await)
}

pub async fn test_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
) -> JiraAnswer<TestResult> {
    with_client(site, secrets, |c| async move {
        Ok(TestResult::Ok {
            display_name: c.myself().await?,
        })
    })
    .await
}

/// The account's display name.
#[tauri::command]
pub async fn jira_test(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: Option<String>,
) -> crate::error::AppResult<JiraAnswer<TestResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(test_with(&site, &secrets).await)
}

#[tauri::command]
pub async fn jira_issue(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    project_id: Option<String>,
) -> crate::error::AppResult<JiraAnswer<IssueResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(with_client(&site, &secrets, |c| async move {
        Ok(IssueResult::Issue {
            issue: Box::new(c.issue(&key).await?),
        })
    })
    .await)
}

pub async fn comments_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    key: &str,
    start_at: u64,
) -> JiraAnswer<CommentsResult> {
    with_client(site, secrets, |c| async move {
        Ok(CommentsResult::Comments {
            page: c.comments(key, start_at).await?,
        })
    })
    .await
}

/// A page counted from the newest, `start_at` comments in.
#[tauri::command]
pub async fn jira_comments(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    start_at: u64,
    project_id: Option<String>,
) -> crate::error::AppResult<JiraAnswer<CommentsResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(comments_with(&site, &secrets, &key, start_at).await)
}

#[tauri::command]
pub async fn jira_transitions(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    project_id: Option<String>,
) -> crate::error::AppResult<JiraAnswer<TransitionsResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(with_client(&site, &secrets, |c| async move {
        Ok(TransitionsResult::Transitions {
            transitions: c.transitions(&key).await?,
        })
    })
    .await)
}

/// Sent once, on the user's choice in the menu only. `to` is the status the issue is compared with
/// after an unclear failure.
#[tauri::command]
pub async fn jira_transition(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    id: String,
    project_id: Option<String>,
    to: Option<String>,
) -> crate::error::AppResult<JiraAnswer<TransitionsResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(transition_with(&site, &secrets, &key, &id, to.as_deref()).await)
}

pub async fn transition_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    key: &str,
    id: &str,
    to: Option<&str>,
) -> JiraAnswer<TransitionsResult> {
    with_client(site, secrets, |c| async move {
        Ok(match c.transition(key, id, to).await? {
            TransitionOutcome::Moved => TransitionsResult::Done,
            TransitionOutcome::MovedAfterFailure(e) => TransitionsResult::MovedAfterFailure {
                message: e.to_string(),
            },
            TransitionOutcome::NotMoved { error, status } => TransitionsResult::NotMoved {
                message: error.to_string(),
                status,
            },
            TransitionOutcome::Unknown(e) => TransitionsResult::Unknown {
                message: e.to_string(),
            },
        })
    })
    .await
}

/// On Jira as the user, after the preview and "Publish" only; one POST, never retried.
#[tauri::command]
pub async fn jira_comment(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    key: String,
    body: String,
    project_id: Option<String>,
) -> crate::error::AppResult<JiraAnswer<CommentResult>> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(comment_with(&site, &secrets, &key, &body).await)
}

pub async fn comment_with(
    site: &crate::jira_site::Site,
    secrets: &crate::secrets::Secrets,
    key: &str,
    body: &str,
) -> JiraAnswer<CommentResult> {
    with_client(site, secrets, |c| async move {
        Ok(match c.comment(key, body).await? {
            CommentOutcome::Posted => CommentResult::Posted,
            CommentOutcome::FoundAfterFailure(e) => CommentResult::FoundAfterFailure {
                message: e.to_string(),
            },
            CommentOutcome::Unknown(e) => CommentResult::Unknown {
                message: e.to_string(),
            },
        })
    })
    .await
}

/// As the issue will show it: `text` as [`comment_adf`] sends it, converted back as the issue's
/// comments are. No request.
pub fn comment_preview(text: &str) -> String {
    crate::adf::to_markdown(&comment_adf(text))
}

#[tauri::command]
pub fn jira_comment_preview(body: String) -> String {
    comment_preview(&body)
}
