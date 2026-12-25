//! Settings: the global file, a project's shareable `.kodare/config.json`, and its local
//! `.kodare/settings.json`, each over the one before. Files are never changed by loading; what
//! cannot be used falls back key by key with a notice. A project's files are untrusted: only the
//! keys [`KEYS`] allows are read from them, through [`Reader`], never by deserializing the structs
//! below.

use std::collections::BTreeMap;
use std::collections::HashMap;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::agent::AgentId;
use crate::hex::sha256_hex;
use crate::persist::{load_user_json, Source};
use crate::tasks::rules::{OwnTaskRules, TaskRules, Who, MAX_PER_AGENT};
pub use crate::usage_rules::{MaxAgents, UsageRules, MAX_AGENTS};

pub const SETTINGS_FILE: &str = "settings.json";
/// Committed with the project.
pub const SHARED_CONFIG_FILE: &str = "config.json";
pub const DEFAULT_AI_WORKSPACE: &str = "workspace";
pub const FONT_SIZE_MIN: f64 = 6.0;
pub const FONT_SIZE_MAX: f64 = 72.0;
/// `PS1`; one the user's shell configuration sets wins.
pub const DEFAULT_PROMPT: &str = "> ";
/// Percent.
pub const ZOOM_MIN: u32 = 50;
pub const ZOOM_MAX: u32 = 300;
pub const ZOOM_DEFAULT: u32 = 100;
/// After the last change of a settled decision that Claude has not marked used, or of a task that
/// is done.
pub const ARCHIVE_DAYS: u32 = 30;
/// A file that holds one of these former settings still loads without a notice and keeps it.
pub const RETIRED_KEYS: &[&str] = &[
    "decisions.archiveAfterDays",
    "tasks.archiveAfterDays",
    "workspace.github.notifications",
    "workspace.github.showOwner",
    "workspace.github.repos",
    "documents.openIn",
    "search.includeIgnored",
    "jira.statusCategories",
    "jira.projects",
    "terminal.shell",
    "terminal.prompt",
    "terminal.focusReturn",
    "terminal.simplePrompt",
    "aiWorkspace.defaultDirectory",
    "claude.autoStart",
    "claude.path",
    "claude.pollSeconds",
    "claude.pollUnfocusedSeconds",
    "claude.models",
    "claude.efforts",
    "integration.autoInstall",
    "workspace.agents.max",
    "workspace.agents.showCompleted",
    "jira.refreshMinutes",
    "claude.followTheme",
    "terminal.fontFamily",
    "terminal.cursorStyle",
    "terminal.cursorBlink",
    "terminal.scrollback",
    "explorer.showExcluded",
    "explorer.showKodareFolder",
    "documents.fontFamily",
    "documents.fontSize",
    "documents.defaultMode",
    "documents.inlineBlame",
    "documents.scrollPastEnd",
    "documents.minimap",
    "documents.indentWith",
    "documents.tabWidth",
    "claude.args",
    "claude.compactNotice",
    "decisions.tellClaude",
];

/// Passed over without the wrong-file notice: a global file could hold them before they became a
/// project's only.
const RETIRED_GLOBAL: &[&str] = &["explorer.exclude"];
const RETIRED_PROJECT: &[&str] = &["claude.usageRules", "claude.pauseAfterMinutes"];

/// The rules for what Claude Code may do with the task list.
const TASKS: &str = "tasks.";

/// Never read from any settings file: the Jira token lives in the system's credential store.
const SECRETS: &[&str] = &["jira.token", "jira.apiToken"];
#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    /// Only the global file; the frontend may write it.
    Global,
    /// Only the global file, changed by hand only: `claude.autoInstall` runs an installer, so a
    /// compromised page cannot turn its settings into command execution.
    Locked,
    /// Only a project's local file; the frontend may write it there.
    Project,
    /// A project's file may set it over the global value. Nothing that runs a program, but for `terminal.agent`: a name
    /// from Kodare's own list, and only in a project the user trusts.
    Override,
}

/// Every key a settings file can hold, and whether `.kodare/config.json` may set it (`true`). That
/// file is committed, so e-mail, tokens, absolute paths and machine-specific values stay out of it.
const KEYS: &[(&str, Scope, bool)] = &[
    ("terminal.fontSize", Scope::Global, false),
    ("terminal.service", Scope::Global, false),
    ("terminal.onClose", Scope::Override, false),
    ("terminal.agent", Scope::Override, false),
    ("claude.resumeFromWorklog", Scope::Global, false),
    ("claude.autoInstall", Scope::Locked, false),
    ("claude.notifyWaiting", Scope::Global, false),
    ("claude.news", Scope::Global, false),
    ("keyboard.shortcuts", Scope::Global, false),
    ("documents.keepDrafts", Scope::Global, false),
    ("appearance.theme", Scope::Global, false),
    ("appearance.darkPalette", Scope::Global, false),
    ("appearance.lightPalette", Scope::Global, false),
    ("appearance.accent", Scope::Global, false),
    ("appearance.zoom", Scope::Global, false),
    ("rendering.safe", Scope::Global, false),
    ("aiWorkspace.directory", Scope::Project, true),
    ("jira.jql", Scope::Project, true),
    ("workspace.widgets", Scope::Override, true),
    ("jira.url", Scope::Override, true),
    ("jira.email", Scope::Override, false),
    ("claude.usageRules", Scope::Global, false),
    ("claude.maxAgents", Scope::Override, false),
    ("claude.pauseAfterMinutes", Scope::Global, false),
    ("claude.keepGoingAfterMinutes", Scope::Override, false),
    // Not a project's: it says when files are removed.
    ("pictures.keepDays", Scope::Global, false),
    ("explorer.exclude", Scope::Project, true),
    ("tasks.inProgressPerAgent", Scope::Override, false),
    ("tasks.inReviewBy", Scope::Override, false),
    ("tasks.reorderBy", Scope::Override, false),
];

fn keys_where(keep: impl Fn(Scope, bool) -> bool) -> Vec<&'static str> {
    KEYS.iter()
        .filter(|(_, scope, shareable)| keep(*scope, *shareable))
        .map(|(key, ..)| *key)
        .collect()
}

fn global_only() -> Vec<&'static str> {
    keys_where(|scope, _| matches!(scope, Scope::Global | Scope::Locked))
}

fn misplaced_in_project() -> Vec<&'static str> {
    global_only()
        .into_iter()
        .filter(|key| !RETIRED_PROJECT.contains(key))
        .collect()
}

fn project_only() -> Vec<&'static str> {
    keys_where(|scope, _| scope == Scope::Project)
}

pub fn keys() -> impl Iterator<Item = &'static str> {
    KEYS.iter().map(|(key, ..)| *key)
}

pub fn is_writable(key: &str) -> bool {
    KEYS.iter()
        .any(|(k, scope, _)| *k == key && !matches!(scope, Scope::Locked | Scope::Project))
}

/// Nothing that runs a program.
pub fn is_project_writable(key: &str) -> bool {
    KEYS.iter()
        .any(|(k, scope, _)| *k == key && matches!(scope, Scope::Project | Scope::Override))
}

