//! Settings (REQ-PER-05, REQ-AIW-02): global `$XDG_CONFIG_HOME/kodare/settings.json` and project
//! `<root>/.kodare/settings.json`. Both are user-editable, use nested objects (`{"terminal": {"fontSize": 14}}`) and
//! are never modified by loading. Unknown keys are ignored.
//!
//! A file that is not valid JSON (or not an object) falls back entirely to defaults; a key with a wrong type or an
//! out-of-range value falls back on its own. Every fallback produces a notice naming the file and, where there is
//! one, the key.
//!
//! A project has two files (Q2, D-132, D-137, D-147): the shareable `<root>/.kodare/config.json`, committed with the
//! project ([`SHAREABLE`] keys only: Jira's site and project keys, the widgets' choice and order, an AI workspace folder
//! inside the project), and the local `<root>/.kodare/settings.json`. Read order: global < config.json < settings.json.
//! A key config.json may not hold (e-mail, absolute or outside paths, anything machine-specific) is reported and
//! ignored there.
//!
//! Project settings are untrusted (ADR-0002): only `explorer.exclude`, `aiWorkspace.directory`,
//! `search.includeIgnored`, the GitHub widget's choices and the widgets' choices with Jira's site and filter
//! ([`PROJECT_OVERRIDES`], D-109, D-111) are read from them.
//! Global-only keys such as `terminal.shell` (command execution) or `integration.autoInstall` are ignored there with a
//! notice.
//!
//! The structs below are output types only; files are read key by key through [`Reader`], never by deserializing
//! these structs, so validation and notices cannot be bypassed.

use std::collections::HashMap;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{de::DeserializeOwned, Serialize};

use crate::persist::{load_user_json, Source};

pub const SETTINGS_FILE: &str = "settings.json";
/// The project's shareable settings, committed with it (Q2, D-132): `<root>/.kodare/config.json`.
pub const SHARED_CONFIG_FILE: &str = "config.json";
/// The keys `.kodare/config.json` may set (D-137): Jira's site and project keys, the widgets' choice and order, and
/// the AI workspace folder when it is a relative path inside the project. Everything else — the e-mail, tokens,
/// absolute paths and paths outside the project, machine-specific values — stays in the local `settings.json`.
pub const SHAREABLE: &[&str] = &[
    "jira.url",
    "jira.projects",
    "workspace.widgets",
    "aiWorkspace.directory",
];
pub const DEFAULT_AI_WORKSPACE: &str = "workspace";
pub const FONT_SIZE_MIN: f64 = 6.0;
pub const FONT_SIZE_MAX: f64 = 72.0;
pub const SCROLLBACK_MAX: u32 = 1_000_000;
/// The prompt of new shells unless set (F14-09).
pub const DEFAULT_PROMPT: &str = "> ";
/// The longest `terminal.prompt`, in characters.
pub const PROMPT_MAX: usize = 64;

/// Why `prompt` cannot be a shell prompt, if it cannot: too long, or a character the shell would expand.
pub fn prompt_problem(prompt: &str) -> Option<String> {
    if prompt.chars().count() > PROMPT_MAX {
        return Some(format!("must be at most {PROMPT_MAX} characters"));
    }
    if prompt
        .chars()
        .any(|c| matches!(c, '$' | '`' | '\\') || c.is_control())
    {
        return Some(
            "may not contain $, `, \\ or control characters (the shell would expand them)".into(),
        );
    }
    None
}

/// Keys that are only valid in global settings.
const GLOBAL_ONLY: &[&str] = &[
    "terminal.fontSize",
    "terminal.scrollback",
    "terminal.shell",
    "terminal.prompt",
    "terminal.simplePrompt",
    "aiWorkspace.defaultDirectory",
    "integration.autoInstall",
    "claude.autoStart",
    "claude.resumeFromWorklog",
    "claude.autoInstall",
    "claude.path",
    "claude.pollSeconds",
    "claude.pollUnfocusedSeconds",
    "explorer.showExcluded",
    "keyboard.shortcuts",
    "documents.keepDrafts",
];
/// The widgets' own choices, set per project (D-109, D-111): a project's file sets them for that project; a key it
/// leaves out keeps the value of the global file (where they were kept before D-111), else the default. Nothing that
/// runs a program. Jira's site is among them: the API token is kept per site, so it only ever goes to the site it was
/// saved for, and the environment's token only to the global file's site; a site only a project's file names is used
/// once the user confirmed it for that project (J4, `jira_site`).
pub const PROJECT_OVERRIDES: &[&str] = &[
    "workspace.widgets",
    "workspace.agents.max",
    "workspace.agents.showCompleted",
    "jira.url",
    "jira.email",
    "jira.statusCategories",
    "jira.projects",
    "jira.refreshMinutes",
];
/// Keys that hold secrets: never read from any settings file (REQ-CRED-01); the Jira token lives in the system's
/// credential store (M11). Present, they get a notice.
const SECRETS: &[&str] = &["jira.token", "jira.apiToken"];
/// Global keys the frontend may write (`settings_write_global`, AC-M9-03). Keys that run programs or download and
/// run an installer (`terminal.shell`, `claude.path`, `claude.autoInstall`, `integration.autoInstall`) are changed
/// by hand only, so a compromised page cannot turn its settings into command execution (D-077).
pub const WRITABLE: &[&str] = &[
    "terminal.fontSize",
    "terminal.scrollback",
    "terminal.prompt",
    "explorer.exclude",
    "explorer.showExcluded",
    "aiWorkspace.defaultDirectory",
    "claude.autoStart",
    "claude.resumeFromWorklog",
    "claude.pollSeconds",
    "claude.pollUnfocusedSeconds",
    "workspace.widgets",
    "workspace.agents.max",
    "workspace.agents.showCompleted",
    "jira.url",
    "jira.email",
    "jira.statusCategories",
    "jira.projects",
    "jira.refreshMinutes",
    "keyboard.shortcuts",
    "documents.keepDrafts",
];
/// The widgets of the Workspace panel in their default order (REQ-WS-04).
pub const WIDGET_IDS: &[&str] = &[
    "decisions",
    "jira",
    "github",
    "git",
    "agents",
    "claude",
    "activity",
    "changelog",
];
/// Keys that are only valid in project settings.
const PROJECT_ONLY: &[&str] = &[
    "aiWorkspace.directory",
    "workspace.github.notifications",
    "workspace.github.showOwner",
    "search.includeIgnored",
];
/// Project keys the frontend may write (`settings_write_project`, D-103, D-111): the widgets' choices, Jira's site
/// and filter, and the AI workspace folder (a plain relative path); nothing that runs a program.
pub const PROJECT_WRITABLE: &[&str] = &[
    "aiWorkspace.directory",
    "workspace.github.notifications",
    "workspace.github.showOwner",
    "search.includeIgnored",
    "workspace.widgets",
    "workspace.agents.max",
    "workspace.agents.showCompleted",
    "jira.url",
    "jira.email",
    "jira.statusCategories",
    "jira.projects",
    "jira.refreshMinutes",
];
const SHARED: &[&str] = &["explorer.exclude"];
/// Upper bounds for `explorer.exclude` (D-027).
pub const MAX_EXCLUDE_PATTERNS: usize = 500;
pub const MAX_EXCLUDE_LEN: usize = 500;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSettings {
    pub font_size: f64,
    pub scrollback: u32,
    /// Shell override; `None` uses the login shell.
    pub shell: Option<String>,
    /// The prompt new shells get (`PS1` in their environment; a prompt the user's shell configuration sets wins).
    /// Empty: the shell's own. Source 14, F14-09; a text since D-106. Never `$`, `` ` ``, `\` or control characters
    /// (the shell expands `PS1`: they could run commands).
    pub prompt: String,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font_size: 13.0,
            scrollback: 10_000,
            shell: None,
            prompt: DEFAULT_PROMPT.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerSettings {
    pub exclude: Vec<String>,
    /// Excluded entries shown (dimmed) in Files and searched (global only; F14-10: a setting, not a toolbar button).
    pub show_excluded: bool,
}

/// Documents (J12, D-144): drafts of unsaved documents kept for crash recovery, opt-in, global only.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DocumentsSettings {
    /// `documents.keepDrafts`: unsaved text is written to Kodare's private state folder (default off).
    pub keep_drafts: bool,
}

