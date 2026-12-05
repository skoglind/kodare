//! Settings (REQ-PER-05, REQ-AIW-02): global `$XDG_CONFIG_HOME/kodare/settings.json` and project
//! `<root>/.kodare/settings.json`. Both are user-editable, use nested objects (`{"terminal": {"fontSize": 14}}`) and
//! are never modified by loading. Unknown keys are ignored; an unknown key inside a known section (`terminal`, `claude`,
//! …: a typing mistake such as `terminal.fontSzie`) gets a notice (SET-09, D-198, amending AC-M1-19).
//!
//! A file that is not valid JSON (or not an object) falls back entirely to defaults; a key with a wrong type or an
//! out-of-range value falls back on its own. Every fallback produces a notice naming the file and, where there is
//! one, the key.
//!
//! A project has two files (Q2, D-132, D-137, D-147): the shareable `<root>/.kodare/config.json`, committed with the
//! project ([`SHAREABLE`] keys only: Jira's site and project keys, the widgets' choice and order, an AI workspace folder
//! inside the project, the project's own exclude patterns, its indentation), and the local `<root>/.kodare/settings.json`. Read order:
//! global < config.json < settings.json. A key config.json may not hold (e-mail, absolute or outside paths, anything
//! machine-specific) is reported and ignored there.
//!
//! Project settings are untrusted (ADR-0002): only `explorer.exclude`, `aiWorkspace.directory`,
//! `search.includeIgnored`, the GitHub widget's choices, the widgets' choices with Jira's site and filter and the
//! indentation ([`PROJECT_OVERRIDES`], D-109, D-111, TASK-000103) are read from them.
//! Global-only keys such as `terminal.shell` (command execution) or `claude.autoInstall` are ignored there with a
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
/// The keys `.kodare/config.json` may set (D-137): Jira's site and project keys, the widgets' choice and order, the
/// AI workspace folder when it is a relative path inside the project, and the project's own `explorer.exclude`
/// patterns (SET-07, D-198: they describe the repository, not the machine) and its indentation (`documents.indentWith`,
/// `documents.tabWidth`, TASK-000103: a convention of the code, as `.editorconfig` is). Everything else — the e-mail, tokens,
/// absolute paths and paths outside the project, machine-specific values — stays in the local `settings.json`.
pub const SHAREABLE: &[&str] = &[
    "jira.url",
    "jira.projects",
    "jira.jql",
    "workspace.widgets",
    "aiWorkspace.directory",
    "explorer.exclude",
    "documents.indentWith",
    "documents.tabWidth",
];
pub const DEFAULT_AI_WORKSPACE: &str = "workspace";
pub const FONT_SIZE_MIN: f64 = 6.0;
pub const FONT_SIZE_MAX: f64 = 72.0;
/// The most scrollback lines per terminal (T-INV-71, STAB-19, D-276): about 230 MB of the web process per terminal at
/// 160 columns (xterm.js keeps about 2.3 KB per line; .kodare/workspace/quality/memory-startup-2026-11-30.md).
pub const SCROLLBACK_MAX: u32 = 100_000;
/// The prompt of new shells unless set (F14-09).
pub const DEFAULT_PROMPT: &str = "> ";
/// The longest `terminal.prompt`, in characters.
pub const PROMPT_MAX: usize = 64;
/// `appearance.zoom` (T-INV-73, UX-15, D-198): every window's zoom, in percent.
pub const ZOOM_MIN: u32 = 50;
pub const ZOOM_MAX: u32 = 300;
pub const ZOOM_DEFAULT: u32 = 100;
/// The Claude widget's model choices (`claude.models`, T-INV-79, WB-07, D-288): Claude Code's aliases for the latest
/// model of each kind. Claude Code 2.1.332 lists its models nowhere a program can read without a session (`--help`
/// names a few as examples; `/model` is an interactive picker), so the list is a setting with these defaults.
pub const DEFAULT_CLAUDE_MODELS: &[&str] = &["default", "opus", "sonnet", "haiku", "fable"];
/// The Claude widget's effort choices (`claude.efforts`): `/effort`'s levels in Claude Code 2.1.332 (`--effort` in
/// `claude --help` lists all but `auto`, which only the `/effort` command takes).
pub const DEFAULT_CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max", "auto"];
/// The most entries of `claude.models` / `claude.efforts`, and the longest entry in characters.
pub const CLAUDE_CHOICES_MAX: usize = 20;
pub const CLAUDE_CHOICE_LEN_MAX: usize = 64;
/// The default size of the editor's text (`documents.fontSize`, T-INV-73, DOC-06), as the terminal's.
pub const EDITOR_FONT_SIZE_DEFAULT: f64 = 13.0;
/// `documents.tabWidth` (T-INV-61, DOC-02, D-197): how many columns a tab is shown as in the editor, and the spaces per
/// level when `documents.indentWith` is `spaces` (TASK-000103). A project may set its own.
pub const TAB_WIDTH_MIN: u32 = 1;
pub const TAB_WIDTH_MAX: u32 = 16;
pub const TAB_WIDTH_DEFAULT: u32 = 4;
/// `decisions.archiveAfterDays` (T-INV-50, DEC-000014 `archive`): a settled decision Claude has not marked used is
/// archived this many days after its newest event; `0` turns archiving off (also for used ones).
pub const ARCHIVE_DAYS_MAX: u32 = 3650;
pub const ARCHIVE_DAYS_DEFAULT: u32 = 30;
/// The longest `terminal.fontFamily` / `documents.fontFamily`, in characters.
pub const FONT_FAMILY_MAX: usize = 200;

/// Why `family` cannot be a font family (a CSS `font-family` list such as `"Fira Code", monospace`), if it cannot: too
/// long, or a character that would end the CSS value (`;`, `{`, `}`, `<`, `>`, `\`) or a control character. Empty
/// means Kodare's own monospace font.
pub fn font_family_problem(family: &str) -> Option<String> {
    if family.chars().count() > FONT_FAMILY_MAX {
        return Some(format!("must be at most {FONT_FAMILY_MAX} characters"));
    }
    if family
        .chars()
        .any(|c| matches!(c, ';' | '{' | '}' | '<' | '>' | '\\') || c.is_control())
    {
        return Some(
            "may not contain ;, {, }, <, >, \\ or control characters (font names such as \"Fira Code\", monospace)"
                .into(),
        );
    }
    None
}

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

/// `claude.args` (TASK-000114, DEC-000051): the most arguments, and the longest one in characters.
pub const CLAUDE_ARGS_MAX: usize = 32;
pub const CLAUDE_ARG_LEN_MAX: usize = 1024;

/// Why `args` cannot be Claude Code's start arguments (`claude.args`, TASK-000114), if they cannot: more than
/// [`CLAUDE_ARGS_MAX`], an empty one, one over [`CLAUDE_ARG_LEN_MAX`] characters, or one with a control character (a
/// NUL cannot be an argument at all) or a backslash (fish reads a backslash inside single quotes specially, so the
/// launcher could not pass it on unchanged, as for `claude.path`). Each is given to Claude Code as one argument; no
/// shell splits or expands it.
pub fn claude_args_problem(args: &[String]) -> Option<String> {
    if args.len() > CLAUDE_ARGS_MAX {
        return Some(format!("may hold at most {CLAUDE_ARGS_MAX} arguments"));
    }
    if args.iter().any(String::is_empty) {
        return Some("may not hold an empty argument".into());
    }
    if args.iter().any(|a| a.chars().count() > CLAUDE_ARG_LEN_MAX) {
        return Some(format!(
            "may not hold an argument over {CLAUDE_ARG_LEN_MAX} characters"
        ));
    }
    if args
        .iter()
        .any(|a| a.chars().any(|c| c == '\\' || c.is_control()))
    {
        return Some("may not contain a backslash or a control character".into());
    }
    None
}

