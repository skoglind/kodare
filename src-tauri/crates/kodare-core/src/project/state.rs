//! The schema of `.kodare/project.json`. The backend is the one source of defaults: missing fields
//! yield them, so the frontend always gets a complete state.

use serde::{Deserialize, Serialize};

use crate::persist::Versioned;

pub const PROJECT_FILE_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectState {
    pub layout: Layout,
    pub explorer: ExplorerState,
    pub documents: DocumentsState,
    pub terminals: TerminalsState,
    pub quick_open: QuickOpenState,
    pub workspace: WorkspacePanelState,
    /// Written only when not the default.
    #[serde(skip_serializing_if = "SettingsViewState::is_default")]
    pub settings_view: SettingsViewState,
    /// Where the user was (focus, carets, folds, filters). Kept as the frontend wrote it; untrusted, the frontend
    /// checks it when restoring.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view: Option<serde_json::Value>,
}

/// Which tabs' Advanced group is open. Untrusted: the frontend ignores unknown ids.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsViewState {
    pub advanced: Vec<String>,
}

impl SettingsViewState {
    fn is_default(&self) -> bool {
        self.advanced.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspacePanelState {
    /// "files" or "workspace". Untrusted: anything else is "files" (frontend).
    pub tab: String,
    /// Untrusted: unknown ids are ignored.
    pub collapsed: Vec<String>,
}

impl Default for WorkspacePanelState {
    fn default() -> Self {
        Self {
            tab: "files".into(),
            collapsed: Vec::new(),
        }
    }
}

/// Ctrl+P.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct QuickOpenState {
    /// Most recent first, at most 50; relative and untrusted, checked when used.
    pub recents: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TerminalRole {
    Claude,
    Personal,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub explorer_width: f64,
    pub documents_width: f64,
    pub terminal_split: f64,
    pub explorer_visible: bool,
    pub documents_visible: bool,
    pub zoomed_terminal: Option<TerminalRole>,
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            explorer_width: 260.0,
            documents_width: 520.0,
            terminal_split: 0.6,
            explorer_visible: true,
            documents_visible: true,
            zoomed_terminal: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ExplorerState {
    /// Relative to the project root. Untrusted: checked by the path guard when used.
    pub expanded: Vec<String>,
    /// Relative to an AI workspace outside the project; written only when there are any. Untrusted:
    /// checked by its path guard when used.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub aiws_expanded: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DocumentsState {
    pub tabs: Vec<DocumentTab>,
    pub active: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DocumentTab {
    /// Relative path (file tabs) or a view identifier; untrusted, validated when used.
    pub path: String,
    pub mode: String,
    pub scroll_top: f64,
    /// Written only when true.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub preview: bool,
    /// Kept as the frontend wrote it; untrusted, the frontend checks it when restoring.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tree: Option<serde_json::Value>,
    /// A view tab (not a file): its id, e.g. "settings"; `path` is empty then. Untrusted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    /// The root `path` is relative to: absent for the project, `aiWorkspace` for one outside it.
    /// Kept as text, so an unknown value cannot make the whole file unreadable.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TerminalsState {
    pub claude: TerminalState,
    pub personal: TerminalState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TerminalState {
    /// Relative to the root when inside it, else absolute.
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFile {
    pub version: u32,
    /// A file without an id (e.g. hand-edited) gets a new one and keeps the rest of its state.
    #[serde(default = "uuid::Uuid::new_v4")]
    pub project_id: uuid::Uuid,
    #[serde(flatten)]
    pub state: ProjectState,
}

impl Default for ProjectFile {
    fn default() -> Self {
        Self {
            version: PROJECT_FILE_VERSION,
            project_id: uuid::Uuid::new_v4(),
            state: ProjectState::default(),
        }
    }
}

impl Versioned for ProjectFile {
    const VERSION: u32 = PROJECT_FILE_VERSION;
    /// Read as far as it goes; the file is not written.
    const READ_NEWER: bool = true;
    fn version(&self) -> u32 {
        self.version
    }
}
