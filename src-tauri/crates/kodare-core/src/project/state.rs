//! `.kodare/project.json` schema, version 1 (REQ-PER-02, ADR-0002, ADR-0007).
//!
//! The backend is the single source of defaults for persisted project state: a missing file or missing
//! fields yield these defaults, so the frontend always receives a complete state.

use serde::{Deserialize, Serialize};

use crate::persist::Versioned;

pub const PROJECT_FILE_VERSION: u32 = 1;

/// State owned and edited by the frontend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectState {
    pub layout: Layout,
    pub explorer: ExplorerState,
    pub documents: DocumentsState,
    pub terminals: TerminalsState,
    pub quick_open: QuickOpenState,
    pub workspace: WorkspacePanelState,
    /// The Settings view's own state (TASK-000112); written only when not the default.
    #[serde(skip_serializing_if = "SettingsViewState::is_default")]
    pub settings_view: SettingsViewState,
}

/// The Settings view (TASK-000112, DEC-000051): which tabs' Advanced group is open ("global", "project"); collapsed by
/// default. Untrusted: unknown ids are ignored (frontend).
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

/// The left panel's tabs and the Workspace widgets (REQ-WS-01, REQ-WS-02, AC-M9-04).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspacePanelState {
    /// The selected tab: "files" or "workspace". Untrusted: anything else is "files" (frontend).
    pub tab: String,
    /// Ids of collapsed widgets. Untrusted: unknown ids are ignored.
    pub collapsed: Vec<String>,
    /// The Activity widget's source choice ("git", "kodare", "session"; absent: all; T-INV-54, WB-17). Untrusted:
    /// anything else is all (frontend).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity_shown: Option<String>,
}

impl Default for WorkspacePanelState {
    fn default() -> Self {
        Self {
            tab: "files".into(),
            collapsed: Vec::new(),
            activity_shown: None,
        }
    }
}

/// Ctrl+P state (REQ-NAV-02, AC-M3-27).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct QuickOpenState {
    /// Recently opened files, most recent first, at most 50; relative paths, untrusted (checked when used).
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
    /// Expanded directories, relative to the project root. Untrusted: validated by the path guard when used.
    pub expanded: Vec<String>,
    pub show_excluded: bool,
    /// Expanded directories of the AI workspace node (T-M5-07), relative to the AI workspace outside the project;
    /// written only when there are any. Untrusted: validated by its path guard when used.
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
    /// The preview tab (REQ-DOC-18); written only when true.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub preview: bool,
    /// The tree view's state (REQ-DOC-19), kept as the frontend wrote it; absent until the tree is used. Untrusted:
    /// the frontend checks it when restoring.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tree: Option<serde_json::Value>,
    /// A view tab (not a file): its id, e.g. "settings" (T-M9-06); `path` is empty then. Untrusted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    /// The root a file tab's `path` is relative to (D-114, T-M5-02): absent for the project, `aiWorkspace` for the
    /// AI workspace outside it. Untrusted and kept as text, so an unknown value cannot make the whole file
    /// unreadable: the frontend drops a tab whose root it does not know when restoring.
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
    /// Last known working directory: relative to the root when inside it, else absolute.
    pub cwd: Option<String>,
}

/// On-disk file: version + identity + frontend state. `version` is required.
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
    /// A fresh file with a newly generated project identity.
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
    /// A newer `project.json` still gives the project's identity, layout and tabs as far as they read; the file is not
    /// written (T-INV-21, D-199).
    const READ_NEWER: bool = true;
    fn version(&self) -> u32 {
        self.version
    }
}