pub fn is_shareable(key: &str) -> bool {
    KEYS.iter().any(|(k, _, shareable)| *k == key && *shareable)
}
/// In their default order.
pub const WIDGET_IDS: &[&str] = &[
    "jira",
    "github",
    "git",
    "claude",
    "usage",
    "pictures",
    "tasksTab",
    "decisionsTab",
];
/// A list that names them keeps its choice.
pub const WIDGETS_OFF_BY_DEFAULT: &[&str] = &["jira"];
/// A saved list that names these removed widgets still loads; they are dropped without a notice.
pub const RETIRED_WIDGETS: &[&str] = &["activity", "changelog", "agents", "decisions", "tasks"];
pub const MAX_EXCLUDE_PATTERNS: usize = 500;
pub const MAX_EXCLUDE_LEN: usize = 500;

/// How long Claude Code is idle before Kodare asks it, once, to save its status or to go on: 1 to
/// [`PAUSE_MINUTES_MAX`] minutes, or `"off"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PauseAfter {
    Minutes(u32),
    Never(Never),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Never {
    #[serde(rename = "off")]
    Off,
}

pub const PAUSE_MINUTES_MAX: u32 = 240;

/// How long a picture in `.kodare/pictures/` is kept: 1 to [`KEEP_DAYS_MAX`] days, or `"off"`, for ever.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum KeepDays {
    Days(u32),
    Never(Never),
}

pub const KEEP_DAYS_MAX: u32 = 3650;

/// Global only.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PicturesSettings {
    pub keep_days: KeepDays,
}

impl Default for PicturesSettings {
    fn default() -> Self {
        Self {
            keep_days: KeepDays::Days(30),
        }
    }
}

/// What a desktop notice tells of Claude Code while the user is away from Kodare.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "serde_json::Value")]
pub enum NotifyWaiting {
    Off,
    /// Its questions, which stop the work.
    #[default]
    Questions,
    /// Also that it has finished.
    All,
}

/// It was a switch for all of it before, and `true` or `false` stands in the files of those who chose.
impl TryFrom<serde_json::Value> for NotifyWaiting {
    type Error = &'static str;

    fn try_from(value: serde_json::Value) -> Result<Self, Self::Error> {
        match (value.as_bool(), value.as_str()) {
            (Some(true), _) | (_, Some("all")) => Ok(Self::All),
            (Some(false), _) | (_, Some("off")) => Ok(Self::Off),
            (_, Some("questions")) => Ok(Self::Questions),
            _ => Err("no such choice"),
        }
    }
}

/// What closing Kodare does with what runs in the terminals of the service.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OnClose {
    #[default]
    Ask,
    /// It goes on without a window.
    Keep,
    /// Claude Code saves its status, and all ends.
    End,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSettings {
    pub font_size: f64,
    /// Run them in a service that outlives the window. Read once at start; on Linux only so far.
    pub service: bool,
    /// Only with `service`.
    pub on_close: OnClose,
    /// The one that the upper terminal starts; one that runs is not changed by it.
    pub agent: AgentId,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font_size: 13.0,
            service: false,
            on_close: OnClose::Ask,
            agent: AgentId::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerSettings {
    pub exclude: Vec<String>,
}

/// The Explorer shows the folder; search and quick open leave it out, and no setting changes that.
pub const KODARE_FOLDER_PATTERN: &str = "/.kodare/";

impl ExplorerSettings {
    /// For search and quick open. The Explorer's list hides only `exclude`.
    pub fn search_patterns(&self) -> Vec<String> {
        let mut out = self.exclude.clone();
        out.push(KODARE_FOLDER_PATTERN.to_owned());
        out
    }
}

/// Global only.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentsSettings {
    /// Unsaved text is written to Kodare's private state folder and is back at the next start.
    pub keep_drafts: bool,
}

impl Default for DocumentsSettings {
    fn default() -> Self {
        Self { keep_drafts: true }
    }
}

/// Global only, read once at start.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RenderingSettings {
    /// Start with `WEBKIT_DISABLE_DMABUF_RENDERER=1`, the cure for a blank or garbled window on
    /// some GPUs and drivers.
    pub safe: bool,
}

/// `System` follows the desktop's preference: light when it states none, dark when there is no
/// portal to ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    Dark,
    Light,
    #[default]
    System,
}

impl ThemePreference {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            "system" => Some(Self::System),
            _ => None,
        }
    }
}

/// A setting with fixed words, as they are in the file.
macro_rules! words {
    ($(#[$doc:meta])* $name:ident { $first:ident = $first_word:literal $(, $variant:ident = $word:literal)* $(,)? }) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
        pub enum $name {
            #[default]
            #[serde(rename = $first_word)]
            $first,
            $(#[serde(rename = $word)] $variant,)*
        }

        impl $name {
            pub const ALL: &'static [Self] = &[Self::$first $(, Self::$variant)*];

            pub fn name(self) -> &'static str {
                match self {
                    Self::$first => $first_word,
                    $(Self::$variant => $word,)*
                }
            }

            pub fn parse(value: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|v| v.name() == value)
            }

            /// `"a", "b" or "c"`, for a refusal.
            pub fn choices() -> String {
                let all: Vec<String> = Self::ALL.iter().map(|v| format!("\"{}\"", v.name())).collect();
                let (last, rest) = all.split_last().expect("never empty");
                format!("{} or {last}", rest.join(", "))
            }
        }
    };
}

words! {
    /// The palette used when the theme is dark.
    DarkPalette { Dark = "dark", Soft = "soft", Black = "black" }
}
words! {
    /// The palette used when the theme is light.
    LightPalette { Light = "light", Warm = "warm" }
}
words! {
    Accent {
        Blue = "blue", Green = "green", Violet = "violet", Orange = "orange", Pink = "pink", Grey = "grey",
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    pub theme: ThemePreference,
    pub dark_palette: DarkPalette,
    pub light_palette: LightPalette,
    pub accent: Accent,
    /// Every window's zoom in percent.
    pub zoom: u32,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: ThemePreference::default(),
            dark_palette: DarkPalette::default(),
            light_palette: LightPalette::default(),
            accent: Accent::default(),
            zoom: ZOOM_DEFAULT,
        }
    }
}

/// What starts programs is global only, but for `terminal.agent`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSettings {
    /// With the official installer, when it is missing.
    pub auto_install: bool,
    /// Type the "read the worklog and continue" line when Claude Code starts.
    pub resume_from_worklog: bool,
    pub notify_waiting: NotifyWaiting,
    /// News from Anthropic in the Claude widget; off, Kodare asks no server for them.
    pub news: bool,
    /// What Claude Code may do as the 5-hour and 7-day quotas fill up.
    pub usage_rules: UsageRules,
    /// Beside the main session, whatever the usage.
    pub max_agents: MaxAgents,
    /// When an idle Claude Code is asked to save its status.
    pub pause_after_minutes: PauseAfter,
    /// When one that is quiet is asked to take the next work, with the user away (`kodare_terminals::keep_going`).
    pub keep_going_after_minutes: PauseAfter,
}