/// The start arguments Settings may write (`claude.args`, TASK-000114, D-077): only ones that neither make Claude
/// Code run another program (`--settings` hooks, `--mcp-config`, `--plugin-dir`, …) nor skip one of its permission
/// questions (`--dangerously-skip-permissions`, `--permission-mode acceptEdits`, `--allowedTools`, …): `--model
/// <name>`, `--effort <level>`, `--permission-mode default|plan` (each also as `--flag=value`) and `--verbose`. A name
/// or level is a word of letters, digits and `.-_[]` not starting with `-`. Any other argument is taken from a
/// hand-edited settings.json only, never from the frontend: a compromised page could otherwise turn its settings into
/// command execution at the next start. Names the first argument Settings may not write.
pub fn claude_args_settings_problem(args: &[String]) -> Option<String> {
    let word = |v: &str| {
        (1..=CLAUDE_CHOICE_LEN_MAX).contains(&v.chars().count())
            && !v.starts_with('-')
            && v.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '[' | ']'))
    };
    let value_ok = |flag: &str, v: &str| match flag {
        "--model" | "--effort" => word(v),
        "--permission-mode" => matches!(v, "default" | "plan"),
        _ => false,
    };
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        let ok = if arg == "--verbose" {
            true
        } else if let Some((flag, v)) = arg.split_once('=') {
            value_ok(flag, v)
        } else if matches!(arg, "--model" | "--effort" | "--permission-mode") {
            i += 1;
            args.get(i).is_some_and(|v| value_ok(arg, v))
        } else {
            false
        };
        if !ok {
            let shown = match args.get(i) {
                Some(v) if v != arg => format!("{arg} {v}"),
                _ => arg.to_owned(),
            };
            return Some(format!(
                "Settings only sets --model, --effort, --permission-mode default or plan, and --verbose; \
                 \"{shown}\" is set in settings.json by hand"
            ));
        }
        i += 1;
    }
    None
}

/// What `settings_write_global` says about a `claude.args` value the frontend sends (D-077), if it may not write it:
/// [`claude_args_problem`], then [`claude_args_settings_problem`]. `null` (removing the key) may always be written; a
/// value of another shape is left to the settings reader's own check.
pub fn claude_args_write_problem(value: &serde_json::Value) -> Option<String> {
    let args: Vec<String> = serde_json::from_value(value.clone()).ok()?;
    claude_args_problem(&args).or_else(|| claude_args_settings_problem(&args))
}

/// Keys that are only valid in global settings.
const GLOBAL_ONLY: &[&str] = &[
    "terminal.fontSize",
    "terminal.fontFamily",
    "terminal.cursorStyle",
    "terminal.cursorBlink",
    "terminal.scrollback",
    "terminal.shell",
    "terminal.prompt",
    "terminal.focusReturn",
    "terminal.simplePrompt",
    "aiWorkspace.defaultDirectory",
    "claude.autoStart",
    "claude.resumeFromWorklog",
    "claude.autoInstall",
    "claude.path",
    "claude.args",
    "claude.pollSeconds",
    "claude.pollUnfocusedSeconds",
    "claude.notifyWaiting",
    "claude.followTheme",
    "claude.models",
    "claude.efforts",
    "explorer.showExcluded",
    "explorer.showKodareFolder",
    "keyboard.shortcuts",
    "documents.keepDrafts",
    "documents.fontFamily",
    "documents.fontSize",
    "documents.defaultMode",
    "documents.inlineBlame",
    "documents.scrollPastEnd",
    "documents.minimap",
    "documents.openIn",
    "appearance.theme",
    "appearance.zoom",
    "updates.check",
    "integration.autoInstall",
    "rendering.safe",
    "decisions.archiveAfterDays",
    "decisions.tellClaude",
    "tasks.archiveAfterDays",
];
/// The widgets' own choices, set per project (D-109, D-111): a project's file sets them for that project; a key it
/// leaves out keeps the value of the global file (where they were kept before D-111), else the default. Nothing that
/// runs a program. Jira's site is among them: the API token is kept per site, so it only ever goes to the site it was
/// saved for, and the environment's token only to the global file's site; a site only a project's file names is used
/// once the user confirmed it for that project (J4, `jira_site`). The indentation too (TASK-000103): a project's
/// tabs or spaces and width over the global default.
pub const PROJECT_OVERRIDES: &[&str] = &[
    "workspace.widgets",
    "workspace.agents.max",
    "workspace.agents.showCompleted",
    "jira.url",
    "jira.email",
    "jira.statusCategories",
    "jira.projects",
    "jira.refreshMinutes",
    "documents.indentWith",
    "documents.tabWidth",
];
/// Keys that hold secrets: never read from any settings file (REQ-CRED-01); the Jira token lives in the system's
/// credential store (M11). Present, they get a notice.
const SECRETS: &[&str] = &["jira.token", "jira.apiToken"];
/// Global keys the frontend may write (`settings_write_global`, AC-M9-03). Keys that run programs or download and
/// run an installer (`terminal.shell`, `claude.path`, `claude.autoInstall`) are changed by hand only, so a compromised page cannot turn its settings into command execution (D-077).
/// `claude.args` is here, but `settings_write_global` writes only the arguments [`claude_args_settings_problem`]
/// allows (TASK-000114).
pub const WRITABLE: &[&str] = &[
    "terminal.fontSize",
    "terminal.fontFamily",
    "terminal.cursorStyle",
    "terminal.cursorBlink",
    "terminal.scrollback",
    "terminal.prompt",
    "terminal.focusReturn",
    "explorer.exclude",
    "explorer.showExcluded",
    "explorer.showKodareFolder",
    "aiWorkspace.defaultDirectory",
    "claude.autoStart",
    "claude.resumeFromWorklog",
    "claude.args",
    "claude.pollSeconds",
    "claude.pollUnfocusedSeconds",
    "claude.notifyWaiting",
    "claude.followTheme",
    "claude.models",
    "claude.efforts",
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
    "documents.fontFamily",
    "documents.fontSize",
    "documents.defaultMode",
    "documents.indentWith",
    "documents.tabWidth",
    "documents.inlineBlame",
    "documents.scrollPastEnd",
    "documents.minimap",
    "documents.openIn",
    "appearance.theme",
    "appearance.zoom",
    "updates.check",
    "integration.autoInstall",
    "rendering.safe",
    "decisions.archiveAfterDays",
    "decisions.tellClaude",
    "tasks.archiveAfterDays",
];
/// The widgets of the Workspace panel in their default order (REQ-WS-04). `tasks` is the Tasks widget (T-TASK-d);
/// the frontend shows it only while the AI workspace has a `tasks/` folder. `tasksTab` and `decisionsTab` are the
/// Tasks and Decisions tabs beside Workspace, shown and hidden on their own since TASK-000051 (before, `tasks` and
/// `decisions` also stood for their tabs): see [`TAB_FOLLOWS`].
pub const WIDGET_IDS: &[&str] = &[
    "decisions",
    "tasks",
    "jira",
    "github",
    "git",
    "agents",
    "claude",
    "activity",
    "changelog",
    "tasksTab",
    "decisionsTab",
];
/// The widgets off in the default list (TASK-000109, DEC-000051 `default_tabs`): the tabs of their own but Tasks and
/// Decisions. A list that names them keeps its choice; the tab row's ⌄ turns them on.
pub const WIDGETS_OFF_BY_DEFAULT: &[&str] = &["jira", "activity", "changelog"];
/// A tab a list does not name follows its widget's choice (TASK-000051): a list written before the tabs had entries
/// of their own keeps what it showed — a hidden Tasks widget had no Tasks tab either.
pub const TAB_FOLLOWS: &[(&str, &str)] = &[("tasksTab", "tasks"), ("decisionsTab", "decisions")];
/// Keys that are only valid in project settings.
const PROJECT_ONLY: &[&str] = &[
    "aiWorkspace.directory",
    "workspace.github.notifications",
    "workspace.github.showOwner",
    "workspace.github.repos",
    "search.includeIgnored",
    "jira.jql",
];
/// Project keys the frontend may write (`settings_write_project`, D-103, D-111): the widgets' choices, Jira's site
/// and filter, the AI workspace folder (a plain relative path), the project's own exclude patterns (SET-07) and its
/// indentation (TASK-000103); nothing that runs a program.
pub const PROJECT_WRITABLE: &[&str] = &[
    "aiWorkspace.directory",
    "explorer.exclude",
    "workspace.github.notifications",
    "workspace.github.showOwner",
    "workspace.github.repos",
    "search.includeIgnored",
    "workspace.widgets",
    "workspace.agents.max",
    "workspace.agents.showCompleted",
    "jira.url",
    "jira.email",
    "jira.statusCategories",
    "jira.projects",
    "jira.refreshMinutes",
    "jira.jql",
    "documents.indentWith",
    "documents.tabWidth",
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
    /// A pointer click outside text fields gives the typing focus back to the last terminal (T-UX-01, D-194; the
    /// setting: DEC-000017). Default on.
    pub focus_return: bool,
    /// `terminal.fontFamily` (T-INV-73, SET-08, D-198): a CSS font-family list; empty: Kodare's monospace font.
    pub font_family: String,
    /// `terminal.cursorStyle` (T-INV-73, SET-08): block, bar or underline.
    pub cursor_style: CursorStyle,
    /// `terminal.cursorBlink` (T-INV-73, SET-08): default on.
    pub cursor_blink: bool,
}