/// Search and the Ctrl+P list (REQ-SRCH-06, H9, D-137): per project; by default what Git ignores is left out.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchSettings {
    /// Git-ignored files searched and listed too (`search.includeIgnored`, project only, default off).
    pub include_ignored: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalAiWorkspace {
    /// Relative to each project's root, or absolute (T-M5-01).
    pub default_directory: String,
    /// Whether the global file sets it (the source `global` rather than `builtin`, REQ-AIW-01). Not sent.
    #[serde(skip)]
    pub default_from_global: bool,
}

impl Default for GlobalAiWorkspace {
    fn default() -> Self {
        Self {
            default_directory: DEFAULT_AI_WORKSPACE.into(),
            default_from_global: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationSettings {
    pub auto_install: bool,
}

/// Claude Code in the upper terminal (REQ-TERM-17, REQ-TERM-18; D-023). Global only: these start programs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSettings {
    /// Start `claude` in the upper terminal of every new session.
    pub auto_start: bool,
    /// Install Claude Code with the official installer when it is missing.
    pub auto_install: bool,
    /// Absolute path of the `claude` executable; `None` searches `PATH` and `~/.local/bin`.
    pub path: Option<String>,
    /// Type the "read the worklog and continue" line when Claude Code starts in the Claude terminal (REQ-WLOG-03).
    pub resume_from_worklog: bool,
    /// How often the Agents source asks `claude agents --json` while shown, focused / not focused (AC-M10-04).
    pub poll_seconds: u32,
    pub poll_unfocused_seconds: u32,
}

impl Default for ClaudeSettings {
    fn default() -> Self {
        Self {
            auto_start: true,
            auto_install: true,
            path: None,
            resume_from_worklog: true,
            poll_seconds: 15,
            poll_unfocused_seconds: 60,
        }
    }
}

/// One widget of the Workspace panel: shown or not (REQ-WS-04).
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSetting {
    pub id: String,
    pub visible: bool,
}

/// The Workspace panel (AC-M9-01): every known widget once, in the configured order.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    pub widgets: Vec<WidgetSetting>,
    pub agents: AgentsSettings,
    pub github: GithubSettings,
}

/// The GitHub widget (D-102): whether it lists notifications, and whether a repository is named with its owner
/// ("octo/hello#7") or without ("hello#7"). Per project (D-103): read from the project's `.kodare/settings.json`;
/// without a project, the defaults.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubSettings {
    pub notifications: bool,
    pub show_owner: bool,
}

impl Default for GithubSettings {
    fn default() -> Self {
        Self {
            notifications: true,
            show_owner: true,
        }
    }
}

/// The Agents widget (F14-07, F14-14): how many sessions it lists, and whether finished ones are listed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsSettings {
    /// At most this many sessions are listed (1..=100).
    pub max: u32,
    pub show_completed: bool,
}

impl Default for AgentsSettings {
    fn default() -> Self {
        Self {
            max: 10,
            show_completed: false,
        }
    }
}

impl Default for WorkspaceSettings {
    fn default() -> Self {
        Self {
            widgets: WIDGET_IDS
                .iter()
                .map(|id| WidgetSetting {
                    id: (*id).to_owned(),
                    visible: true,
                })
                .collect(),
            agents: AgentsSettings::default(),
            github: GithubSettings::default(),
        }
    }
}

/// Jira Cloud (REQ-SET-02, REQ-JIRA-02, -05): where and as whom, which issues, how often; global only, the token
/// never here (REQ-CRED-01).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraSettings {
    /// `https://…` only.
    pub url: Option<String>,
    pub email: Option<String>,
    /// Status categories listed (Jira's names): default "To Do" and "In Progress" (not Done).
    pub status_categories: Vec<String>,
    /// Project keys to restrict to (none: every project).
    pub projects: Vec<String>,
    /// Refresh interval of the Jira widget, minutes (1..=1440).
    pub refresh_minutes: u32,
}

/// The keyboard shortcuts the user changed (D-108): action → keys ("Ctrl+Shift+B"; for `selectProject` the
/// modifiers only, "Alt"; "" turns the shortcut off). Actions not listed keep their defaults (src/ui/shortcuts.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardSettings {
    pub shortcuts: std::collections::BTreeMap<String, String>,
}

/// The actions whose keys can be changed (src/ui/shortcuts.ts `SHORTCUT_IDS`).
pub const SHORTCUT_IDS: &[&str] = &[
    "toggleExplorer",
    "toggleDocuments",
    "openFolder",
    "previousProject",
    "nextProject",
    "selectProject",
    "zoomTerminal",
    "toggleFullscreen",
    "fontBigger",
    "fontSmaller",
    "fontReset",
    "newDocument",
    "quickOpen",
    "openSettings",
];

/// Why `keys` cannot be the keys of `action`, if they cannot: "Mod+…+Key" with the modifiers Ctrl, Shift, Alt,
/// Meta (for `selectProject`, modifiers only); empty turns it off.
pub fn shortcut_problem(action: &str, keys: &str) -> Option<String> {
    if keys.is_empty() {
        return None;
    }
    if keys.chars().count() > 40 || keys.chars().any(char::is_control) {
        return Some("must be at most 40 characters, without control characters".into());
    }
    let (mods, key) = match keys.strip_suffix("++") {
        Some(rest) => (rest, "+"),
        None => match keys.rsplit_once('+') {
            Some((mods, key)) => (mods, key),
            None => ("", keys),
        },
    };
    let mut all: Vec<&str> = if mods.is_empty() {
        Vec::new()
    } else {
        mods.split('+').collect()
    };
    if action == "selectProject" {
        // Modifiers only: the digit is added.
        all.push(key);
        return (all.is_empty()
            || all
                .iter()
                .any(|m| !matches!(*m, "Ctrl" | "Shift" | "Alt" | "Meta")))
        .then(|| "must be modifiers only, e.g. Alt or Ctrl+Alt".into());
    }
    if key.is_empty()
        || all
            .iter()
            .any(|m| !matches!(*m, "Ctrl" | "Shift" | "Alt" | "Meta"))
    {
        return Some(
            "must be like Ctrl+Shift+B (modifiers Ctrl, Shift, Alt, Meta, then a key)".into(),
        );
    }
    None
}