impl Default for ClaudeSettings {
    fn default() -> Self {
        Self {
            auto_install: true,
            resume_from_worklog: true,
            notify_waiting: NotifyWaiting::default(),
            news: false,
            usage_rules: UsageRules::default(),
            max_agents: MaxAgents::NONE,
            pause_after_minutes: PauseAfter::Minutes(10),
            keep_going_after_minutes: PauseAfter::Never(Never::Off),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSetting {
    pub id: String,
    pub visible: bool,
}

/// Every known widget once, in the configured order.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    pub widgets: Vec<WidgetSetting>,
}

/// GitHub's characters only: each part 1–100 letters, digits, `-`, `_` or `.`; not `.` or `..`, not
/// starting with `-`.
pub fn valid_github_repo(repo: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty()
            && p.len() <= 100
            && p != "."
            && p != ".."
            && !p.starts_with('-')
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    matches!(repo.split_once('/'), Some((o, n)) if part(o) && part(n))
}

impl Default for WorkspaceSettings {
    fn default() -> Self {
        Self {
            widgets: WIDGET_IDS
                .iter()
                .map(|id| WidgetSetting {
                    id: (*id).to_owned(),
                    visible: !WIDGETS_OFF_BY_DEFAULT.contains(id),
                })
                .collect(),
        }
    }
}

/// Global only.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraSettings {
    /// `https://` only.
    pub url: Option<String>,
    pub email: Option<String>,
    /// A project's own query, instead of the built "assigned to me" one.
    pub jql: Option<String>,
}

/// Action → keys ("Ctrl+Shift+B"; for `selectProject` the modifiers only; "" turns the shortcut
/// off). Actions not listed keep their defaults.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardSettings {
    pub shortcuts: BTreeMap<String, String>,
}

/// Their saved keys are ignored when settings load.
const REMOVED_SHORTCUT_IDS: &[&str] = &["reopenDocument"];

/// Must match `SHORTCUT_IDS` in src/state/shortcuts.ts.
pub const SHORTCUT_IDS: &[&str] = &[
    "toggleExplorer",
    "toggleDocuments",
    "openFolder",
    "previousProject",
    "nextProject",
    "selectProject",
    "zoomTerminal",
    "focusClaude",
    "focusPersonal",
    "restartShell",
    "clearTerminal",
    "focusExplorer",
    "focusDocuments",
    "showFiles",
    "showWorkspace",
    "showTasks",
    "showDecisions",
    "nextPanel",
    "previousPanel",
    "toggleFullscreen",
    "fontBigger",
    "fontSmaller",
    "fontReset",
    "zoomIn",
    "zoomOut",
    "zoomReset",
    "newDocument",
    "quickOpen",
    "shortcutList",
    "searchInFiles",
    "openSettings",
    "nextDecision",
    "decisionInbox",
    "documentsWindow",
    "usageRules",
    "saveDocument",
    "saveDocumentAs",
    "saveAllDocuments",
    "closeDocument",
    "nextDocument",
    "previousDocument",
    "toggleEditMode",
];

/// "Mod+…+Key" (for `selectProject` modifiers only); empty turns it off. None: they can be used.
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
    // Without Ctrl, Alt or Meta it would be taken from every text field and terminal; only the
    // function keys may stand alone.
    if !all.iter().any(|m| matches!(*m, "Ctrl" | "Alt" | "Meta")) && !is_function_key(key) {
        return Some("needs Ctrl, Alt or Meta (only F1 to F24 may be used alone)".into());
    }
    None
}

/// The keys a shortcut may use without Ctrl, Alt or Meta.
pub fn is_function_key(key: &str) -> bool {
    key.strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n) && !key[1..].starts_with('0'))
}

pub const JQL_MAX: usize = 2000;

/// An upper-case letter, then upper-case letters, digits or `_`; 2..=10 characters.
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
    pub claude: ClaudeSettings,
    pub workspace: WorkspaceSettings,
    pub jira: JiraSettings,
    pub keyboard: KeyboardSettings,
    pub documents: DocumentsSettings,
    pub appearance: AppearanceSettings,
    pub rendering: RenderingSettings,
    pub pictures: PicturesSettings,
    pub tasks: TaskRules,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAiWorkspace {
    /// Relative to the project root or absolute. Untrusted: a path that is not a plain name inside
    /// the root is used only once the user confirmed it ([`crate::aiws`]).
    pub directory: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub explorer: ExplorerSettings,
    pub ai_workspace: ProjectAiWorkspace,
    /// `None` keeps the global value.
    pub widgets: Option<Vec<WidgetSetting>>,
    pub jira_url: Option<String>,
    pub jira_email: Option<String>,
    pub jira_jql: Option<String>,
    /// `None` keeps the global value.
    pub max_agents: Option<MaxAgents>,
    /// `None` keeps the global value.
    pub keep_going_after_minutes: Option<PauseAfter>,
    /// `None` keeps the global value.
    pub on_close: Option<OnClose>,
    /// `None` keeps the global value.
    pub agent: Option<AgentId>,
    pub tasks: OwnTaskRules,
    /// Whether the file sets `explorer.exclude`: an empty list wins over config.json's too.
    #[serde(skip)]
    pub exclude_set: bool,
}

/// As Settings › Project shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedConfig {
    pub exclude: Vec<String>,
    pub max_agents: Option<MaxAgents>,
    pub keep_going_after_minutes: Option<PauseAfter>,
    pub on_close: Option<OnClose>,
    pub agent: Option<AgentId>,
    pub tasks: OwnTaskRules,
    /// Whether Git sees `config.json`, and the offered change of `.kodare/.gitignore` when it does
    /// not.
    pub gitignore: crate::project::gitignore::GitignoreStatus,
    /// What of `.kodare/` is shared in Git, chosen per folder, when the AI workspace is there; the
    /// `gitignore` offer then does not apply.
    pub layout: Option<crate::project::layout::ShareStatus>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveSettings {
    pub terminal: TerminalSettings,
    pub explorer: ExplorerSettings,
    pub ai_workspace: EffectiveAiWorkspace,
    pub claude: ClaudeSettings,
    pub workspace: WorkspaceSettings,
    pub jira: JiraSettings,
    pub keyboard: KeyboardSettings,
    pub documents: DocumentsSettings,
    pub appearance: AppearanceSettings,
    pub rendering: RenderingSettings,
    pub pictures: PicturesSettings,
    pub tasks: TaskRules,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveAiWorkspace {
    pub project_directory: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsLoaded {
    pub settings: EffectiveSettings,
    pub notices: Vec<String>,
    /// SHA-256 of the global file as it was read: the baseline a write passes back, so a file
    /// changed meanwhile is not written over.
    pub global_version: Option<String>,
    /// The project's file, as `global_version`.
    pub project_version: Option<String>,
    /// Null without a project.
    pub shared: Option<SharedConfig>,
}

pub fn global_settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join(SETTINGS_FILE)
}

pub fn project_settings_path(root: &Path) -> PathBuf {
    root.join(crate::project::registry::KODARE_DIR)
        .join(SETTINGS_FILE)
}

pub fn shared_config_path(root: &Path) -> PathBuf {
    root.join(crate::project::registry::KODARE_DIR)
        .join(SHARED_CONFIG_FILE)
}

/// The AI workspace folder only as a relative path inside the project; the reader checks other
/// shareable keys. None: it can be.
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

/// Reads typed values key by key: a wrong one falls back to its default on its own, with a notice
/// naming the file and the key. The app's writes check a patched file with it too.
pub struct Reader<'a> {
    root: serde_json::Value,
    file: String,
    notices: &'a mut Vec<String>,
    /// Reported as "must be an object", once each.
    bad_parents: HashSet<String>,
    /// They take the previous value if there is one.
    rejected: HashSet<String>,
    /// Notices by key: what a write that sets the key reports.
    problems: HashMap<String, Vec<String>>,
    /// Whether settings read earlier in this session exist for this file (live reload).
    keeps_previous: bool,
}