/// The terminal's cursor (`terminal.cursorStyle`, xterm.js's `cursorStyle`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CursorStyle {
    #[default]
    Block,
    Bar,
    Underline,
}

impl CursorStyle {
    /// The setting's value as written in settings.json; None for anything else.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "block" => Some(Self::Block),
            "bar" => Some(Self::Bar),
            "underline" => Some(Self::Underline),
            _ => None,
        }
    }
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font_size: 13.0,
            scrollback: 10_000,
            shell: None,
            prompt: DEFAULT_PROMPT.into(),
            focus_return: true,
            font_family: String::new(),
            cursor_style: CursorStyle::Block,
            cursor_blink: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerSettings {
    pub exclude: Vec<String>,
    /// Excluded entries shown (dimmed) in Files and searched (global only; F14-10: a setting, not a toolbar button).
    pub show_excluded: bool,
    /// `explorer.showKodareFolder`: the project's `.kodare/` listed and searched like any folder (global only; default
    /// off: it is left out as if excluded, TASK-000078).
    pub show_kodare_folder: bool,
}

/// The pattern that leaves the project's `.kodare/` out unless `explorer.showKodareFolder` (TASK-000078).
pub const KODARE_FOLDER_PATTERN: &str = "/.kodare/";

impl ExplorerSettings {
    /// The exclude patterns the Explorer, search and Ctrl+P apply: `exclude`, and `.kodare/` unless it is shown.
    pub fn patterns(&self) -> Vec<String> {
        let mut out = self.exclude.clone();
        if !self.show_kodare_folder {
            out.push(KODARE_FOLDER_PATTERN.to_owned());
        }
        out
    }
}

/// Documents (J12, D-144): drafts of unsaved documents kept for crash recovery, opt-in, global only. The editor's
/// font and the mode text files open in (T-INV-73, DOC-06, D-197), global only.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentsSettings {
    /// `documents.keepDrafts`: unsaved text is written to Kodare's private state folder (default off).
    pub keep_drafts: bool,
    /// `documents.fontFamily`: a CSS font-family list for the editor; empty: Kodare's monospace font.
    pub font_family: String,
    /// `documents.fontSize`: the editor's text size in pixels ([`FONT_SIZE_MIN`]..=[`FONT_SIZE_MAX`], default 13).
    pub font_size: f64,
    /// `documents.defaultMode`: the mode a text or code file with a View opens in (default `view`, REQ-DOC-08).
    pub default_mode: TextMode,
    /// `documents.indentWith`: what Tab and Enter indent with where a file does not tell (TASK-000103, DEC-000049):
    /// `auto` (the language's usual indentation, default), `tabs` or `spaces`. A project may set its own.
    pub indent_with: IndentWith,
    /// `documents.tabWidth`: columns per tab in the editor, and spaces per level with `indentWith: spaces`
    /// ([`TAB_WIDTH_MIN`]..=[`TAB_WIDTH_MAX`], default 4; T-INV-61). A project may set its own.
    pub tab_width: u32,
    /// `documents.inlineBlame`: the caret line's Git blame in the editor (D-097; default on; T-INV-35, WA-08).
    pub inline_blame: bool,
    /// `documents.scrollPastEnd`: the editor scrolls on past the last line by about a view's height, as Sublime Text's
    /// `scroll_past_end` (TASK-000097; default on).
    pub scroll_past_end: bool,
    /// `documents.minimap`: a narrow overview of the whole text at the editor's right edge in the Documents window,
    /// with the visible part marked; a click or drag scrolls there (TASK-000096; default on).
    pub minimap: bool,
    /// `documents.openIn`: where files, diffs and histories open — the Documents panel or the Documents window
    /// (TASK-000090, DEC-000042 `setting`; default the panel).
    pub open_in: OpenIn,
}

impl Default for DocumentsSettings {
    fn default() -> Self {
        Self {
            keep_drafts: false,
            font_family: String::new(),
            font_size: EDITOR_FONT_SIZE_DEFAULT,
            default_mode: TextMode::View,
            indent_with: IndentWith::Auto,
            tab_width: TAB_WIDTH_DEFAULT,
            inline_blame: true,
            scroll_past_end: true,
            minimap: true,
            open_in: OpenIn::Panel,
        }
    }
}

/// The mode a new tab of a plain text or code file opens in (`documents.defaultMode`, T-INV-73, DOC-06). Files with a
/// view of their own (Markdown, HTML, CSV, images, tree formats) keep it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum TextMode {
    #[default]
    View,
    Edit,
}

impl TextMode {
    /// The setting's value as written in settings.json; None for anything else.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "view" => Some(Self::View),
            "edit" => Some(Self::Edit),
            _ => None,
        }
    }
}