/// Jira's status categories (the JQL `statusCategory` names).
pub const JIRA_STATUS_CATEGORIES: &[&str] = &["To Do", "In Progress", "Done"];

impl Default for JiraSettings {
    fn default() -> Self {
        Self {
            url: None,
            email: None,
            status_categories: vec!["To Do".into(), "In Progress".into()],
            projects: Vec::new(),
            refresh_minutes: 5,
        }
    }
}

/// A Jira project key: an upper-case letter, then upper-case letters, digits or `_` (2..=10 characters).
pub fn valid_project_key(k: &str) -> bool {
    let mut c = k.chars();
    (2..=10).contains(&k.len())
        && c.next().is_some_and(|f| f.is_ascii_uppercase())
        && c.all(|x| x.is_ascii_uppercase() || x.is_ascii_digit() || x == '_')
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSettings {
    pub terminal: TerminalSettings,
    pub explorer: ExplorerSettings,
    pub ai_workspace: GlobalAiWorkspace,
    pub integration: IntegrationSettings,
    pub claude: ClaudeSettings,
    pub workspace: WorkspaceSettings,
    pub jira: JiraSettings,
    pub keyboard: KeyboardSettings,
    pub documents: DocumentsSettings,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAiWorkspace {
    /// Per-project override; relative to the project root or absolute. Untrusted: a path that is not a plain name
    /// inside the root is used only once the user confirmed it (D-112, [`crate::aiws`]).
    pub directory: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub explorer: ExplorerSettings,
    pub search: SearchSettings,
    pub ai_workspace: ProjectAiWorkspace,
    pub github: GithubSettings,
    /// The widgets' choices this project sets (D-109); `None` keeps the global value.
    pub widgets: Option<Vec<WidgetSetting>>,
    pub agents_max: Option<u32>,
    pub agents_show_completed: Option<bool>,
    pub jira_url: Option<String>,
    pub jira_email: Option<String>,
    pub jira_status_categories: Option<Vec<String>>,
    pub jira_projects: Option<Vec<String>>,
    pub jira_refresh_minutes: Option<u32>,
    /// Which file each [`SHAREABLE`] key this project sets comes from (Q2). Not sent with the settings.
    #[serde(skip)]
    pub sources: std::collections::BTreeMap<String, ProjectSource>,
}

/// Which of a project's two files a value comes from (Q2, D-147).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectSource {
    /// `.kodare/config.json`, shared with the project.
    Shared,
    /// `.kodare/settings.json`, this machine only.
    Local,
}

/// The shareable configuration of a project as Settings › Project shows it (Q2, D-147).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedConfig {
    /// Where each [`SHAREABLE`] key the project sets comes from; a key not listed is the global value or the default.
    pub sources: std::collections::BTreeMap<String, ProjectSource>,
    /// Shareable keys set in the local file with a value config.json may hold: offered to move (never moved silently).
    pub movable: Vec<String>,
    /// Whether Git sees `config.json`, and the offered change of `.kodare/.gitignore` when it does not.
    pub gitignore: crate::project::gitignore::GitignoreStatus,
}

/// Settings as seen by one project (or globally when no project is given).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveSettings {
    pub terminal: TerminalSettings,
    pub explorer: ExplorerSettings,
    pub search: SearchSettings,
    pub ai_workspace: EffectiveAiWorkspace,
    pub integration: IntegrationSettings,
    pub claude: ClaudeSettings,
    pub workspace: WorkspaceSettings,
    pub jira: JiraSettings,
    pub keyboard: KeyboardSettings,
    pub documents: DocumentsSettings,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveAiWorkspace {
    pub default_directory: String,
    pub project_directory: Option<String>,
    /// See [`GlobalAiWorkspace::default_from_global`]. Not sent.
    #[serde(skip)]
    pub default_from_global: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsLoaded {
    pub settings: EffectiveSettings,
    pub notices: Vec<String>,
    /// The global file as it was read (SHA-256 of its bytes; null when there is none): the baseline a
    /// `settings_write_global` passes back, so a file changed meanwhile is not written over (AC-M9-03).
    pub global_version: Option<String>,
    /// The project's file as it was read (as `global_version`; null without a project or file): the baseline of a
    /// `settings_write_project` (D-103).
    pub project_version: Option<String>,
    /// The project's shareable configuration (Q2); null without a project.
    pub shared: Option<SharedConfig>,
}

pub fn global_settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join(SETTINGS_FILE)
}

pub fn project_settings_path(root: &Path) -> PathBuf {
    root.join(crate::project::registry::KODARE_DIR)
        .join(SETTINGS_FILE)
}

/// `<root>/.kodare/config.json`, the project's shareable settings (Q2).
pub fn shared_config_path(root: &Path) -> PathBuf {
    root.join(crate::project::registry::KODARE_DIR)
        .join(SHARED_CONFIG_FILE)
}

/// Why `value` cannot be `key`'s value in `.kodare/config.json`, if it cannot (D-137): the AI workspace folder only as a
/// relative path inside the project (no `/` start, no `~`, no `..`). Other shareable keys are checked by the reader.
pub fn shared_value_problem(key: &str, value: &serde_json::Value) -> Option<String> {
    if key != "aiWorkspace.directory" {
        return None;
    }
    let dir = value.as_str()?; // another type: the reader reports it
    let inside = !dir.starts_with('/')
        && !dir.starts_with('~')
        && Path::new(dir).components().all(|c| {
            matches!(
                c,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        });
    (!inside).then(|| {
        "must be a relative path inside the project in config.json (an absolute path or one outside the project \
         stays in .kodare/settings.json, on this machine)"
            .into()
    })
}

/// Reads typed values out of a parsed settings file. A key with the wrong type (or an out-of-range value) falls
/// back to its default on its own, with a notice naming the file and the key; other keys are unaffected.
/// Public for the app's writes, which check a patched file with the same reader (AC-M9-03); its fields stay
/// private.
pub struct Reader<'a> {
    root: serde_json::Value,
    file: String,
    notices: &'a mut Vec<String>,
    /// Parent keys already reported as "must be an object", so each is reported once.
    bad_parents: HashSet<String>,
    /// Keys whose value was rejected (wrong type, out of range): they take the previous value if there is one.
    rejected: HashSet<String>,
    /// Whether settings read earlier in this session exist for this file (live reload, AC-M4-08).
    keeps_previous: bool,
}