impl<'a> Reader<'a> {
    /// None: missing or unusable, which has its notice.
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
                problems: HashMap::new(),
                keeps_previous: false,
            }),
            None if unusable => None, // missing or unusable (already noticed)
            None if !path.exists() => None,
            _ => {
                notices.push(format!(
                    "{file} must contain a JSON object. Using default settings."
                ));
                None
            }
        }
    }

    pub fn of_value(root: serde_json::Value, file: String, notices: &'a mut Vec<String>) -> Self {
        Self {
            root,
            file,
            notices,
            bad_parents: HashSet::new(),
            rejected: HashSet::new(),
            problems: HashMap::new(),
            keeps_previous: false,
        }
    }

    fn note(&mut self, key: &str, notice: String) {
        self.problems
            .entry(key.to_owned())
            .or_default()
            .push(notice.clone());
        self.notices.push(notice);
    }

    /// Empty: the reader used the value as given. A write refuses a key with any.
    pub fn problems_with(&self, key: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for (k, notices) in &self.problems {
            if k == key || key.starts_with(&format!("{k}.")) {
                out.extend(notices.iter().cloned());
            }
        }
        out
    }

    /// Unknown ids and repeats are dropped with a notice; widgets not listed follow in their
    /// default order, shown.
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
                Ok(w) if RETIRED_WIDGETS.contains(&w.id.as_str()) => {}
                Ok(w) => ignored.push(format!("\"{}\"", w.id)),
                Err(_) => ignored.push(item.to_string()),
            }
        }
        if !ignored.is_empty() {
            let notice = format!(
                "{}: workspace.widgets entries ignored (each must be {{\"id\": a known widget, \"visible\": true or false}}, once): {}.",
                self.file,
                ignored.join(", ")
            );
            self.note("workspace.widgets", notice);
        }
        for id in WIDGET_IDS {
            if !widgets.iter().any(|w| w.id == *id) {
                widgets.push(WidgetSetting {
                    id: (*id).to_owned(),
                    visible: !WIDGETS_OFF_BY_DEFAULT.contains(id),
                });
            }
        }
        Some(widgets)
    }

    /// One that cannot be used is left out and named; the others count.
    fn shortcuts(&mut self) -> Option<BTreeMap<String, String>> {
        let key = "keyboard.shortcuts";
        let items = self.get::<BTreeMap<String, serde_json::Value>>(key, "an object of strings")?;
        let mut shortcuts = BTreeMap::new();
        let mut ignored = Vec::new();
        for (action, keys) in items {
            if REMOVED_SHORTCUT_IDS.contains(&action.as_str()) {
                continue;
            }
            let problem = match &keys {
                _ if !SHORTCUT_IDS.contains(&action.as_str()) => Some("is not a shortcut".into()),
                serde_json::Value::String(keys) => shortcut_problem(&action, keys),
                _ => Some("must be a text".into()),
            };
            match (problem, keys) {
                (None, serde_json::Value::String(keys)) => {
                    shortcuts.insert(action, keys);
                }
                (problem, _) => ignored.push(format!("{action} {}", problem.unwrap_or_default())),
            }
        }
        if !ignored.is_empty() {
            let notice = format!("{}: {key} ignored: {}.", self.file, ignored.join("; "));
            self.note(key, notice);
        }
        Some(shortcuts)
    }

    /// One line of printable text. Jira checks the query itself; it can only search.
    fn jira_jql(&mut self) -> Option<String> {
        let jql = self.non_empty_string("jira.jql")?;
        if jql.chars().count() > JQL_MAX || jql.chars().any(char::is_control) {
            self.reject(
                "jira.jql",
                &format!("must be one line of at most {JQL_MAX} characters"),
            );
            return None;
        }
        Some(jql.trim().to_owned())
    }

    /// `https://` with a host.
    fn jira_url(&mut self) -> Option<String> {
        let url = self.non_empty_string("jira.url")?;
        let host = url.strip_prefix("https://").unwrap_or("");
        let host = host.split(['/', '?', '#']).next().unwrap_or("");
        // The host the request will go to must be the host as written: a WHATWG parser reads `\` as
        // `/`, so `https://evil\.atlassian.net` would send the token to `evil`.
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

    fn jira_email(&mut self) -> Option<String> {
        let email = self.non_empty_string("jira.email")?;
        if !email.contains('@') || email.chars().any(char::is_whitespace) {
            self.reject("jira.email", "must be an e-mail address");
            return None;
        }
        Some(email)
    }

    /// A set that makes no sense is not used in part.
    fn usage_rules(&mut self) -> Option<UsageRules> {
        let key = "claude.usageRules";
        let value = self.lookup(key)?.clone();
        match serde_json::from_value::<UsageRules>(value) {
            Ok(rules) => match rules.problem() {
                None => Some(rules),
                Some(problem) => {
                    self.reject(key, &format!("is not usable: {problem}"));
                    None
                }
            },
            Err(e) => {
                self.reject(key, &format!("is not a set of usage rules ({e})"));
                None
            }
        }
    }

    fn max_agents(&mut self) -> Option<MaxAgents> {
        let key = "claude.maxAgents";
        let value = self.lookup(key)?.clone();
        let max = serde_json::from_value::<MaxAgents>(value)
            .ok()
            .filter(|m| m.limit().is_none_or(|n| n <= MAX_AGENTS));
        if max.is_none() {
            self.reject(
                key,
                &format!("must be a whole number from 0 to {MAX_AGENTS}, or \"none\""),
            );
        }
        max
    }

    fn minutes(&mut self, key: &str) -> Option<PauseAfter> {
        let value = self.lookup(key)?.clone();
        let after = serde_json::from_value::<PauseAfter>(value)
            .ok()
            .filter(|p| match p {
                PauseAfter::Minutes(m) => (1..=PAUSE_MINUTES_MAX).contains(m),
                PauseAfter::Never(_) => true,
            });
        if after.is_none() {
            self.reject(
                key,
                &format!("must be a whole number from 1 to {PAUSE_MINUTES_MAX}, or \"off\""),
            );
        }
        after
    }

    fn keep_days(&mut self) -> Option<KeepDays> {
        let key = "pictures.keepDays";
        let value = self.lookup(key)?.clone();
        let keep = serde_json::from_value::<KeepDays>(value)
            .ok()
            .filter(|k| match k {
                KeepDays::Days(d) => (1..=KEEP_DAYS_MAX).contains(d),
                KeepDays::Never(_) => true,
            });
        if keep.is_none() {
            self.reject(
                key,
                &format!("must be a whole number from 1 to {KEEP_DAYS_MAX}, or \"off\""),
            );
        }
        keep
    }

    fn on_close(&mut self) -> Option<OnClose> {
        self.get("terminal.onClose", "\"ask\", \"keep\" or \"end\"")
    }

    /// One of a later version is not started as another: the value is refused, and the one below it holds.
    fn agent(&mut self) -> Option<AgentId> {
        let key = "terminal.agent";
        let agent = self.get(key, "the name of an agent")?;
        if agent == AgentId::Unknown {
            self.reject(
                key,
                "names an agent that this version of Kodare does not know",
            );
            return None;
        }
        Some(agent)
    }

    fn task_rules(&mut self) -> OwnTaskRules {
        let mut own = OwnTaskRules::default();
        let key = "tasks.inProgressPerAgent";
        let number = format!("a whole number from 1 to {MAX_PER_AGENT}");
        match self.get::<u32>(key, &number) {
            Some(n) if !(1..=MAX_PER_AGENT).contains(&n) => {
                self.reject(key, &format!("must be {number}"));
            }
            n => own.in_progress_per_agent = n,
        }
        let who = "\"user\" or \"claude\"";
        own.in_review_by = self.get::<Who>("tasks.inReviewBy", who);
        own.reorder_by = self.get::<Who>("tasks.reorderBy", who);
        own.unusable = self.task_rules_unusable();
        own
    }

    /// A value that cannot be used, or a key that is one of the rules in all likelihood. Another
    /// unknown key may be a later version's.
    fn task_rules_unusable(&self) -> bool {
        KEYS.iter()
            .map(|(key, ..)| *key)
            .filter(|key| key.starts_with(TASKS))
            .any(|key| self.failed(key) || self.root.get(key).is_some())
            || self
                .unknown(TASKS)
                .iter()
                .any(|key| closest_known(key).is_some())
    }

    /// Where a project's value may lead is decided when it is used, not here.
    fn ai_workspace_directory(&mut self, key: &str) -> Option<String> {
        let dir: String = self.get(key, "a string")?;
        match crate::aiws::resolve::value_problem(&dir, crate::xdg::home().as_deref()) {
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

    /// Absent or `null`: None without a notice. A parent that is not an object is reported once.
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
                        let notice = format!(
                            "{}: {parent} must be an object; its settings {fallback}.",
                            self.file
                        );
                        // As `note`, field by field: `v` still borrows the root.
                        self.problems
                            .entry(parent)
                            .or_default()
                            .push(notice.clone());
                        self.notices.push(notice);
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
        let notice = format!("{}: {key} {why}; {fallback}.", self.file);
        self.note(key, notice);
    }

    /// Whether `key` was given but could not be used.
    fn failed(&self, key: &str) -> bool {
        self.rejected.contains(key)
            || self
                .bad_parents
                .iter()
                .any(|p| key.starts_with(&format!("{p}.")))
    }

    /// None: absent or not an array. Empty or non-string entries are dropped one by one with a
    /// notice.
    fn exclude(&mut self) -> Option<Vec<String>> {
        let items =
            self.get::<Vec<serde_json::Value>>("explorer.exclude", "an array of strings")?;
        let before = items.len();
        let patterns: Vec<String> = items
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .filter(|p| !p.trim().is_empty())
            .collect();
        if patterns.len() != before {
            let notice = format!(
                "{}: empty or non-string entries in explorer.exclude were ignored.",
                self.file
            );
            self.note("explorer.exclude", notice);
        }
        // Bounded, so a hostile project file cannot make the compiled set too large to build.
        let mut patterns = patterns;
        if patterns.len() > MAX_EXCLUDE_PATTERNS
            || patterns.iter().any(|p| p.len() > MAX_EXCLUDE_LEN)
        {
            let notice = format!(
                "{}: explorer.exclude keeps at most {MAX_EXCLUDE_PATTERNS} patterns of at most \
                 {MAX_EXCLUDE_LEN} characters; the rest were ignored.",
                self.file
            );
            self.note("explorer.exclude", notice);
            patterns.retain(|p| p.len() <= MAX_EXCLUDE_LEN);
            patterns.truncate(MAX_EXCLUDE_PATTERNS);
        }
        let patterns = patterns
            .into_iter()
            .filter(|p| match crate::fs::exclude::check_pattern(p) {
                Ok(()) => true,
                Err(why) => {
                    let notice = format!(
                        "{}: explorer.exclude pattern \"{p}\" was ignored: {why}.",
                        self.file
                    );
                    self.note("explorer.exclude", notice);
                    false
                }
            })
            .collect();
        Some(patterns)
    }

    /// An empty one is rejected with a notice.
    fn non_empty_string(&mut self, key: &str) -> Option<String> {
        let s: String = self.get(key, "a string")?;
        if s.trim().is_empty() {
            self.reject(key, "is empty");
            return None;
        }
        Some(s)
    }

    /// Keys inside a known section that Kodare does not know, such as `terminal.fontSzie`. Unknown
    /// top-level names stay silent: they may belong to a later version or another tool.
    fn report_unknown(&mut self, within: &str) {
        for key in self.unknown(within) {
            let hint = closest_known(&key)
                .map(|k| format!(" (did you mean {k}?)"))
                .unwrap_or_default();
            self.notices.push(format!(
                "{}: {key} is not a Kodare setting; ignored{hint}.",
                self.file
            ));
        }
    }

    fn unknown(&self, within: &str) -> Vec<String> {
        let mut unknown = Vec::new();
        if let Some(root) = self.root.as_object() {
            unknown_keys(root, "", &mut unknown);
        }
        unknown.retain(|key| key.starts_with(within));
        unknown
    }

    /// Known keys in the wrong file, and flat keys.
    fn report_ignored(&mut self, misplaced: &[&str], belongs_in: &str) {
        for key in misplaced {
            if self.lookup(key).is_some() {
                self.notices.push(format!(
                    "{}: {key} is only read from {belongs_in}; ignored here.",
                    self.file
                ));
            }
        }
        self.report_flat("");
    }

    /// Dotted top-level keys like `"terminal.fontSize"`, which are not read.
    fn report_flat(&mut self, within: &str) {
        let flat: Vec<String> = self
            .root
            .as_object()
            .map(|o| {
                o.keys()
                    .filter(|k| k.starts_with(within) && KEYS.iter().any(|(known, ..)| known == k))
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

/// In the right file or not.
fn known_keys() -> impl Iterator<Item = &'static str> {
    KEYS.iter()
        .map(|(key, ..)| *key)
        .chain(SECRETS.iter().copied())
}

fn is_section(prefix: &str) -> bool {
    known_keys().any(|k| {
        k.strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('.'))
    })
}

/// A known key's value is not looked into: `keyboard.shortcuts` holds actions, checked when it is
/// read.
fn unknown_keys(
    obj: &serde_json::Map<String, serde_json::Value>,
    prefix: &str,
    out: &mut Vec<String>,
) {
    for (name, value) in obj {
        let key = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}.{name}")
        };
        if known_keys().any(|k| k == key) || RETIRED_KEYS.contains(&key.as_str()) {
            continue;
        }
        let retired_section = RETIRED_KEYS
            .iter()
            .any(|k| k.strip_prefix(&key).is_some_and(|r| r.starts_with('.')));
        if is_section(&key) || retired_section {
            // A section that is not an object is reported when its keys are read.
            if let Some(inner) = value.as_object() {
                unknown_keys(inner, &key, out);
            }
        } else if !prefix.is_empty() {
            out.push(key);
        }
    }
}

/// In the same section, at most two edits away, ignoring case.
fn closest_known(key: &str) -> Option<&'static str> {
    let (section, name) = key.rsplit_once('.')?;
    let name = name.to_ascii_lowercase();
    known_keys()
        .filter_map(|k| {
            let (s, n) = k.rsplit_once('.')?;
            (s == section).then(|| (edit_distance(&name, &n.to_ascii_lowercase()), k))
        })
        .filter(|(d, _)| *d <= 2)
        .min_by_key(|(d, _)| *d)
        .map(|(_, k)| k)
}