/// What Tab and Enter indent with where neither `.editorconfig` nor the file itself tells (`documents.indentWith`,
/// TASK-000103, DEC-000049): the language's usual indentation, tabs, or spaces (`documents.tabWidth` per level).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum IndentWith {
    #[default]
    Auto,
    Tabs,
    Spaces,
}

impl IndentWith {
    /// The setting's value as written in settings.json; None for anything else.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "auto" => Some(Self::Auto),
            "tabs" => Some(Self::Tabs),
            "spaces" => Some(Self::Spaces),
            _ => None,
        }
    }
}

/// Where files, diffs and histories open (`documents.openIn`, TASK-000090): the Documents panel of the main window,
/// or the Documents window. Settings, decisions and tasks stay in the panel either way (DEC-000042 `views`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OpenIn {
    #[default]
    Panel,
    Window,
}

impl OpenIn {
    /// The setting's value as written in settings.json; None for anything else.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "panel" => Some(Self::Panel),
            "window" => Some(Self::Window),
            _ => None,
        }
    }
}

/// "New version available" (T-INV-27, SEC-04, DEC-000016 `update_notice`): opt-in, global only.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdatesSettings {
    /// `updates.check`: at most once a day one anonymous GET of `https://kodare.app/latest.json` (default off).
    pub check: bool,
}

/// Kodare's files in a project (M8, REQ-INT-07, SET-02, TASK-000071): global only.
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationSettings {
    /// `integration.autoInstall`: when a project opens, KODARE.md and the CLAUDE.md with Kodare's block are created
    /// where they do not exist (default off). An existing file is never changed without the user's look.
    pub auto_install: bool,
}

/// The WebKit rendering workaround (T-INV-72, STAB-11, D-199, D-279): global only, read once at start (a change takes
/// effect at the next start).
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RenderingSettings {
    /// `rendering.safe`: start with `WEBKIT_DISABLE_DMABUF_RENDERER=1` (no GPU buffer sharing between WebKit's
    /// processes), the cure for a blank or garbled window on some GPUs and drivers (default off; `kodare
    /// --safe-rendering` does the same for one start).
    pub safe: bool,
}

/// `appearance.theme` (T-THEME-c, TH-02, D-198): the theme the user chose; `system` follows the desktop's
/// light/dark preference (the XDG portal's `color-scheme`): light when it states no preference, dark when there is no
/// portal (DEC-000017). Global only. The backend resolves it (src-tauri/src/appearance.rs). The default is `system`
/// (T-THEME-e, DEC-000017 `theme_default`; it was `dark` while the light theme was being built, D-193), so someone who
/// never chose gets dark unless the desktop asks for light.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    Dark,
    Light,
    #[default]
    System,
}

impl ThemePreference {
    /// The setting's value as written in settings.json; None for anything else.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "dark" => Some(Self::Dark),
            "light" => Some(Self::Light),
            "system" => Some(Self::System),
            _ => None,
        }
    }
}

/// Appearance (T-THEME-c): global only, writable from Settings › General › Appearance.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    pub theme: ThemePreference,
    /// `appearance.zoom` (T-INV-73, UX-15, D-198): every window's zoom in percent ([`ZOOM_MIN`]..=[`ZOOM_MAX`],
    /// default 100). Separate from the terminal's font size, whose keys stay.
    pub zoom: u32,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: ThemePreference::default(),
            zoom: ZOOM_DEFAULT,
        }
    }
}

/// The decision protocol's archive (T-INV-50, DEC-000014 `archive`): global only, writable from Settings › General.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionsSettings {
    /// `decisions.archiveAfterDays` (0..=[`ARCHIVE_DAYS_MAX`], default [`ARCHIVE_DAYS_DEFAULT`]): Kodare moves an
    /// answered, withdrawn or superseded decision into `decisions/archive/` once Claude marked it used, and
    /// otherwise this many days after its newest event; `0`: never.
    pub archive_after_days: u32,
    /// `decisions.tellClaude` (T-DEC-07, DEC-000014 `tell_claude` = auto, default on): when an answer (or a
    /// correction, or an accepted proposal) is saved in Kodare, the frontend types one line into the project's Claude
    /// Code once it is idle with an empty prompt (safe-send); off: nothing is typed.
    pub tell_claude: bool,
}

impl Default for DecisionsSettings {
    fn default() -> Self {
        Self {
            archive_after_days: ARCHIVE_DAYS_DEFAULT,
            tell_claude: true,
        }
    }
}

/// The tasks' archive (TASK-000050, like the decisions'): global only, writable from Settings › General.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasksSettings {
    /// `tasks.archiveAfterDays` (0..=[`ARCHIVE_DAYS_MAX`], default [`ARCHIVE_DAYS_DEFAULT`]): Kodare moves a task
    /// that has been done this many days (since its newest change) into `tasks/archive/`; `0`: never by itself.
    pub archive_after_days: u32,
}

impl Default for TasksSettings {
    fn default() -> Self {
        Self {
            archive_after_days: ARCHIVE_DAYS_DEFAULT,
        }
    }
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
    /// `claude.args` (TASK-000114): given to Claude Code, each as one argument, when Kodare starts it in the upper
    /// terminal — after `--settings <hooks file>`, before the first prompt. Global only: a project's file cannot change
    /// how Claude Code runs. Default empty.
    pub args: Vec<String>,
    /// Whether Settings may write `args` as they are ([`claude_args_settings_problem`]); false: shown read-only and
    /// changed in settings.json by hand.
    pub args_editable: bool,
    /// Type the "read the worklog and continue" line when Claude Code starts in the Claude terminal (REQ-WLOG-03).
    pub resume_from_worklog: bool,
    /// How often the Agents source asks `claude agents --json` while shown, focused / not focused (AC-M10-04).
    pub poll_seconds: u32,
    pub poll_unfocused_seconds: u32,
    /// A desktop notification when Claude Code starts asking or waiting for the user while no Kodare window has the
    /// focus (T-INV-19, DEC-000014 `claude_waiting`: opt-in, off by default).
    pub notify_waiting: bool,
    /// Kodare sets Claude Code's own `theme` to match when Kodare's effective theme changes — only while it is plain
    /// `dark` or `light`, never a custom choice (T-THEME-d, TH-04, DEC-000017 `claude_theme`; on by default).
    pub follow_theme: bool,
    /// The Claude widget's model and effort dropdowns (T-INV-79, WB-07, D-288): what choosing one types after
    /// `/model ` or `/effort `. Defaults [`DEFAULT_CLAUDE_MODELS`], [`DEFAULT_CLAUDE_EFFORTS`].
    pub models: Vec<String>,
    pub efforts: Vec<String>,
}

