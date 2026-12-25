//! Between Jira's JSON and Kodare's types: issue keys, links, comments and their documents.

use super::{CommentsPage, IssueComment, IssueLink, IssueRef, JiraError};

/// Per page, the newest ones first.
pub const MAX_COMMENTS: usize = 100;
/// Labels, subtasks, links and attachments, each.
pub(super) const MAX_LIST: usize = 100;

/// Plain text: blank lines separate paragraphs, other line breaks are hard breaks. Nothing is read
/// as markup.
pub fn comment_adf(text: &str) -> serde_json::Value {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let paragraphs: Vec<serde_json::Value> = text
        .split("\n\n")
        .map(|p| p.trim_matches('\n'))
        .filter(|p| !p.trim().is_empty())
        .map(|p| {
            let mut content = Vec::new();
            for (i, line) in p.split('\n').enumerate() {
                if i > 0 {
                    content.push(serde_json::json!({ "type": "hardBreak" }));
                }
                if !line.is_empty() {
                    content.push(serde_json::json!({ "type": "text", "text": line }));
                }
            }
            serde_json::json!({ "type": "paragraph", "content": content })
        })
        .collect();
    serde_json::json!({ "type": "doc", "version": 1, "content": paragraphs })
}

/// A page of `?orderBy=-created&startAt=<start_at>` (newest first), turned oldest first.
pub fn parse_comment_page(page: &serde_json::Value, start_at: u64) -> CommentsPage {
    let all = page["comments"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let shown = &all[..all.len().min(MAX_COMMENTS)];
    let mut comments = shown
        .iter()
        .map(|c| IssueComment {
            id: text_of(&c["id"], 40),
            author: text_of(&c["author"]["displayName"], 200),
            created: text_of(&c["created"], 64),
            body: match &c["body"] {
                serde_json::Value::Null => String::new(),
                adf => crate::adf::to_markdown(adf),
            },
        })
        .collect::<Vec<_>>();
    comments.reverse();
    let read = start_at + comments.len() as u64;
    let total = page["total"].as_u64().unwrap_or(read).max(read);
    CommentsPage {
        more: total > read && !comments.is_empty(),
        comments,
        total,
    }
}

/// "" for anything but a string or number; Jira's ids may come as numbers.
pub(super) fn text_of(v: &serde_json::Value, max: usize) -> String {
    match v {
        serde_json::Value::Number(n) => n.to_string(),
        _ => v.as_str().unwrap_or("").chars().take(max).collect(),
    }
}

/// A parent, a subtask or a link's other issue; None without a valid key.
pub(super) fn issue_ref(v: &serde_json::Value) -> Option<IssueRef> {
    let key = text_of(&v["key"], 50);
    valid_issue_key(&key).then(|| IssueRef {
        key,
        summary: text_of(&v["fields"]["summary"], 1000),
        status: text_of(&v["fields"]["status"]["name"], 200),
        category: text_of(&v["fields"]["status"]["statusCategory"]["key"], 40),
    })
}

/// The relation is the one from this issue's side.
pub(super) fn issue_links(v: &serde_json::Value) -> Vec<IssueLink> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| {
            let (side, other) = if l["outwardIssue"].is_object() {
                ("outward", &l["outwardIssue"])
            } else {
                ("inward", &l["inwardIssue"])
            };
            let relation = match text_of(&l["type"][side], 200) {
                r if r.is_empty() => text_of(&l["type"]["name"], 200),
                r => r,
            };
            issue_ref(other).map(|issue| IssueLink { relation, issue })
        })
        .take(MAX_LIST)
        .collect()
}

pub(super) fn check_issue_key(key: &str) -> Result<(), JiraError> {
    if valid_issue_key(key) {
        Ok(())
    } else {
        Err(JiraError::Invalid {
            message: "not an issue key".into(),
        })
    }
}

/// `ABC-123`.
pub fn valid_issue_key(key: &str) -> bool {
    match key.split_once('-') {
        Some((project, n)) => {
            crate::settings::valid_project_key(project)
                && !n.is_empty()
                && n.len() <= 10
                && n.chars().all(|c| c.is_ascii_digit())
        }
        None => false,
    }
}

/// To compare a posted comment with what was sent: Jira may store the document with other
/// attributes.
pub fn adf_plain(doc: &serde_json::Value) -> String {
    fn walk(v: &serde_json::Value, out: &mut String) {
        match v["type"].as_str() {
            Some("text") => out.push_str(v["text"].as_str().unwrap_or("")),
            Some("hardBreak") => out.push('\n'),
            _ => {
                for (i, c) in v["content"].as_array().into_iter().flatten().enumerate() {
                    if i > 0 && c["type"] == "paragraph" {
                        out.push_str("\n\n");
                    }
                    walk(c, out);
                }
            }
        }
    }
    let mut out = String::new();
    walk(doc, &mut out);
    out.trim().to_owned()
}