/// Levenshtein, by characters.
fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let next = (row[j + 1] + 1)
                .min(row[j] + 1)
                .min(prev + usize::from(ca != *cb));
            prev = row[j + 1];
            row[j + 1] = next;
        }
    }
    row[b.len()]
}

macro_rules! keep_previous {
    ($r:expr, $s:expr, $p:expr; $($key:literal => $($field:ident).+),+ $(,)?) => {$(
        if $r.failed($key) {
            $s$(.$field)+ = $p$(.$field)+;
        }
    )+};
}

pub fn load_global(path: &Path, notices: &mut Vec<String>) -> GlobalSettings {
    let mut s = GlobalSettings::default();
    let before = notices.len();
    let previous = last_good(path).and_then(|g| g.global);
    let Some(mut r) = Reader::open(path, Source::Config, notices) else {
        if notices.len() == before {
            // Nothing older comes back if the file is broken later.
            forget(path);
        } else {
            // An edit that broke the file keeps the settings it had, but not the automatic
            // installer: the edit may have been turning it off.
            if let Some(mut previous) = previous {
                notices.push(kept(path));
                previous.claude.auto_install = false;
                return previous;
            }
            // Fail closed: an existing file that cannot be used must not turn on what the user may
            // have turned off.
            s.claude.auto_install = false;
            s.documents.keep_drafts = false;
            s.pictures.keep_days = KeepDays::Never(Never::Off);
            s.tasks = TaskRules::STRICTEST;
        }
        return s;
    };
    r.keeps_previous = previous.is_some();
    read_global_keys(&mut r, &mut s);
    let misplaced: Vec<&str> = project_only()
        .into_iter()
        .filter(|key| !RETIRED_GLOBAL.contains(key))
        .collect();
    r.report_ignored(&misplaced, "a project's .kodare/settings.json");
    r.report_unknown("");
    // Never the installer's, which must not run on a stale value.
    if let Some(p) = previous {
        keep_previous!(r, s, p;
            "terminal.fontSize" => terminal.font_size,
            "terminal.service" => terminal.service,
            "terminal.onClose" => terminal.on_close,
            "terminal.agent" => terminal.agent,
        );
        keep_previous!(r, s, p;
            "claude.resumeFromWorklog" => claude.resume_from_worklog,
        );
        keep_previous!(r, s, p;
            "claude.notifyWaiting" => claude.notify_waiting,
            "claude.news" => claude.news,
            "claude.usageRules" => claude.usage_rules,
            "claude.maxAgents" => claude.max_agents,
            "claude.pauseAfterMinutes" => claude.pause_after_minutes,
            "claude.keepGoingAfterMinutes" => claude.keep_going_after_minutes,
            "pictures.keepDays" => pictures.keep_days,
            "workspace.widgets" => workspace.widgets,
            "keyboard.shortcuts" => keyboard.shortcuts,
            "documents.keepDrafts" => documents.keep_drafts,
            "appearance.theme" => appearance.theme,
            "appearance.darkPalette" => appearance.dark_palette,
            "appearance.lightPalette" => appearance.light_palette,
            "appearance.accent" => appearance.accent,
            "appearance.zoom" => appearance.zoom,
            "rendering.safe" => rendering.safe,
            "jira.url" => jira.url,
            "jira.email" => jira.email,
        );
        if r.task_rules_unusable() {
            s.tasks = p.tasks;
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
    if let Some(resume) = r.get::<bool>("claude.resumeFromWorklog", "true or false") {
        s.claude.resume_from_worklog = resume;
    }
    let notify = "\"questions\", \"all\" or \"off\"";
    if let Some(notify) = r.get("claude.notifyWaiting", notify) {
        s.claude.notify_waiting = notify;
    }
    if let Some(news) = r.get::<bool>("claude.news", "true or false") {
        s.claude.news = news;
    }
    if let Some(rules) = r.usage_rules() {
        s.claude.usage_rules = rules;
    }
    if let Some(max) = r.max_agents() {
        s.claude.max_agents = max;
    }
    if let Some(after) = r.minutes("claude.pauseAfterMinutes") {
        s.claude.pause_after_minutes = after;
    }
    if let Some(after) = r.minutes("claude.keepGoingAfterMinutes") {
        s.claude.keep_going_after_minutes = after;
    }
    // A present but invalid value removes nothing.
    let keep_given = r.lookup("pictures.keepDays").is_some();
    match r.keep_days() {
        Some(keep) => s.pictures.keep_days = keep,
        None if keep_given || r.bad_parents.contains("pictures") => {
            s.pictures.keep_days = KeepDays::Never(Never::Off);
        }
        None => {}
    }
    // A present but invalid value means "not true": fail closed.
    let install_given = r.lookup("claude.autoInstall").is_some();
    match r.get::<bool>("claude.autoInstall", "true or false") {
        Some(install) => s.claude.auto_install = install,
        None if install_given || r.bad_parents.contains("claude") => s.claude.auto_install = false,
        None => {}
    }
    if let Some(widgets) = r.widgets() {
        s.workspace.widgets = widgets;
    }
    let keep_given = r.lookup("documents.keepDrafts").is_some();
    match r.get::<bool>("documents.keepDrafts", "true or false") {
        Some(keep) => s.documents.keep_drafts = keep,
        None if keep_given || r.bad_parents.contains("documents") => {
            s.documents.keep_drafts = false;
        }
        None => {}
    }
    if let Some(service) = r.get::<bool>("terminal.service", "true or false") {
        s.terminal.service = service;
    }
    if let Some(on_close) = r.on_close() {
        s.terminal.on_close = on_close;
    }
    if let Some(agent) = r.agent() {
        s.terminal.agent = agent;
    }
    if let Some(safe) = r.get::<bool>("rendering.safe", "true or false") {
        s.rendering.safe = safe;
    }
    read_look_keys(r, s);
    const THEMES: &str = "\"dark\", \"light\" or \"system\"";
    if let Some(theme) = r.get::<String>("appearance.theme", THEMES) {
        match ThemePreference::parse(&theme) {
            Some(t) => s.appearance.theme = t,
            None => r.reject("appearance.theme", &format!("must be {THEMES}")),
        }
    }
    macro_rules! word {
        ($key:literal, $field:ident, $kind:ident) => {
            if let Some(value) = r.get::<String>($key, &$kind::choices()) {
                match $kind::parse(&value) {
                    Some(v) => s.appearance.$field = v,
                    None => r.reject($key, &format!("must be {}", $kind::choices())),
                }
            }
        };
    }
    word!("appearance.darkPalette", dark_palette, DarkPalette);
    word!("appearance.lightPalette", light_palette, LightPalette);
    word!("appearance.accent", accent, Accent);
    if let Some(map) = r.shortcuts() {
        s.keyboard.shortcuts = map;
    }
    s.jira.url = r.jira_url();
    s.jira.email = r.jira_email();
    s.tasks = TaskRules::default().with(&r.task_rules(), true);
    r.report_secrets();
}

/// Each falls back on its own.
fn read_look_keys(r: &mut Reader<'_>, s: &mut GlobalSettings) {
    if let Some(zoom) = r.get::<u32>("appearance.zoom", "a whole number of percent") {
        if (ZOOM_MIN..=ZOOM_MAX).contains(&zoom) {
            s.appearance.zoom = zoom;
        } else {
            r.reject(
                "appearance.zoom",
                &format!("must be between {ZOOM_MIN} and {ZOOM_MAX} (percent)"),
            );
        }
    }
}

/// Per path: a file broken by an edit keeps them.
#[derive(Clone, Default)]
struct Remembered {
    global: Option<GlobalSettings>,
    project: Option<ProjectSettings>,
}

static LAST_GOOD: std::sync::LazyLock<std::sync::Mutex<HashMap<PathBuf, Remembered>>> =
    std::sync::LazyLock::new(Default::default);

fn kept(path: &Path) -> String {
    format!(
        "{}: the previous settings stay in use until the file is fixed.",
        path.display()
    )
}

/// The file is gone, or its project closed.
pub fn forget(path: &Path) {
    crate::sync::lock(&LAST_GOOD).remove(path);
}

fn remember(path: &Path, value: Remembered) {
    crate::sync::lock(&LAST_GOOD).insert(path.to_owned(), value);
}

fn last_good(path: &Path) -> Option<Remembered> {
    crate::sync::lock(&LAST_GOOD).get(path).cloned()
}

/// Why a project's settings are not read at all.
fn linked_dir(root: &Path) -> Option<String> {
    let dir = root.join(crate::project::registry::KODARE_DIR);
    fs::symlink_metadata(&dir)
        .is_ok_and(|m| m.file_type().is_symlink())
        .then(|| {
            format!(
                "{} is a symbolic link; project settings ignored.",
                dir.display()
            )
        })
}

/// `config.json` with the local `settings.json` over it. Neither a symlinked `.kodare` nor a
/// symlinked file is followed.
pub fn load_project(root: &Path, notices: &mut Vec<String>) -> ProjectSettings {
    if let Some(why) = linked_dir(root) {
        notices.push(why);
        let mut s = ProjectSettings::default();
        s.tasks.unusable = true;
        return s;
    }
    let shared = load_shared(root, notices);
    let mut local = load_local(root, notices);
    local.jira_url = local.jira_url.or(shared.jira_url);
    local.jira_jql = local.jira_jql.or(shared.jira_jql);
    local.widgets = local.widgets.or(shared.widgets);
    local.ai_workspace.directory = local
        .ai_workspace
        .directory
        .or(shared.ai_workspace.directory);
    // The local file's list when it sets one, else config.json's.
    if !local.exclude_set && shared.exclude_set {
        local.explorer.exclude = shared.explorer.exclude;
        local.exclude_set = true;
    }
    local
}

/// The project settings file that keeps `aiWorkspace.directory` from being known. [`load_project`]
/// goes on with the default there, which a caller without a window to show the notice must not.
pub fn unusable_ai_workspace_file(root: &Path) -> Option<PathBuf> {
    for path in [project_settings_path(root), shared_config_path(root)] {
        let mut notices = Vec::new();
        let named = Reader::open(&path, Source::Project, &mut notices)
            .and_then(|mut r| r.ai_workspace_directory("aiWorkspace.directory"));
        if named.is_some() {
            return None;
        }
        if !notices.is_empty() {
            return Some(path);
        }
    }
    None
}

/// Untrusted like the local file: a Jira site or an AI workspace it names needs the same project
/// trust and confirmations.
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
    r.report_unknown("");
    if let Some(p) = previous {
        keep_previous!(r, s, p;
            "workspace.widgets" => widgets,
            "jira.url" => jira_url,
            "jira.jql" => jira_jql,
            "aiWorkspace.directory" => ai_workspace.directory,
        );
        if r.failed("explorer.exclude") {
            s.explorer.exclude = p.explorer.exclude;
            s.exclude_set = p.exclude_set;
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

/// Every other known key is reported and ignored.
pub fn read_shared_keys(r: &mut Reader, s: &mut ProjectSettings) {
    s.widgets = r.widgets();
    s.jira_url = r.jira_url();
    s.jira_jql = r.jira_jql();
    if let Some(dir) = r.ai_workspace_directory("aiWorkspace.directory") {
        match shared_value_problem("aiWorkspace.directory", &serde_json::json!(dir)) {
            None => s.ai_workspace.directory = Some(dir),
            Some(problem) => r.reject("aiWorkspace.directory", &problem),
        }
    }
    if let Some(exclude) = r.exclude() {
        s.explorer.exclude = exclude;
        s.exclude_set = true;
    }
    let local_only = keys_where(|scope, shareable| {
        matches!(scope, Scope::Project | Scope::Override) && !shareable
    });
    for key in local_only {
        if r.lookup(key).is_some() {
            r.notices.push(format!(
                "{}: {key} is not shared through config.json (it belongs in .kodare/settings.json, on this machine); ignored here.",
                r.file
            ));
        }
    }
    r.report_ignored(&misplaced_in_project(), "global settings");
    r.report_secrets();
}

/// The caller has checked the `.kodare` folder.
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
        } else {
            s.tasks.unusable = true;
        }
        return s;
    };
    r.keeps_previous = previous.is_some();
    read_project_keys(&mut r, &mut s);
    r.report_ignored(&misplaced_in_project(), "global settings");
    r.report_unknown("");
    r.report_secrets();
    if let Some(p) = previous {
        if r.failed("explorer.exclude") {
            s.explorer.exclude = p.explorer.exclude;
            s.exclude_set = p.exclude_set;
        }
        keep_previous!(r, s, p;
            "aiWorkspace.directory" => ai_workspace.directory,
            "workspace.widgets" => widgets,
            "jira.url" => jira_url,
            "jira.email" => jira_email,
            "jira.jql" => jira_jql,
            "claude.maxAgents" => max_agents,
            "claude.keepGoingAfterMinutes" => keep_going_after_minutes,
            "terminal.onClose" => on_close,
            "terminal.agent" => agent,
        );
        if s.tasks.unusable {
            s.tasks = p.tasks;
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

pub fn read_project_keys(r: &mut Reader, s: &mut ProjectSettings) {
    if let Some(exclude) = r.exclude() {
        s.explorer.exclude = exclude;
        s.exclude_set = true;
    }
    s.ai_workspace.directory = r.ai_workspace_directory("aiWorkspace.directory");
    s.widgets = r.widgets();
    s.jira_url = r.jira_url();
    s.jira_email = r.jira_email();
    s.jira_jql = r.jira_jql();
    s.max_agents = r.max_agents();
    s.keep_going_after_minutes = r.minutes("claude.keepGoingAfterMinutes");
    s.on_close = r.on_close();
    s.agent = r.agent();
    s.tasks = r.task_rules();
}

/// `claude.maxAgents`, `claude.keepGoingAfterMinutes`, `terminal.onClose`, `terminal.agent` and the task rules stay the global ones: what a project may
/// change in them depends on whether it is trusted ([`load`]).
pub fn merge(global: GlobalSettings, project: Option<ProjectSettings>) -> EffectiveSettings {
    let mut explorer = ExplorerSettings::default();
    let mut project_directory = None;
    let mut workspace = global.workspace;
    let mut jira = global.jira;
    if let Some(p) = project {
        if let Some(widgets) = p.widgets {
            workspace.widgets = widgets;
        }
        if let Some(url) = p.jira_url {
            jira.url = Some(url);
        }
        if let Some(email) = p.jira_email {
            jira.email = Some(email);
        }
        jira.jql = p.jira_jql;
        explorer = p.explorer;
        project_directory = p.ai_workspace.directory;
    }
    EffectiveSettings {
        terminal: global.terminal,
        explorer,
        ai_workspace: EffectiveAiWorkspace { project_directory },
        claude: global.claude,
        workspace,
        jira,
        keyboard: global.keyboard,
        documents: global.documents,
        appearance: global.appearance,
        rendering: global.rendering,
        pictures: global.pictures,
        tasks: global.tasks,
    }
}

fn is_trusted(config_dir: Option<&Path>, root: &Path) -> bool {
    crate::project::lookup(root)
        .is_some_and(|id| crate::project_trust::is_trusted(config_dir, &id, root))
}

fn project_task_rules(
    global: TaskRules,
    own: &OwnTaskRules,
    config_dir: Option<&Path>,
    root: &Path,
) -> TaskRules {
    let trusted = *own != OwnTaskRules::default() && is_trusted(config_dir, root);
    global.with(own, trusted)
}

/// Read from the files alone, for `kodare-task`, so they hold without a running Kodare. With what
/// keeps a file's rules from being known.
pub fn task_rules(config_dir: Option<&Path>, root: Option<&Path>) -> (TaskRules, Vec<String>) {
    let mut notices = Vec::new();
    let mut own = |path: &Path, source| {
        let before = notices.len();
        let Some(mut r) = Reader::open(path, source, &mut notices) else {
            return OwnTaskRules {
                unusable: notices.len() > before,
                ..OwnTaskRules::default()
            };
        };
        let own = r.task_rules();
        if own.unusable {
            r.report_flat(TASKS);
            r.report_unknown(TASKS);
        }
        own
    };
    let global = config_dir.map_or_else(TaskRules::default, |dir| {
        let own = own(&global_settings_path(dir), Source::Config);
        TaskRules::default().with(&own, true)
    });
    let Some(root) = root else {
        return (global, notices);
    };
    let own = if linked_dir(root).is_some() {
        OwnTaskRules {
            unusable: true,
            ..OwnTaskRules::default()
        }
    } else {
        own(&project_settings_path(root), Source::Project)
    };
    notices.extend(linked_dir(root));
    (project_task_rules(global, &own, config_dir, root), notices)
}

/// The agent that a project's upper terminal starts next. Whoever asks about one that runs asks the terminal.
pub fn agent_of(config_dir: Option<&Path>, project_root: &Path) -> AgentId {
    load(config_dir, Some(project_root)).settings.terminal.agent
}

/// Without a usable config directory: the global defaults with a notice; project settings are still
/// read.
pub fn load(config_dir: Option<&Path>, project_root: Option<&Path>) -> SettingsLoaded {
    let mut notices = Vec::new();
    // Before the values: a file that changes in between has a newer version than the one told, so a
    // write over what was not read is refused.
    let global_version = config_dir.and_then(|dir| file_version(&global_settings_path(dir)));
    let project_version = project_root.and_then(project_version);
    let global = match config_dir {
        Some(dir) => load_global(&global_settings_path(dir), &mut notices),
        None => {
            notices.push(
                "Neither XDG_CONFIG_HOME nor HOME is usable; using default global settings.".into(),
            );
            GlobalSettings::default()
        }
    };
    let project = project_root.map(|root| load_project(root, &mut notices));
    let project_exclude = project
        .as_ref()
        .map(|p| p.explorer.exclude.clone())
        .unwrap_or_default();
    let project_max_agents = project.as_ref().and_then(|p| p.max_agents);
    let project_keep_going = project.as_ref().and_then(|p| p.keep_going_after_minutes);
    let project_on_close = project.as_ref().and_then(|p| p.on_close);
    let project_agent = project.as_ref().and_then(|p| p.agent);
    let project_tasks = project.as_ref().map(|p| p.tasks).unwrap_or_default();
    let mut settings = merge(global, project);
    if let Some(root) = project_root {
        settings.tasks = project_task_rules(settings.tasks, &project_tasks, config_dir, root);
        if let Some(own) = project_max_agents {
            let max = &mut settings.claude.max_agents;
            *max = max.with(own, is_trusted(config_dir, root));
        }
        // One the user does not trust can only turn it off.
        if let Some(own) = project_keep_going {
            if own == PauseAfter::Never(Never::Off) || is_trusted(config_dir, root) {
                settings.claude.keep_going_after_minutes = own;
            }
        }
        // What goes on uses the user's quota.
        if let Some(own) = project_on_close {
            if own != OnClose::Keep || is_trusted(config_dir, root) {
                settings.terminal.on_close = own;
            }
        }
        // It chooses the program that starts, and whom the project's files go to.
        if let Some(own) = project_agent {
            if is_trusted(config_dir, root) {
                settings.terminal.agent = own;
            }
        }
    }
    if let Some(problem) = crate::fs::exclude::Exclude::problem(&settings.explorer.exclude) {
        notices.push(format!(
            "The explorer.exclude patterns cannot be used together ({problem}); nothing is excluded until they are fixed."
        ));
    }
    let shared = project_root.map(|root| SharedConfig {
        exclude: project_exclude,
        max_agents: project_max_agents,
        keep_going_after_minutes: project_keep_going,
        on_close: project_on_close,
        agent: project_agent,
        tasks: project_tasks,
        gitignore: crate::project::gitignore::status(root),
        layout: crate::project::layout::is_layout(
            root,
            &settings.ai_workspace,
            crate::xdg::home().as_deref(),
        )
        .then(|| crate::project::layout::share_status(root)),
    });
    SettingsLoaded {
        settings,
        notices,
        global_version,
        project_version,
        shared,
    }
}

/// Of the project's two files together, so a change to either refuses a write. None: neither
/// exists.
pub fn project_version(root: &Path) -> Option<String> {
    let local = file_version(&project_settings_path(root));
    let shared = file_version(&shared_config_path(root));
    if local.is_none() && shared.is_none() {
        return None;
    }
    Some(sha256_hex(
        format!(
            "settings.json:{}\nconfig.json:{}\n",
            local.unwrap_or_default(),
            shared.unwrap_or_default()
        )
        .as_bytes(),
    ))
}

/// Not through a link; None unless it is a readable object.
pub fn local_json(root: &Path) -> Option<serde_json::Value> {
    let bytes =
        crate::persist::read_json_file(&project_settings_path(root), Source::Project).ok()?;
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .filter(serde_json::Value::is_object)
}

/// Absent or `null`: None.
pub fn get_dotted<'a>(root: &'a serde_json::Value, dotted: &str) -> Option<&'a serde_json::Value> {
    let mut v = root;
    for part in dotted.split('.') {
        v = v.as_object()?.get(part)?;
    }
    (!v.is_null()).then_some(v)
}

/// SHA-256, through a link; None when it cannot be read.
fn file_version(path: &Path) -> Option<String> {
    let bytes = crate::persist::read_json_file(path, Source::Config).ok()?;
    Some(sha256_hex(&bytes))
}