impl Default for ClaudeSettings {
    fn default() -> Self {
        Self {
            auto_start: true,
            auto_install: true,
            path: None,
            args: Vec::new(),
            args_editable: true,
            resume_from_worklog: true,
            poll_seconds: 15,
            poll_unfocused_seconds: 60,
            notify_waiting: false,
            follow_theme: true,
            models: DEFAULT_CLAUDE_MODELS
                .iter()
                .map(|m| (*m).to_owned())
                .collect(),
            efforts: DEFAULT_CLAUDE_EFFORTS
                .iter()
                .map(|e| (*e).to_owned())
                .collect(),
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
    /// `workspace.github.repos` (TASK-000031): the github.com repositories (`owner/name`) the widget asks for, ticked
    /// among those of the Git repositories found under the project folder; at most [`GITHUB_REPOS_MAX`]. `None`: the
    /// project root's own (its remotes, `origin` first), as before. Only repositories found under the project are ever
    /// asked for (H9): a name here that is not one of them is left out.
    pub repos: Option<Vec<String>>,
}

impl Default for GithubSettings {
    fn default() -> Self {
        Self {
            notifications: true,
            show_owner: true,
            repos: None,
        }
    }
}

/// The most github.com repositories the GitHub widget asks for in one project (`workspace.github.repos`): each one
/// costs a notifications request per read, besides the three searches they share (GitHub's rate limits).
pub const GITHUB_REPOS_MAX: usize = 5;

/// `owner/name` with GitHub's characters only (each part 1–100 letters, digits, `-`, `_` or `.`; not `.` or `..`,
/// not starting with `-`).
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
                    visible: !WIDGETS_OFF_BY_DEFAULT.contains(id),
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
    /// A project's own JQL (`jira.jql`, project only, TASK-000004 / WA-25, DEC-000014 `jira_jql`): replaces the built
    /// "assigned to me" query; `None` uses the built one.
    pub jql: Option<String>,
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
    "focusClaude",
    "focusPersonal",
    "focusExplorer",
    "focusDocuments",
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
    "searchInFiles",
    "openSettings",
    "nextDecision",
    "decisionInbox",
    "documentsWindow",
    "documentsTerminal",
    "saveDocument",
    "saveDocumentAs",
    "saveAllDocuments",
    "closeDocument",
    "reopenDocument",
    "nextDocument",
    "previousDocument",
    "toggleEditMode",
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
    // A key without Ctrl, Alt or Meta would be taken from every text field and terminal (a plain "b", Shift+B, Space):
    // only the function keys may stand alone (SET-04).
    if !all.iter().any(|m| matches!(*m, "Ctrl" | "Alt" | "Meta")) && !is_function_key(key) {
        return Some("needs Ctrl, Alt or Meta (only F1 to F24 may be used alone)".into());
    }
    None
}

/// F1 … F24: the keys a shortcut may use without Ctrl, Alt or Meta.
pub fn is_function_key(key: &str) -> bool {
    key.strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n) && !key[1..].starts_with('0'))
}

/// Jira's status categories (the JQL `statusCategory` names).
/// The longest `jira.jql` accepted.
pub const JQL_MAX: usize = 2000;
pub const JIRA_STATUS_CATEGORIES: &[&str] = &["To Do", "In Progress", "Done"];

impl Default for JiraSettings {
    fn default() -> Self {
        Self {
            url: None,
            email: None,
            status_categories: vec!["To Do".into(), "In Progress".into()],
            projects: Vec::new(),
            refresh_minutes: 5,
            jql: None,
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
    pub claude: ClaudeSettings,
    pub workspace: WorkspaceSettings,
    pub jira: JiraSettings,
    pub keyboard: KeyboardSettings,
    pub documents: DocumentsSettings,
    pub appearance: AppearanceSettings,
    pub updates: UpdatesSettings,
    pub integration: IntegrationSettings,
    pub rendering: RenderingSettings,
    pub decisions: DecisionsSettings,
    pub tasks: TasksSettings,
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
    pub jira_jql: Option<String>,
    /// The project's own indentation (TASK-000103); `None` keeps the global value.
    pub indent_with: Option<IndentWith>,
    pub tab_width: Option<u32>,
    /// Whether the file sets `explorer.exclude` (an empty list included): a set list wins over config.json's, as every
    /// other key (Q2). Not sent with the settings.
    #[serde(skip)]
    pub exclude_set: bool,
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
    /// The project's own `explorer.exclude` patterns (SET-07), from the file `sources` names for it; the effective list
    /// adds them to the global ones.
    pub exclude: Vec<String>,
    /// The project's own indentation (TASK-000103), from the files `sources` names; `None`: the global value applies.
    pub documents: ProjectDocuments,
    /// Whether Git sees `config.json`, and the offered change of `.kodare/.gitignore` when it does not.
    pub gitignore: crate::project::gitignore::GitignoreStatus,
    /// In the Kodare layout (the AI workspace is `.kodare/`, TASK-000078): what of `.kodare/` is shared in Git, chosen
    /// per folder (DEC-000025); `config.json` follows it and the `gitignore` offer does not apply. None otherwise.
    pub layout: Option<crate::project::layout::ShareStatus>,
}

/// The editor settings a project sets itself (TASK-000103): what Settings › Project shows as its own, beside
/// "Default: …" (the global value).
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDocuments {
    pub indent_with: Option<IndentWith>,
    pub tab_width: Option<u32>,
}

/// Settings as seen by one project (or globally when no project is given).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveSettings {
    pub terminal: TerminalSettings,
    pub explorer: ExplorerSettings,
    pub search: SearchSettings,
    pub ai_workspace: EffectiveAiWorkspace,
    pub claude: ClaudeSettings,
    pub workspace: WorkspaceSettings,
    pub jira: JiraSettings,
    pub keyboard: KeyboardSettings,
    pub documents: DocumentsSettings,
    pub appearance: AppearanceSettings,
    pub updates: UpdatesSettings,
    pub integration: IntegrationSettings,
    pub rendering: RenderingSettings,
    pub decisions: DecisionsSettings,
    pub tasks: TasksSettings,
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

/// A settings file as Settings › Settings files shows it (SET-05): where it is, and whether it exists yet (a missing
/// file is created by the first change made in Kodare).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFile {
    pub path: String,
    pub exists: bool,
}

/// The settings files of the global scope and, with a project, of that project (SET-05). `global` is null without a
/// usable config directory; `project` / `shared` without a project.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFiles {
    pub global: Option<SettingsFile>,
    pub project: Option<SettingsFile>,
    pub shared: Option<SettingsFile>,
}

/// Which settings file (`settings_reveal`, SET-05).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SettingsFileKind {
    Global,
    Project,
    Shared,
}