impl<'a> Reader<'a> {
    /// `None` when the file is missing or unusable (a notice is already recorded when it is unusable).
    fn open(path: &Path, source: Source, notices: &'a mut Vec<String>) -> Option<Self> {
        let loaded = load_user_json::<Option<serde_json::Value>>(path, source);
        let unusable = loaded.notice.is_some();
        notices.extend(loaded.notice);
        let file = path.display().to_string();
        match loaded.value {
            Some(root @ serde_json::Value::Object(_)) => Some(Self {
                root,
                file,
                notices,
                bad_parents: HashSet::new(),
                rejected: HashSet::new(),
                keeps_previous: false,
            }),
            None if unusable => None, // missing or unreadable/invalid (already noticed)
            None if !path.exists() => None,
            _ => {
                notices.push(format!(
                    "{file} must contain a JSON object. Using default settings."
                ));
                None
            }
        }
    }

    /// A reader over an already parsed file (the check of a write, AC-M9-03).
    pub fn of_value(root: serde_json::Value, file: String, notices: &'a mut Vec<String>) -> Self {
        Self {
            root,
            file,
            notices,
            bad_parents: HashSet::new(),
            rejected: HashSet::new(),
            keeps_previous: false,
        }
    }

    /// `workspace.widgets` (AC-M9-01): an array of `{id, visible}`. Unknown ids and repeats are dropped with a
    /// notice, a bad entry on its own; widgets not listed follow in their default order, shown.
    fn widgets(&mut self) -> Option<Vec<WidgetSetting>> {
        let items = self.get::<Vec<serde_json::Value>>("workspace.widgets", "an array")?;
        let mut widgets: Vec<WidgetSetting> = Vec::new();
        let mut ignored = Vec::new();
        for item in items {
            match serde_json::from_value::<WidgetSetting>(item.clone()) {
                Ok(w)
                    if WIDGET_IDS.contains(&w.id.as_str())
                        && !widgets.iter().any(|x| x.id == w.id) =>
                {
                    widgets.push(w)
                }
                Ok(w) => ignored.push(format!("\"{}\"", w.id)),
                Err(_) => ignored.push(item.to_string()),
            }
        }
        if !ignored.is_empty() {
            self.notices.push(format!(
                "{}: workspace.widgets entries ignored (each must be {{\"id\": a known widget, \"visible\": true or false}}, once): {}.",
                self.file,
                ignored.join(", ")
            ));
        }
        for id in WIDGET_IDS {
            if !widgets.iter().any(|w| w.id == *id) {
                widgets.push(WidgetSetting {
                    id: (*id).to_owned(),
                    visible: true,
                });
            }
        }
        Some(widgets)
    }

    /// `jira.url`: an `https://` address with a host (REQ-SET-02).
    /// `workspace.agents.max`: 1..=100.
    fn agents_max(&mut self) -> Option<u32> {
        let n = self.get::<u32>("workspace.agents.max", "a whole number")?;
        if (1..=100).contains(&n) {
            Some(n)
        } else {
            self.reject("workspace.agents.max", "must be between 1 and 100");
            None
        }
    }

    /// `jira.statusCategories`: some of Jira's status category names.
    fn jira_status_categories(&mut self) -> Option<Vec<String>> {
        let list = self.get::<Vec<String>>("jira.statusCategories", "an array of strings")?;
        if !list.is_empty()
            && list
                .iter()
                .all(|c| JIRA_STATUS_CATEGORIES.contains(&c.as_str()))
        {
            Some(list)
        } else {
            self.reject(
                "jira.statusCategories",
                "must list some of \"To Do\", \"In Progress\", \"Done\"",
            );
            None
        }
    }

    /// `jira.projects`: at most 50 project keys.
    fn jira_projects(&mut self) -> Option<Vec<String>> {
        let list = self.get::<Vec<String>>("jira.projects", "an array of strings")?;
        if list.len() <= 50 && list.iter().all(|k| valid_project_key(k)) {
            Some(list)
        } else {
            self.reject(
                "jira.projects",
                "must be at most 50 project keys such as \"ABC\"",
            );
            None
        }
    }

    fn jira_url(&mut self) -> Option<String> {
        let url = self.non_empty_string("jira.url")?;
        let host = url.strip_prefix("https://").unwrap_or("");
        let host = host.split(['/', '?', '#']).next().unwrap_or("");
        // No user info, query or fragment (F-M11-R-08), no backslash, and the host the request will go to must be
        // the host as written: a WHATWG parser reads `\` as `/`, so `https://evil\.atlassian.net` would send the
        // token to `evil` (F-M11-S-02).
        let parsed = url::Url::parse(&url).ok();
        if host.is_empty()
            || host.contains('@')
            || url.contains(['?', '#', '\\'])
            || url.chars().any(char::is_whitespace)
            || parsed.as_ref().and_then(|u| u.host_str())
                != Some(&host.split(':').next().unwrap_or("").to_ascii_lowercase())
        {
            self.reject("jira.url", "must be an https:// address");
            return None;
        }
        Some(url.trim_end_matches('/').to_owned())
    }

    /// `jira.email`: an address with an `@`.
    fn jira_email(&mut self) -> Option<String> {
        let email = self.non_empty_string("jira.email")?;
        if !email.contains('@') || email.chars().any(char::is_whitespace) {
            self.reject("jira.email", "must be an e-mail address");
            return None;
        }
        Some(email)
    }

    /// Secrets are never read from settings files (REQ-CRED-01).
    fn jira_refresh_minutes(&mut self) -> Option<u32> {
        let n = self.get::<u32>("jira.refreshMinutes", "a whole number of minutes")?;
        if (1..=1440).contains(&n) {
            Some(n)
        } else {
            self.reject("jira.refreshMinutes", "must be between 1 and 1440");
            None
        }
    }

    /// An AI workspace folder (`aiWorkspace.directory`, `aiWorkspace.defaultDirectory`): any relative or absolute
    /// path, see [`crate::aiws::resolve::value_problem`] (T-M5-01). Where a project's value may lead is decided when
    /// it is used (D-112), not here.
    fn ai_workspace_directory(&mut self, key: &str) -> Option<String> {
        let dir: String = self.get(key, "a string")?;
        match crate::aiws::resolve::value_problem(&dir, crate::aiws::resolve::home().as_deref()) {
            None => Some(dir),
            Some(problem) => {
                self.reject(key, &problem);
                None
            }
        }
    }

    fn report_secrets(&mut self) {
        for key in SECRETS {
            if self.lookup(key).is_some() {
                self.notices.push(format!(
                    "{}: {key} is never read from settings files; Kodare keeps the Jira token in the system's credential store. Remove it from this file.",
                    self.file
                ));
            }
        }
    }

    /// Value at a dotted `key` (e.g. `terminal.fontSize`); absent or `null` → `None` without a notice.
    /// A parent that exists but is not an object is reported (once) and yields `None`.
    fn get<T: DeserializeOwned>(&mut self, key: &str, expected: &str) -> Option<T> {
        let v = self.lookup(key)?.clone();
        match serde_json::from_value(v) {
            Ok(t) => Some(t),
            Err(_) => {
                self.reject(key, &format!("must be {expected}"));
                None
            }
        }
    }

