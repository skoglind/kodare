//! What Kodare tells the main window's page, whichever window or notification it comes from, and the open projects that
//! page reports for the windows beside it.

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use crate::documents_window::{self, DocumentsWindowHub};
use crate::inbox::{InboxDraft, InboxHub};
use crate::side_page::SideProject;
use crate::tasks_window::{TaskEditRef, TasksWindowHub};
use crate::window::{main_title, MAIN_WINDOW};
use crate::window_forms::FormDraft;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum MainWindowEvent {
    /// The whole list.
    Drafts { drafts: Vec<InboxDraft> },
    /// The whole list.
    #[serde(rename_all = "camelCase")]
    TaskEdits { edits: Vec<TaskEditRef> },
    /// The page of `window` ended with these: the main window takes them over.
    #[serde(rename_all = "camelCase")]
    FormsLeft {
        window: String,
        drafts: Vec<FormDraft>,
    },
    /// A card of the Tasks window was opened.
    #[serde(rename_all = "camelCase")]
    OpenTask { project_id: String, task_id: String },
    /// A link in a decision, at `line` when given.
    #[serde(rename_all = "camelCase")]
    OpenFile {
        project_id: String,
        path: String,
        line: Option<u32>,
    },
    /// Its desktop notification was clicked.
    #[serde(rename_all = "camelCase")]
    OpenDecision {
        project_id: String,
        decision_id: String,
    },
    /// A notification that Claude Code asks or waits there was clicked.
    #[serde(rename_all = "camelCase")]
    ShowProject { project_id: String },
}

/// At once, and on every change; also the file links.
#[tauri::command]
pub fn main_window_listen(
    hub: tauri::State<'_, InboxHub>,
    tasks_window: tauri::State<'_, TasksWindowHub>,
    on_event: Channel<MainWindowEvent>,
) {
    hub.listen_main(on_event);
    hub.send_to_main(MainWindowEvent::TaskEdits {
        edits: tasks_window.edits(),
    });
}

/// On every change, for the secondary windows. Their titles, and the main window's, name the active
/// project.
#[tauri::command]
pub fn projects_sync(
    app: AppHandle,
    hub: tauri::State<'_, InboxHub>,
    tasks_window: tauri::State<'_, TasksWindowHub>,
    documents_window: tauri::State<'_, DocumentsWindowHub>,
    projects: Vec<SideProject>,
    active: Option<String>,
) {
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        let title = main_title(&projects, active.as_deref());
        if let Err(e) = main.set_title(&title) {
            crate::diag_warn!("window", "kodare: could not set the window title: {e}");
        }
    }
    tasks_window.sync(projects.clone(), active.clone());
    // Follows the active project too.
    documents_window.sync(projects.clone(), active.clone());
    documents_window::follow_title(&app);
    hub.sync(projects, active);
}