/// The settings files for `config_dir` and `project_root` (SET-05).
pub fn settings_files_of(config_dir: Option<&Path>, project_root: Option<&Path>) -> SettingsFiles {
    let file = |path: PathBuf| SettingsFile {
        exists: path.is_file(),
        path: path.display().to_string(),
    };
    SettingsFiles {
        global: config_dir.map(|d| file(global_settings_path(d))),
        project: project_root.map(|r| file(project_settings_path(r))),
        shared: project_root.map(|r| file(shared_config_path(r))),
    }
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
    /// The notices about each key (or parent key) whose value was rejected or partly dropped: what a write that sets
    /// the key reports (STAB-18), found by key, not by searching the notices' text.
    problems: HashMap<String, Vec<String>>,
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
                problems: HashMap::new(),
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
            problems: HashMap::new(),
            keeps_previous: false,
        }
    }

    /// Records a notice about `key`'s value (rejected, or partly dropped).
    fn note(&mut self, key: &str, notice: String) {
        self.problems
            .entry(key.to_owned())
            .or_default()
            .push(notice.clone());
        self.notices.push(notice);
    }

    /// The notices about `key`'s value: it was rejected, partly dropped, or a parent of it is not an object (empty:
    /// the reader used it as given). A write refuses a key with any (STAB-18).
    pub fn problems_with(&self, key: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for (k, notices) in &self.problems {
            if k == key || key.starts_with(&format!("{k}.")) {
                out.extend(notices.iter().cloned());
            }
        }
        out
    }

    /// `workspace.widgets` (AC-M9-01): an array of `{id, visible}`. Unknown ids and repeats are dropped with a
    /// notice, a bad entry on its own; widgets not listed follow in their default order, shown — a tab of
    /// [`TAB_FOLLOWS`] as its widget is (TASK-000051).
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
            let notice = format!(
                "{}: workspace.widgets entries ignored (each must be {{\"id\": a known widget, \"visible\": true or false}}, once): {}.",
                self.file,
                ignored.join(", ")
            );
            self.note("workspace.widgets", notice);
        }
        for id in WIDGET_IDS {
            if !widgets.iter().any(|w| w.id == *id) {
                // The widget a tab follows comes before it in WIDGET_IDS, so it is in the list by now.
                let visible = TAB_FOLLOWS
                    .iter()
                    .find(|(tab, _)| tab == id)
                    .and_then(|(_, widget)| widgets.iter().find(|w| w.id == *widget))
                    .is_none_or(|w| w.visible);
                widgets.push(WidgetSetting {
                    id: (*id).to_owned(),
                    visible,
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

    /// `claude.models` / `claude.efforts` (T-INV-79, D-288): 1..=[`CLAUDE_CHOICES_MAX`] distinct words of letters,
    /// digits and `.-_[]` (`opus`, `claude-opus-5-5`, `opus[1m]`), each typed after `/model ` or `/effort ` into
    /// Claude Code, so nothing else may get in.
    fn claude_choices(&mut self, key: &str) -> Option<Vec<String>> {
        let list = self.get::<Vec<String>>(key, "an array of strings")?;
        let word = |w: &String| {
            (1..=CLAUDE_CHOICE_LEN_MAX).contains(&w.chars().count())
                && w.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '[' | ']'))
        };
        let distinct = list.iter().collect::<HashSet<_>>().len() == list.len();
        if !list.is_empty() && list.len() <= CLAUDE_CHOICES_MAX && distinct && list.iter().all(word)
        {
            Some(list)
        } else {
            self.reject(
                key,
                &format!(
                    "must be 1 to {CLAUDE_CHOICES_MAX} distinct names of letters, digits and .-_[] (at most \
                     {CLAUDE_CHOICE_LEN_MAX} characters each)"
                ),
            );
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

    /// `workspace.github.repos`: at most [`GITHUB_REPOS_MAX`] github.com repositories (`owner/name`), each once
    /// (GitHub's names are case-insensitive); an empty list ticks none.
    fn github_repos(&mut self) -> Option<Vec<String>> {
        let list = self.get::<Vec<String>>("workspace.github.repos", "an array of strings")?;
        let unique = list
            .iter()
            .enumerate()
            .all(|(i, r)| !list[..i].iter().any(|q| q.eq_ignore_ascii_case(r)));
        if list.len() <= GITHUB_REPOS_MAX && unique && list.iter().all(|r| valid_github_repo(r)) {
            Some(list)
        } else {
            self.reject(
                "workspace.github.repos",
                &format!(
                    "must list at most {GITHUB_REPOS_MAX} different GitHub repositories such as \"octo/hello\""
                ),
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

    /// `jira.jql`: a search of the project's own (WA-25), at most [`JQL_MAX`] characters, one line of printable text.
    /// Jira itself checks the query when it runs; it can only search, with the same token and limits.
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

    /// `documents.tabWidth` (T-INV-61, TASK-000103): [`TAB_WIDTH_MIN`]..=[`TAB_WIDTH_MAX`] columns, in the global file
    /// and a project's.
    fn tab_width(&mut self) -> Option<u32> {
        let width = self.get::<u32>("documents.tabWidth", "a whole number of columns")?;
        if (TAB_WIDTH_MIN..=TAB_WIDTH_MAX).contains(&width) {
            Some(width)
        } else {
            self.reject(
                "documents.tabWidth",
                &format!("must be between {TAB_WIDTH_MIN} and {TAB_WIDTH_MAX}"),
            );
            None
        }
    }

    /// `documents.indentWith` (TASK-000103): `"auto"`, `"tabs"` or `"spaces"`, in the global file and a project's.
    fn indent_with(&mut self) -> Option<IndentWith> {
        const CHOICES: &str = "\"auto\", \"tabs\" or \"spaces\"";
        let with = self.get::<String>("documents.indentWith", CHOICES)?;
        let parsed = IndentWith::parse(&with);
        if parsed.is_none() {
            self.reject("documents.indentWith", &format!("must be {CHOICES}"));
        }
        parsed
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

    /// Whether `key` was given but could not be used (its value, or a parent that is not an object).
    fn failed(&self, key: &str) -> bool {
        self.rejected.contains(key)
            || self
                .bad_parents
                .iter()
                .any(|p| key.starts_with(&format!("{p}.")))
    }

    /// `explorer.exclude`: an array of strings (`None` when absent or not an array). Empty or non-string entries are
    /// dropped individually with a notice.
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
        // Bounded, so a hostile project file cannot make the compiled set too large to build (F-T-M3-01-07).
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
        // Patterns that are not valid globs are dropped one by one (D-027).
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

    /// A non-empty string; an empty one is rejected with a notice.
    fn non_empty_string(&mut self, key: &str) -> Option<String> {
        let s: String = self.get(key, "a string")?;
        if s.trim().is_empty() {
            self.reject(key, "is empty");
            return None;
        }
        Some(s)
    }

    /// Reports keys inside a known section that Kodare does not know (SET-09, D-198): `terminal.fontSzie` is a typing
    /// mistake, not a setting, and would otherwise be ignored without a word. Unknown top-level names stay silent
    /// (AC-M1-19): they may belong to a later version or another tool. A close known key of the section is suggested.
    fn report_unknown(&mut self) {
        let mut unknown = Vec::new();
        if let Some(root) = self.root.as_object() {
            unknown_keys(root, "", &mut unknown);
        }
        for key in unknown {
            let hint = closest_known(&key)
                .map(|k| format!(" (did you mean {k}?)"))
                .unwrap_or_default();
            self.notices.push(format!(
                "{}: {key} is not a Kodare setting; ignored{hint}.",
                self.file
            ));
        }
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

/// Every key some settings file can hold (in the right file or not): what the unknown-key check knows (SET-09).
fn known_keys() -> impl Iterator<Item = &'static str> {
    GLOBAL_ONLY
        .iter()
        .chain(PROJECT_ONLY)
        .chain(PROJECT_OVERRIDES)
        .chain(SHARED)
        .chain(SECRETS)
        .copied()
}

/// Whether `prefix` is a section of known keys (`terminal`, `workspace.agents`).
fn is_section(prefix: &str) -> bool {
    known_keys().any(|k| {
        k.strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('.'))
    })
}

/// The dotted names under `obj` (at `prefix`) that are inside a known section but are neither a known key nor a known
/// section. A known key's value is not looked into (`keyboard.shortcuts` holds actions, checked when it is read).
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
        if known_keys().any(|k| k == key) {
            continue;
        }
        if is_section(&key) {
            // A section that is not an object is reported when its keys are read.
            if let Some(inner) = value.as_object() {
                unknown_keys(inner, &key, out);
            }
        } else if !prefix.is_empty() {
            out.push(key);
        }
    }
}

/// The known key of the same section closest to `key` (at most two edits, ignoring case), if there is one.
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

/// Levenshtein distance of two short texts, by characters.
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
    r.report_unknown();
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
        if r.failed("claude.autoStart") {
            s.claude.auto_start = p.claude.auto_start;
        }
        if r.failed("claude.resumeFromWorklog") {
            s.claude.resume_from_worklog = p.claude.resume_from_worklog;
        }
        if r.failed("claude.path") {
            s.claude.path = p.claude.path;
        }
        if r.failed("claude.args") {
            s.claude.args = p.claude.args;
            s.claude.args_editable = p.claude.args_editable;
        }
        if r.failed("claude.pollSeconds") {
            s.claude.poll_seconds = p.claude.poll_seconds;
        }
        if r.failed("claude.pollUnfocusedSeconds") {
            s.claude.poll_unfocused_seconds = p.claude.poll_unfocused_seconds;
        }
        if r.failed("claude.notifyWaiting") {
            s.claude.notify_waiting = p.claude.notify_waiting;
        }
        if r.failed("claude.followTheme") {
            s.claude.follow_theme = p.claude.follow_theme;
        }
        if r.failed("claude.models") {
            s.claude.models = p.claude.models;
        }
        if r.failed("claude.efforts") {
            s.claude.efforts = p.claude.efforts;
        }
        if r.failed("workspace.widgets") {
            s.workspace.widgets = p.workspace.widgets;
        }
        if r.failed("explorer.showExcluded") {
            s.explorer.show_excluded = p.explorer.show_excluded;
        }
        if r.failed("explorer.showKodareFolder") {
            s.explorer.show_kodare_folder = p.explorer.show_kodare_folder;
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
        if r.failed("terminal.focusReturn") {
            s.terminal.focus_return = p.terminal.focus_return;
        }
        if r.failed("documents.keepDrafts") {
            s.documents.keep_drafts = p.documents.keep_drafts;
        }
        if r.failed("appearance.theme") {
            s.appearance.theme = p.appearance.theme;
        }
        if r.failed("appearance.zoom") {
            s.appearance.zoom = p.appearance.zoom;
        }
        if r.failed("terminal.fontFamily") {
            s.terminal.font_family = p.terminal.font_family;
        }
        if r.failed("terminal.cursorStyle") {
            s.terminal.cursor_style = p.terminal.cursor_style;
        }
        if r.failed("terminal.cursorBlink") {
            s.terminal.cursor_blink = p.terminal.cursor_blink;
        }
        if r.failed("documents.fontFamily") {
            s.documents.font_family = p.documents.font_family;
        }
        if r.failed("documents.fontSize") {
            s.documents.font_size = p.documents.font_size;
        }
        if r.failed("documents.defaultMode") {
            s.documents.default_mode = p.documents.default_mode;
        }
        if r.failed("documents.tabWidth") {
            s.documents.tab_width = p.documents.tab_width;
        }
        if r.failed("documents.indentWith") {
            s.documents.indent_with = p.documents.indent_with;
        }
        if r.failed("documents.inlineBlame") {
            s.documents.inline_blame = p.documents.inline_blame;
        }
        if r.failed("documents.scrollPastEnd") {
            s.documents.scroll_past_end = p.documents.scroll_past_end;
        }
        if r.failed("documents.minimap") {
            s.documents.minimap = p.documents.minimap;
        }
        if r.failed("documents.openIn") {
            s.documents.open_in = p.documents.open_in;
        }
        if r.failed("decisions.archiveAfterDays") {
            s.decisions.archive_after_days = p.decisions.archive_after_days;
        }
        if r.failed("decisions.tellClaude") {
            s.decisions.tell_claude = p.decisions.tell_claude;
        }
        if r.failed("tasks.archiveAfterDays") {
            s.tasks.archive_after_days = p.tasks.archive_after_days;
        }
        if r.failed("updates.check") {
            s.updates.check = p.updates.check;
        }
        if r.failed("integration.autoInstall") {
            s.integration.auto_install = p.integration.auto_install;
        }
        if r.failed("rendering.safe") {
            s.rendering.safe = p.rendering.safe;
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
    if let Some(on) = r.get::<bool>("terminal.focusReturn", "true or false") {
        s.terminal.focus_return = on;
    }
    if let Some(prompt) = r.get::<String>("terminal.prompt", "a string") {
        match prompt_problem(&prompt) {
            Some(problem) => r.reject("terminal.prompt", &problem),
            None => s.terminal.prompt = prompt,
        }
    }
    s.explorer.exclude = r.exclude().unwrap_or_default();
    if let Some(dir) = r.ai_workspace_directory("aiWorkspace.defaultDirectory") {
        s.ai_workspace.default_directory = dir;
        s.ai_workspace.default_from_global = true;
    }
    if let Some(start) = r.get::<bool>("claude.autoStart", "true or false") {
        s.claude.auto_start = start;
    }
    if let Some(resume) = r.get::<bool>("claude.resumeFromWorklog", "true or false") {
        s.claude.resume_from_worklog = resume;
    }
    if let Some(notify) = r.get::<bool>("claude.notifyWaiting", "true or false") {
        s.claude.notify_waiting = notify;
    }
    if let Some(follow) = r.get::<bool>("claude.followTheme", "true or false") {
        s.claude.follow_theme = follow;
    }
    if let Some(models) = r.claude_choices("claude.models") {
        s.claude.models = models;
    }
    if let Some(efforts) = r.claude_choices("claude.efforts") {
        s.claude.efforts = efforts;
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
    if let Some(args) = r.get::<Vec<String>>("claude.args", "an array of strings") {
        match claude_args_problem(&args) {
            Some(problem) => r.reject("claude.args", &problem),
            None => {
                s.claude.args_editable = claude_args_settings_problem(&args).is_none();
                s.claude.args = args;
            }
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
    if let Some(show) = r.get::<bool>("explorer.showKodareFolder", "true or false") {
        s.explorer.show_kodare_folder = show;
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
    if let Some(blame) = r.get::<bool>("documents.inlineBlame", "true or false") {
        s.documents.inline_blame = blame;
    }
    if let Some(past) = r.get::<bool>("documents.scrollPastEnd", "true or false") {
        s.documents.scroll_past_end = past;
    }
    if let Some(minimap) = r.get::<bool>("documents.minimap", "true or false") {
        s.documents.minimap = minimap;
    }
    if let Some(check) = r.get::<bool>("updates.check", "true or false") {
        s.updates.check = check;
    }
    if let Some(auto) = r.get::<bool>("integration.autoInstall", "true or false") {
        s.integration.auto_install = auto;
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

/// The fonts, the terminal's cursor, the editor's default mode and the zoom (T-INV-73): bounded and validated, each
/// falling back on its own.
fn read_look_keys(r: &mut Reader<'_>, s: &mut GlobalSettings) {
    for (key, slot) in [
        ("terminal.fontFamily", &mut s.terminal.font_family),
        ("documents.fontFamily", &mut s.documents.font_family),
    ] {
        if let Some(family) = r.get::<String>(key, "a string") {
            let family = family.trim().to_owned();
            match font_family_problem(&family) {
                Some(problem) => r.reject(key, &problem),
                None => *slot = family,
            }
        }
    }
    const CURSORS: &str = "\"block\", \"bar\" or \"underline\"";
    if let Some(style) = r.get::<String>("terminal.cursorStyle", CURSORS) {
        match CursorStyle::parse(&style) {
            Some(c) => s.terminal.cursor_style = c,
            None => r.reject("terminal.cursorStyle", &format!("must be {CURSORS}")),
        }
    }
    if let Some(blink) = r.get::<bool>("terminal.cursorBlink", "true or false") {
        s.terminal.cursor_blink = blink;
    }
    if let Some(size) = r.get::<f64>("documents.fontSize", "a number") {
        if (FONT_SIZE_MIN..=FONT_SIZE_MAX).contains(&size) {
            s.documents.font_size = size;
        } else {
            r.reject(
                "documents.fontSize",
                &format!("must be between {FONT_SIZE_MIN} and {FONT_SIZE_MAX}"),
            );
        }
    }
    const MODES: &str = "\"view\" or \"edit\"";
    if let Some(mode) = r.get::<String>("documents.defaultMode", MODES) {
        match TextMode::parse(&mode) {
            Some(m) => s.documents.default_mode = m,
            None => r.reject("documents.defaultMode", &format!("must be {MODES}")),
        }
    }
    const PLACES: &str = "\"panel\" or \"window\"";
    if let Some(place) = r.get::<String>("documents.openIn", PLACES) {
        match OpenIn::parse(&place) {
            Some(p) => s.documents.open_in = p,
            None => r.reject("documents.openIn", &format!("must be {PLACES}")),
        }
    }
    if let Some(width) = r.tab_width() {
        s.documents.tab_width = width;
    }
    if let Some(with) = r.indent_with() {
        s.documents.indent_with = with;
    }
    if let Some(days) = r.get::<u32>("decisions.archiveAfterDays", "a whole number of days") {
        if days <= ARCHIVE_DAYS_MAX {
            s.decisions.archive_after_days = days;
        } else {
            r.reject(
                "decisions.archiveAfterDays",
                &format!("must be between 0 (never) and {ARCHIVE_DAYS_MAX} days"),
            );
        }
    }
    if let Some(tell) = r.get::<bool>("decisions.tellClaude", "true or false") {
        s.decisions.tell_claude = tell;
    }
    if let Some(days) = r.get::<u32>("tasks.archiveAfterDays", "a whole number of days") {
        if days <= ARCHIVE_DAYS_MAX {
            s.tasks.archive_after_days = days;
        } else {
            r.reject(
                "tasks.archiveAfterDays",
                &format!("must be between 0 (never) and {ARCHIVE_DAYS_MAX} days"),
            );
        }
    }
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
            "jira.jql",
            local.jira_jql.is_some(),
            shared.jira_jql.is_some(),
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
        ("explorer.exclude", local.exclude_set, shared.exclude_set),
        (
            "documents.indentWith",
            local.indent_with.is_some(),
            shared.indent_with.is_some(),
        ),
        (
            "documents.tabWidth",
            local.tab_width.is_some(),
            shared.tab_width.is_some(),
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
    local.jira_jql = local.jira_jql.or(shared.jira_jql);
    local.widgets = local.widgets.or(shared.widgets);
    local.indent_with = local.indent_with.or(shared.indent_with);
    local.tab_width = local.tab_width.or(shared.tab_width);
    local.ai_workspace.directory = local
        .ai_workspace
        .directory
        .or(shared.ai_workspace.directory);
    // The project's own exclude patterns (SET-07): the local file's list when it sets one, else config.json's; either
    // way they extend the global ones (`merge`).
    if !local.exclude_set && shared.exclude_set {
        local.explorer.exclude = shared.explorer.exclude;
        local.exclude_set = true;
    }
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
    r.report_unknown();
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
        if r.failed("jira.jql") {
            s.jira_jql = p.jira_jql;
        }
        if r.failed("aiWorkspace.directory") {
            s.ai_workspace.directory = p.ai_workspace.directory;
        }
        if r.failed("explorer.exclude") {
            s.explorer.exclude = p.explorer.exclude;
            s.exclude_set = p.exclude_set;
        }
        if r.failed("documents.indentWith") {
            s.indent_with = p.indent_with;
        }
        if r.failed("documents.tabWidth") {
            s.tab_width = p.tab_width;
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
    s.indent_with = r.indent_with();
    s.tab_width = r.tab_width();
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
    r.report_unknown();
    r.report_secrets();
    if let Some(p) = previous {
        if r.failed("explorer.exclude") {
            s.explorer.exclude = p.explorer.exclude;
            s.exclude_set = p.exclude_set;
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
        if r.failed("workspace.github.repos") {
            s.github.repos = p.github.repos;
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
        if r.failed("jira.jql") {
            s.jira_jql = p.jira_jql;
        }
        if r.failed("documents.indentWith") {
            s.indent_with = p.indent_with;
        }
        if r.failed("documents.tabWidth") {
            s.tab_width = p.tab_width;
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
    if let Some(exclude) = r.exclude() {
        s.explorer.exclude = exclude;
        s.exclude_set = true;
    }
    s.ai_workspace.directory = r.ai_workspace_directory("aiWorkspace.directory");
    if let Some(show) = r.get::<bool>("workspace.github.notifications", "true or false") {
        s.github.notifications = show;
    }
    if let Some(show) = r.get::<bool>("workspace.github.showOwner", "true or false") {
        s.github.show_owner = show;
    }
    s.github.repos = r.github_repos();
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
    s.jira_jql = r.jira_jql();
    s.indent_with = r.indent_with();
    s.tab_width = r.tab_width();
}

/// Merges global and (optional) project settings: project exclude patterns extend the global ones; the widgets'
/// choices a project sets replace the global ones (D-109), its indentation the global one (TASK-000103).
pub fn merge(global: GlobalSettings, project: Option<ProjectSettings>) -> EffectiveSettings {
    let mut exclude = global.explorer.exclude;
    let mut documents = global.documents;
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
        jira.jql = p.jira_jql;
        if let Some(with) = p.indent_with {
            documents.indent_with = with;
        }
        if let Some(width) = p.tab_width {
            documents.tab_width = width;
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
            show_kodare_folder: global.explorer.show_kodare_folder,
        },
        search,
        ai_workspace: EffectiveAiWorkspace {
            default_directory: global.ai_workspace.default_directory,
            project_directory,
            default_from_global: global.ai_workspace.default_from_global,
        },
        claude: global.claude,
        workspace,
        jira,
        keyboard: global.keyboard,
        documents,
        appearance: global.appearance,
        updates: global.updates,
        integration: global.integration,
        rendering: global.rendering,
        decisions: global.decisions,
        tasks: global.tasks,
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
    let project_exclude = project
        .as_ref()
        .map(|p| p.explorer.exclude.clone())
        .unwrap_or_default();
    let project_documents = project
        .as_ref()
        .map(|p| ProjectDocuments {
            indent_with: p.indent_with,
            tab_width: p.tab_width,
        })
        .unwrap_or_default();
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
        exclude: project_exclude,
        documents: project_documents,
        gitignore: crate::project::gitignore::status(root),
        layout: crate::project::layout::is_layout(
            root,
            &settings.ai_workspace,
            crate::aiws::resolve::home().as_deref(),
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