    fn lookup(&mut self, key: &str) -> Option<&serde_json::Value> {
        let parts: Vec<&str> = key.split('.').collect();
        let mut v = &self.root;
        for (i, part) in parts.iter().enumerate() {
            if i > 0 && !v.is_object() {
                if !v.is_null() {
                    let parent = parts[..i].join(".");
                    if self.bad_parents.insert(parent.clone()) {
                        let fallback = if self.keeps_previous {
                            "keep their previous values"
                        } else {
                            "use the defaults"
                        };
                        self.notices.push(format!(
                            "{}: {parent} must be an object; its settings {fallback}.",
                            self.file
                        ));
                    }
                }
                return None;
            }
            v = v.get(part)?;
        }
        (!v.is_null()).then_some(v)
    }

    fn reject(&mut self, key: &str, why: &str) {
        self.rejected.insert(key.to_owned());
        let fallback = if self.keeps_previous {
            "keeping the previous value"
        } else {
            "using the default"
        };
        self.notices
            .push(format!("{}: {key} {why}; {fallback}.", self.file));
    }

    /// Whether `key` was given but could not be used (its value, or a parent that is not an object).
    fn failed(&self, key: &str) -> bool {
        self.rejected.contains(key)
            || self
                .bad_parents
                .iter()
                .any(|p| key.starts_with(&format!("{p}.")))
    }

    /// `explorer.exclude`: an array of strings. Empty or non-string entries are dropped individually with a notice.
    fn exclude(&mut self) -> Vec<String> {
        let Some(items) =
            self.get::<Vec<serde_json::Value>>("explorer.exclude", "an array of strings")
        else {
            return vec![];
        };
        let before = items.len();
        let patterns: Vec<String> = items
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .filter(|p| !p.trim().is_empty())
            .collect();
        if patterns.len() != before {
            self.notices.push(format!(
                "{}: empty or non-string entries in explorer.exclude were ignored.",
                self.file
            ));
        }
        // Bounded, so a hostile project file cannot make the compiled set too large to build (F-T-M3-01-07).
        let mut patterns = patterns;
        if patterns.len() > MAX_EXCLUDE_PATTERNS
            || patterns.iter().any(|p| p.len() > MAX_EXCLUDE_LEN)
        {
            self.notices.push(format!(
                "{}: explorer.exclude keeps at most {MAX_EXCLUDE_PATTERNS} patterns of at most \
                 {MAX_EXCLUDE_LEN} characters; the rest were ignored.",
                self.file
            ));
            patterns.retain(|p| p.len() <= MAX_EXCLUDE_LEN);
            patterns.truncate(MAX_EXCLUDE_PATTERNS);
        }
        // Patterns that are not valid globs are dropped one by one (D-027).
        patterns
            .into_iter()
            .filter(|p| match crate::fs::exclude::check_pattern(p) {
                Ok(()) => true,
                Err(why) => {
                    self.notices.push(format!(
                        "{}: explorer.exclude pattern \"{p}\" was ignored: {why}.",
                        self.file
                    ));
                    false
                }
            })
            .collect()
    }

    /// A non-empty string; an empty one is rejected with a notice.
    fn non_empty_string(&mut self, key: &str) -> Option<String> {
        let s: String = self.get(key, "a string")?;
        if s.trim().is_empty() {
            self.reject(key, "is empty");
            return None;
        }
        Some(s)
    }

