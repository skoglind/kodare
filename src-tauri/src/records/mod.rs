//! What the app keeps of a project's `decisions/` and `tasks/` alike: where the folder is, why it
//! cannot be used, and the worker that follows it ([`keeper`]).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use kodare_core::records::folder::ArchiveReport;
use serde::Serialize;

use crate::fs::guard;

pub(crate) mod keeper;

/// What one archive pass after a derivation did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArchivePass {
    /// None when no pass ran: nothing due, or the gate refused.
    pub report: Option<ArchiveReport>,
    /// By age.
    pub next_due: Option<Duration>,
}

/// Where a project's AI workspace is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// The AI workspace folder, canonical, and the project root.
    Ready {
        aiws: PathBuf,
        project_root: PathBuf,
    },
    Unavailable(Unavailable),
}

/// Asked before every derivation.
pub type Locator = Arc<dyn Fn() -> Place + Send + Sync>;

/// Why there is no state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unavailable {
    pub reason: UnavailableReason,
    /// Set when there is more to say than the reason.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UnavailableReason {
    /// Any state but `ok` and `notWritable`; `aiws_status` says which.
    AiWorkspace,
    /// "Create folders" creates it.
    NoFolder,
    /// Not a folder, a link leaving the AI workspace, or no permission.
    Unreadable,
}

impl Unavailable {
    pub(crate) fn new(reason: UnavailableReason, detail: Option<String>) -> Self {
        Self { reason, detail }
    }
}

/// `root` is canonical. The AI workspace's readable states are `ok` and `notWritable`.
pub fn app_locator(root: PathBuf, project_id: uuid::Uuid) -> Locator {
    Arc::new(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        let Some(base) = ctx.base else {
            return Place::Unavailable(Unavailable::new(UnavailableReason::AiWorkspace, None));
        };
        let aiws = if base.rel.as_os_str().is_empty() {
            Ok(base.root.clone())
        } else {
            guard::resolve_in_root(&base.root, &base.rel)
        };
        match aiws {
            Ok(aiws) => Place::Ready {
                aiws,
                project_root: root.clone(),
            },
            Err(e) => Place::Unavailable(Unavailable::new(
                UnavailableReason::AiWorkspace,
                Some(e.to_string()),
            )),
        }
    })
}

/// `folder`: "decisions" or "tasks".
pub(crate) fn unavailable_sentence(u: Option<&Unavailable>, folder: &str) -> String {
    match u {
        Some(Unavailable {
            reason: UnavailableReason::Unreadable,
            detail: Some(d),
        }) => format!("{folder}/ cannot be read: {d}"),
        Some(Unavailable {
            detail: Some(d), ..
        }) => d.clone(),
        Some(Unavailable {
            reason: UnavailableReason::NoFolder,
            ..
        }) => format!("the AI workspace has no {folder}/ folder"),
        _ => "the AI workspace cannot be read".to_owned(),
    }
}

/// Without the folder's name, which the page and [`unavailable_sentence`] put before it.
pub(crate) fn unreadable_detail(e: &std::io::Error) -> String {
    if crate::fs::beneath::is_escape(e) {
        "it is a link leading out of the AI workspace and is not followed".to_owned()
    } else {
        e.to_string()
    }
}