    /// Reports known keys in the wrong file (`misplaced`, with where they belong) and flat dotted top-level keys
    /// like `"terminal.fontSize"` that look like a known key but are not read.
    fn report_ignored(&mut self, misplaced: &[&str], belongs_in: &str) {
        for key in misplaced {
            if self.lookup(key).is_some() {
                self.notices.push(format!(
                    "{}: {key} is only read from {belongs_in}; ignored here.",
                    self.file
                ));
            }
        }
        let flat: Vec<String> = self
            .root
            .as_object()
            .map(|o| {
                o.keys()
                    .filter(|k| {
                        GLOBAL_ONLY
                            .iter()
                            .chain(PROJECT_ONLY)
                            .chain(PROJECT_OVERRIDES)
                            .chain(SHARED)
                            .any(|known| known == k)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        for key in flat {
            self.notices.push(format!(
                "{}: \"{key}\" must be written as nested objects; ignored.",
                self.file
            ));
        }
    }
}

pub fn load_global(path: &Path, notices: &mut Vec<String>) -> GlobalSettings {
    let mut s = GlobalSettings::default();
    let before = notices.len();
    let previous = last_good(path).and_then(|g| g.global);
    let Some(mut r) = Reader::open(path, Source::Config, notices) else {
        if notices.len() == before {
            // Missing: the defaults, and nothing older comes back if it is broken later (F-T-M4-05-07).
            forget(path);
        } else {
            // An edit that broke the file keeps the settings it had (live reload, AC-M4-08).
            // The automatic installer stays off all the same: the broken edit may have been turning it off
            // (F-M2-A-03).
            if let Some(mut previous) = previous {
                notices.push(kept(path));
                previous.claude.auto_install = false;
                return previous;
            }
            // Otherwise an existing file that cannot be used (invalid JSON, not an object, unreadable) must not turn
            // on what the user may have turned off: no automatic download and run of the Claude Code installer (fail
            // closed, F-M2-A-03).
            s.claude.auto_install = false;
        }
        return s;
    };
    r.keeps_previous = previous.is_some();
    read_global_keys(&mut r, &mut s);
    r.report_ignored(PROJECT_ONLY, "a project's .kodare/settings.json");
    // A value an edit made unusable keeps its previous value (F-T-M4-05-01); never the installer (F-M2-A-03).
    if let Some(p) = previous {
        if r.failed("terminal.fontSize") {
            s.terminal.font_size = p.terminal.font_size;
        }
        if r.failed("terminal.scrollback") {
            s.terminal.scrollback = p.terminal.scrollback;
        }
        if r.failed("terminal.shell") {
            s.terminal.shell = p.terminal.shell;
        }
        if r.failed("terminal.simplePrompt") || r.failed("terminal.prompt") {
            s.terminal.prompt = p.terminal.prompt;
        }
        if r.failed("explorer.exclude") {
            s.explorer.exclude = p.explorer.exclude;
        }
        if r.failed("aiWorkspace.defaultDirectory") {
            s.ai_workspace = p.ai_workspace;
        }
        if r.failed("integration.autoInstall") {
            s.integration.auto_install = p.integration.auto_install;
        }
        if r.failed("claude.autoStart") {
            s.claude.auto_start = p.claude.auto_start;
        }
        if r.failed("claude.resumeFromWorklog") {
            s.claude.resume_from_worklog = p.claude.resume_from_worklog;
        }
        if r.failed("claude.path") {
            s.claude.path = p.claude.path;
        }
        if r.failed("claude.pollSeconds") {
            s.claude.poll_seconds = p.claude.poll_seconds;
        }
        if r.failed("claude.pollUnfocusedSeconds") {
            s.claude.poll_unfocused_seconds = p.claude.poll_unfocused_seconds;
        }
        if r.failed("workspace.widgets") {
            s.workspace.widgets = p.workspace.widgets;
        }
        if r.failed("explorer.showExcluded") {
            s.explorer.show_excluded = p.explorer.show_excluded;
        }
        if r.failed("workspace.agents.max") {
            s.workspace.agents.max = p.workspace.agents.max;
        }
        if r.failed("workspace.agents.showCompleted") {
            s.workspace.agents.show_completed = p.workspace.agents.show_completed;
        }
        if r.failed("keyboard.shortcuts") {
            s.keyboard.shortcuts = p.keyboard.shortcuts;
        }
        if r.failed("documents.keepDrafts") {
            s.documents.keep_drafts = p.documents.keep_drafts;
        }
        if r.failed("jira.url") {
            s.jira.url = p.jira.url;
        }
        if r.failed("jira.email") {
            s.jira.email = p.jira.email;
        }
        if r.failed("jira.statusCategories") {
            s.jira.status_categories = p.jira.status_categories;
        }
        if r.failed("jira.projects") {
            s.jira.projects = p.jira.projects;
        }
        if r.failed("jira.refreshMinutes") {
            s.jira.refresh_minutes = p.jira.refresh_minutes;
        }
    }
    remember(
        path,
        Remembered {
            global: Some(s.clone()),
            project: None,
        },
    );
    s
}

/// Reads every global key of `r` into `s` (defaults for what is missing or unusable, with notices).
pub fn read_global_keys(r: &mut Reader<'_>, s: &mut GlobalSettings) {
    if let Some(size) = r.get::<f64>("terminal.fontSize", "a number") {
        if (FONT_SIZE_MIN..=FONT_SIZE_MAX).contains(&size) {
            s.terminal.font_size = size;
        } else {
            r.reject(
                "terminal.fontSize",
                &format!("must be between {FONT_SIZE_MIN} and {FONT_SIZE_MAX}"),
            );
        }
    }
    if let Some(lines) = r.get::<u32>("terminal.scrollback", "a non-negative integer") {
        if lines <= SCROLLBACK_MAX {
            s.terminal.scrollback = lines;
        } else {
            r.reject(
                "terminal.scrollback",
                &format!("must be at most {SCROLLBACK_MAX}"),
            );
        }
    }
    s.terminal.shell = r.non_empty_string("terminal.shell");
    // The earlier switch (F14-09): off means the shell's own prompt; `terminal.prompt` wins over it (D-106).
    if let Some(simple) = r.get::<bool>("terminal.simplePrompt", "true or false") {
        s.terminal.prompt = if simple {
            DEFAULT_PROMPT.into()
        } else {
            String::new()
        };
    }
    if let Some(prompt) = r.get::<String>("terminal.prompt", "a string") {
        match prompt_problem(&prompt) {
            Some(problem) => r.reject("terminal.prompt", &problem),
            None => s.terminal.prompt = prompt,
        }
    }
    s.explorer.exclude = r.exclude();
    if let Some(dir) = r.ai_workspace_directory("aiWorkspace.defaultDirectory") {
        s.ai_workspace.default_directory = dir;
        s.ai_workspace.default_from_global = true;
    }
    if let Some(auto) = r.get::<bool>("integration.autoInstall", "true or false") {
        s.integration.auto_install = auto;
    }
    if let Some(start) = r.get::<bool>("claude.autoStart", "true or false") {
        s.claude.auto_start = start;
    }
    if let Some(resume) = r.get::<bool>("claude.resumeFromWorklog", "true or false") {
        s.claude.resume_from_worklog = resume;
    }
    // A present but invalid value (or a `claude` that is not an object) means "not true": fail closed.
    let install_given = r.lookup("claude.autoInstall").is_some();
    match r.get::<bool>("claude.autoInstall", "true or false") {
        Some(install) => s.claude.auto_install = install,
        None if install_given || r.bad_parents.contains("claude") => s.claude.auto_install = false,
        None => {}
    }
    if let Some(path) = r.non_empty_string("claude.path") {
        if Path::new(&path).is_absolute() {
            s.claude.path = Some(path);
        } else {
            r.reject("claude.path", "must be an absolute path");
        }
    }
    for (key, slot) in [
        ("claude.pollSeconds", &mut s.claude.poll_seconds),
        (
            "claude.pollUnfocusedSeconds",
            &mut s.claude.poll_unfocused_seconds,
        ),
    ] {
        if let Some(n) = r.get::<u32>(key, "a whole number of seconds") {
            if (5..=3600).contains(&n) {
                *slot = n;
            } else {
                r.reject(key, "must be between 5 and 3600");
            }
        }
    }
    if let Some(widgets) = r.widgets() {
        s.workspace.widgets = widgets;
    }
    if let Some(show) = r.get::<bool>("explorer.showExcluded", "true or false") {
        s.explorer.show_excluded = show;
    }
    if let Some(n) = r.agents_max() {
        s.workspace.agents.max = n;
    }
    if let Some(show) = r.get::<bool>("workspace.agents.showCompleted", "true or false") {
        s.workspace.agents.show_completed = show;
    }
    if let Some(keep) = r.get::<bool>("documents.keepDrafts", "true or false") {
        s.documents.keep_drafts = keep;
    }
    if let Some(map) = r.get::<std::collections::BTreeMap<String, String>>(
        "keyboard.shortcuts",
        "an object of strings",
    ) {
        let mut problems = Vec::new();
        for (action, keys) in &map {
            if !SHORTCUT_IDS.contains(&action.as_str()) {
                problems.push(format!("{action} is not a shortcut"));
            } else if let Some(p) = shortcut_problem(action, keys) {
                problems.push(format!("{action} {p}"));
            }
        }
        if problems.is_empty() {
            s.keyboard.shortcuts = map;
        } else {
            r.reject("keyboard.shortcuts", &problems.join("; "));
        }
    }
    s.jira.url = r.jira_url();
    s.jira.email = r.jira_email();
    if let Some(list) = r.jira_status_categories() {
        s.jira.status_categories = list;
    }
    if let Some(list) = r.jira_projects() {
        s.jira.projects = list;
    }
    if let Some(n) = r.jira_refresh_minutes() {
        s.jira.refresh_minutes = n;
    }
    r.report_secrets();
}

/// Settings kept from the last time a file could be read, per path: a file broken by an edit keeps them (AC-M4-08).
#[derive(Clone, Default)]
struct Remembered {
    global: Option<GlobalSettings>,
    project: Option<ProjectSettings>,
}

static LAST_GOOD: std::sync::LazyLock<std::sync::Mutex<HashMap<PathBuf, Remembered>>> =
    std::sync::LazyLock::new(Default::default);

/// The notice for a file broken by an edit, naming it (F-T-M4-05-06).
fn kept(path: &Path) -> String {
    format!(
        "{}: the previous settings stay in use until the file is fixed.",
        path.display()
    )
}

/// Forgets the settings kept for `path` (the file is gone, or its project closed: F-T-M4-05-07).
pub fn forget(path: &Path) {
    LAST_GOOD
        .lock()
        .expect("settings cache poisoned")
        .remove(path);
}

fn remember(path: &Path, value: Remembered) {
    LAST_GOOD
        .lock()
        .expect("settings cache poisoned")
        .insert(path.to_owned(), value);
}

fn last_good(path: &Path) -> Option<Remembered> {
    LAST_GOOD
        .lock()
        .expect("settings cache poisoned")
        .get(path)
        .cloned()
}

/// Loads a project's settings: `<root>/.kodare/config.json` (shared, [`SHAREABLE`] keys only) with
/// `<root>/.kodare/settings.json` (local) over it (Q2, D-147). Neither a symlinked `.kodare` nor a symlinked file is
/// followed. [`ProjectSettings::sources`] says which file each shareable value comes from.
pub fn load_project(root: &Path, notices: &mut Vec<String>) -> ProjectSettings {
    let dir = root.join(crate::project::registry::KODARE_DIR);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        notices.push(format!(
            "{} is a symbolic link; project settings ignored.",
            dir.display()
        ));
        return ProjectSettings::default();
    }
    let shared = load_shared(root, notices);
    let mut local = load_local(root, notices);
    let mut sources = std::collections::BTreeMap::new();
    for (key, in_local, in_shared) in [
        (
            "jira.url",
            local.jira_url.is_some(),
            shared.jira_url.is_some(),
        ),
        (
            "jira.projects",
            local.jira_projects.is_some(),
            shared.jira_projects.is_some(),
        ),
        (
            "workspace.widgets",
            local.widgets.is_some(),
            shared.widgets.is_some(),
        ),
        (
            "aiWorkspace.directory",
            local.ai_workspace.directory.is_some(),
            shared.ai_workspace.directory.is_some(),
        ),
    ] {
        if in_local {
            sources.insert(key.to_owned(), ProjectSource::Local);
        } else if in_shared {
            sources.insert(key.to_owned(), ProjectSource::Shared);
        }
    }
    local.jira_url = local.jira_url.or(shared.jira_url);
    local.jira_projects = local.jira_projects.or(shared.jira_projects);
    local.widgets = local.widgets.or(shared.widgets);
    local.ai_workspace.directory = local
        .ai_workspace
        .directory
        .or(shared.ai_workspace.directory);
    local.sources = sources;
    local
}

/// Reads `<root>/.kodare/config.json` (Q2): the [`SHAREABLE`] keys only; any other key is reported and ignored, an AI
/// workspace folder that is absolute or leads outside the project too. Untrusted like the local file: a Jira site or an
/// AI workspace it names is used under the same project trust and confirmations (D-135, D-111).
fn load_shared(root: &Path, notices: &mut Vec<String>) -> ProjectSettings {
    let mut s = ProjectSettings::default();
    let path = shared_config_path(root);
    let before = notices.len();
    let previous = last_good(&path).and_then(|p| p.project);
    let Some(mut r) = Reader::open(&path, Source::Project, notices) else {
        if notices.len() == before {
            forget(&path);
        } else if let Some(previous) = previous {
            notices.push(kept(&path));
            return previous;
        }
        return s;
    };
    r.keeps_previous = previous.is_some();
    read_shared_keys(&mut r, &mut s);
    if let Some(p) = previous {
        if r.failed("workspace.widgets") {
            s.widgets = p.widgets;
        }
        if r.failed("jira.url") {
            s.jira_url = p.jira_url;
        }
        if r.failed("jira.projects") {
            s.jira_projects = p.jira_projects;
        }
        if r.failed("aiWorkspace.directory") {
            s.ai_workspace.directory = p.ai_workspace.directory;
        }
    }
    remember(
        &path,
        Remembered {
            global: None,
            project: Some(s.clone()),
        },
    );
    s
}

/// The keys `.kodare/config.json` may set, read from `r` into `s`; every other known key is reported and ignored.
pub fn read_shared_keys(r: &mut Reader, s: &mut ProjectSettings) {
    s.widgets = r.widgets();
    s.jira_url = r.jira_url();
    s.jira_projects = r.jira_projects();
    if let Some(dir) = r.ai_workspace_directory("aiWorkspace.directory") {
        match shared_value_problem("aiWorkspace.directory", &serde_json::json!(dir)) {
            None => s.ai_workspace.directory = Some(dir),
            Some(problem) => r.reject("aiWorkspace.directory", &problem),
        }
    }
    let local_only: Vec<&str> = PROJECT_ONLY
        .iter()
        .chain(PROJECT_OVERRIDES)
        .chain(SHARED)
        .copied()
        .filter(|k| !SHAREABLE.contains(k))
        .collect();
    for key in local_only {
        if r.lookup(key).is_some() {
            r.notices.push(format!(
                "{}: {key} is not shared through config.json (it belongs in .kodare/settings.json, on this machine); ignored here.",
                r.file
            ));
        }
    }
    r.report_ignored(GLOBAL_ONLY, "global settings");
    r.report_secrets();
}

/// Loads `<root>/.kodare/settings.json`, the project's local file (the `.kodare` folder already checked).
fn load_local(root: &Path, notices: &mut Vec<String>) -> ProjectSettings {
    let mut s = ProjectSettings::default();
    let path = project_settings_path(root);
    let before = notices.len();
    let previous = last_good(&path).and_then(|p| p.project);
    let Some(mut r) = Reader::open(&path, Source::Project, notices) else {
        if notices.len() == before {
            forget(&path);
        } else if let Some(previous) = previous {
            notices.push(kept(&path));
            return previous;
        }
        return s;
    };
    r.keeps_previous = previous.is_some();
    read_project_keys(&mut r, &mut s);
    r.report_ignored(GLOBAL_ONLY, "global settings");
    r.report_secrets();
    if let Some(p) = previous {
        if r.failed("explorer.exclude") {
            s.explorer.exclude = p.explorer.exclude;
        }
        if r.failed("aiWorkspace.directory") {
            s.ai_workspace.directory = p.ai_workspace.directory;
        }
        if r.failed("workspace.github.notifications") {
            s.github.notifications = p.github.notifications;
        }
        if r.failed("workspace.github.showOwner") {
            s.github.show_owner = p.github.show_owner;
        }
        if r.failed("search.includeIgnored") {
            s.search = p.search;
        }
        if r.failed("workspace.widgets") {
            s.widgets = p.widgets;
        }
        if r.failed("workspace.agents.max") {
            s.agents_max = p.agents_max;
        }
        if r.failed("workspace.agents.showCompleted") {
            s.agents_show_completed = p.agents_show_completed;
        }
        if r.failed("jira.statusCategories") {
            s.jira_status_categories = p.jira_status_categories;
        }
        if r.failed("jira.projects") {
            s.jira_projects = p.jira_projects;
        }
        if r.failed("jira.url") {
            s.jira_url = p.jira_url;
        }
        if r.failed("jira.email") {
            s.jira_email = p.jira_email;
        }
        if r.failed("jira.refreshMinutes") {
            s.jira_refresh_minutes = p.jira_refresh_minutes;
        }
    }
    remember(
        &path,
        Remembered {
            global: None,
            project: Some(s.clone()),
        },
    );
    s
}

/// The keys a project's file may set, read from `r` into `s`.
pub fn read_project_keys(r: &mut Reader, s: &mut ProjectSettings) {
    s.explorer.exclude = r.exclude();
    s.ai_workspace.directory = r.ai_workspace_directory("aiWorkspace.directory");
    if let Some(show) = r.get::<bool>("workspace.github.notifications", "true or false") {
        s.github.notifications = show;
    }
    if let Some(show) = r.get::<bool>("workspace.github.showOwner", "true or false") {
        s.github.show_owner = show;
    }
    if let Some(include) = r.get::<bool>("search.includeIgnored", "true or false") {
        s.search.include_ignored = include;
    }
    s.widgets = r.widgets();
    s.agents_max = r.agents_max();
    s.agents_show_completed = r.get::<bool>("workspace.agents.showCompleted", "true or false");
    s.jira_status_categories = r.jira_status_categories();
    s.jira_projects = r.jira_projects();
    s.jira_url = r.jira_url();
    s.jira_email = r.jira_email();
    s.jira_refresh_minutes = r.jira_refresh_minutes();
}

/// Merges global and (optional) project settings: project exclude patterns extend the global ones; the widgets'
/// choices a project sets replace the global ones (D-109).
pub fn merge(global: GlobalSettings, project: Option<ProjectSettings>) -> EffectiveSettings {
    let mut exclude = global.explorer.exclude;
    let mut project_directory = None;
    let mut workspace = global.workspace;
    let mut jira = global.jira;
    let mut search = SearchSettings::default();
    if let Some(p) = project {
        workspace.github = p.github;
        search = p.search;
        if let Some(widgets) = p.widgets {
            workspace.widgets = widgets;
        }
        if let Some(max) = p.agents_max {
            workspace.agents.max = max;
        }
        if let Some(show) = p.agents_show_completed {
            workspace.agents.show_completed = show;
        }
        if let Some(categories) = p.jira_status_categories {
            jira.status_categories = categories;
        }
        if let Some(projects) = p.jira_projects {
            jira.projects = projects;
        }
        if let Some(url) = p.jira_url {
            jira.url = Some(url);
        }
        if let Some(email) = p.jira_email {
            jira.email = Some(email);
        }
        if let Some(minutes) = p.jira_refresh_minutes {
            jira.refresh_minutes = minutes;
        }
        for pattern in p.explorer.exclude {
            if !exclude.contains(&pattern) {
                exclude.push(pattern);
            }
        }
        project_directory = p.ai_workspace.directory;
    }
    EffectiveSettings {
        terminal: global.terminal,
        explorer: ExplorerSettings {
            exclude,
            show_excluded: global.explorer.show_excluded,
        },
        search,
        ai_workspace: EffectiveAiWorkspace {
            default_directory: global.ai_workspace.default_directory,
            project_directory,
            default_from_global: global.ai_workspace.default_from_global,
        },
        integration: global.integration,
        claude: global.claude,
        workspace,
        jira,
        keyboard: global.keyboard,
        documents: global.documents,
    }
}

/// Loads effective settings for `project_root` (or global only). Without a usable config directory the global
/// settings are the defaults (with a notice); project settings are still read.
pub fn load(config_dir: Option<&Path>, project_root: Option<&Path>) -> SettingsLoaded {
    let mut notices = Vec::new();
    let global = match config_dir {
        Some(dir) => load_global(&global_settings_path(dir), &mut notices),
        None => {
            notices.push(
                "Neither XDG_CONFIG_HOME nor HOME is usable; using default global settings.".into(),
            );
            GlobalSettings::default()
        }
    };
    let global_version = config_dir.and_then(|dir| file_version(&global_settings_path(dir)));
    let project = project_root.map(|root| load_project(root, &mut notices));
    let project_sources = project.as_ref().map(|p| p.sources.clone());
    let settings = merge(global, project);
    if let Some(problem) = crate::fs::exclude::Exclude::problem(&settings.explorer.exclude) {
        notices.push(format!(
            "The explorer.exclude patterns cannot be used together ({problem}); nothing is excluded until they are fixed."
        ));
    }
    let project_version = project_root.and_then(project_version);
    let shared = project_root.map(|root| SharedConfig {
        sources: project_sources.unwrap_or_default(),
        movable: movable_keys(root),
        gitignore: crate::project::gitignore::status(root),
    });
    SettingsLoaded {
        settings,
        notices,
        global_version,
        project_version,
        shared,
    }
}

/// The version of a project's two files together (Q2): what a `settings_write_project` passes back as its baseline, so
/// a change to either file since it was read refuses the write. `None` when neither file exists.
pub fn project_version(root: &Path) -> Option<String> {
    let local = file_version(&project_settings_path(root));
    let shared = file_version(&shared_config_path(root));
    if local.is_none() && shared.is_none() {
        return None;
    }
    Some(version_of(
        format!(
            "settings.json:{}\nconfig.json:{}\n",
            local.unwrap_or_default(),
            shared.unwrap_or_default()
        )
        .as_bytes(),
    ))
}

/// The project's local file as JSON, when it is a readable object (not through a link).
pub fn local_json(root: &Path) -> Option<serde_json::Value> {
    let bytes =
        crate::persist::read_json_file(&project_settings_path(root), Source::Project).ok()?;
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .filter(serde_json::Value::is_object)
}

/// The value at `dotted` in `root` (absent or `null`: `None`).
pub fn get_dotted<'a>(root: &'a serde_json::Value, dotted: &str) -> Option<&'a serde_json::Value> {
    let mut v = root;
    for part in dotted.split('.') {
        v = v.as_object()?.get(part)?;
    }
    (!v.is_null()).then_some(v)
}

/// Shareable keys the local file sets with a value config.json may hold (Q2): what "Share with the project" offers to
/// move.
fn movable_keys(root: &Path) -> Vec<String> {
    let Some(local) = local_json(root) else {
        return Vec::new();
    };
    SHAREABLE
        .iter()
        .filter(|key| {
            get_dotted(&local, key).is_some_and(|v| shared_value_problem(key, v).is_none())
        })
        .map(|key| (*key).to_owned())
        .collect()
}

/// SHA-256 of a file's bytes (through a link), hex; `None` when it cannot be read (missing).
fn file_version(path: &Path) -> Option<String> {
    let bytes = crate::persist::read_json_file(path, Source::Config).ok()?;
    Some(version_of(&bytes))
}

/// SHA-256 of `bytes`, hex: a settings file's version.
pub fn version_of(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
