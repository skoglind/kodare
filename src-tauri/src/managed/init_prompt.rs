//! The workspace-initialization prompt (REQ-INIT-02..05, ADR-0010 and its addendum, AC-M8-09..12, TASK-000072): the
//! text Kodare gives Claude Code when the user initializes a project's AI workspace.
//!
//! - **Bundled** ([`BUNDLED`], `src-tauri/templates/prompts/workspace-init.md`): general instructions only (REQ-INIT-04:
//!   inspect first; facts, assumptions and open questions apart; invent nothing; non-destructive and idempotent;
//!   report conflicts; follow the project's own method; the Decision Inbox, tasks and the worklog). Its first line is
//!   a template stamp (`workspace-init v<n>`, [`templates::parse_stamp`]). The user's private working method is never
//!   part of it (H6, D-131): a test compares it, and every other embedded template, with
//!   `.kodare/workspace/requirements/sources/02-working-method.md`.
//! - **The user's copy** (`<config>/prompts/workspace-init.md`, [`copy_path`]): "Customize" ([`customize_at`]) creates
//!   it from the bundled text only when nothing is there, and never replaces it; while it exists it is the source,
//!   even when a newer version is bundled ([`InitPromptStatus::newer_bundled`] says so, from the copy's stamp).
//!   "Reset to bundled" ([`reset_at`]) moves it aside in the same folder (`workspace-init.reset-<ms>.md`), so nothing
//!   the user wrote is lost. A copy that cannot be used (unreadable, too large, not UTF-8) is reported, and rendering
//!   refuses rather than falling back to the bundled text the user replaced.
//! - **Only those two sources** (REQ-INIT-03, AC-M8-11): nothing is read from the project or the AI workspace, not even
//!   the rendered file of an earlier run.
//! - **Rendering** ([`render`], [`render_at`]): placeholder substitution only — `{{name}}` for the names in
//!   [`PLACEHOLDERS`], in one pass (a value is never expanded again); any other `{{name}}` stays as written and is
//!   reported. A value with a control character is refused. The result is written atomically to
//!   `<root>/.kodare/prompts/workspace-init.md` ([`RENDERED`]; AC-M8-12), the only file this writes in a project
//!   (AC-M8-15), and only while the AI workspace is usable (`ok`, REQ-INIT-01).

use std::borrow::Cow;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use kodare_core::platform::os::OpenOptionsExt;
use kodare_core::platform::sys;
use serde::Serialize;

use super::templates::parse_stamp;
use crate::aiws::resolve::State;
use crate::aiws::AiwsStatus;
use crate::error::{AppError, AppResult};
use crate::persist::{self, Source as ReadSource};
use crate::project::registry::{prepare_project_kodare_dir, KODARE_DIR};

/// The template name in the stamp.
pub const NAME: &str = "workspace-init";
/// The bundled prompt (REQ-INIT-02).
pub const BUNDLED: &str = include_str!("../../templates/prompts/workspace-init.md");
/// The bundled version, the one in [`BUNDLED`]'s stamp.
pub const BUNDLED_VERSION: u32 = 2;
/// The folder of the user's copy in Kodare's config folder, and of the rendered file in the project's `.kodare/`.
pub const PROMPTS_DIR: &str = "prompts";
/// The file name of the copy and of the rendered prompt.
pub const FILE: &str = "workspace-init.md";
/// The rendered prompt's wire path under the project root (AC-M8-12).
pub const RENDERED: &str = ".kodare/prompts/workspace-init.md";
/// The largest copy Kodare reads.
pub const MAX_BYTES: u64 = 256 * 1024;
/// The longest value put into the prompt.
const MAX_VALUE: usize = 4096;

/// The placeholders [`render`] fills, with what each one names (also the documentation of the user's copy).
pub const PLACEHOLDERS: &[(&str, &str)] = &[
    ("project_name", "the project folder's name"),
    ("project_root", "the project folder, absolute"),
    (
        "ai_workspace",
        "the AI workspace: relative to the project folder when inside it, else absolute",
    ),
    ("decisions_dir", "the AI workspace's decisions/ folder"),
    ("tasks_dir", "the AI workspace's tasks/ folder"),
    ("worklog_dir", "the AI workspace's worklog/ folder"),
    (
        "status_file",
        "the initialization status file, .kodare/init-status.json in the AI workspace (init-status.json in the Kodare \
         layout's .kodare/)",
    ),
    (
        "decision_cli",
        "the Decision Inbox command, kodare-decision",
    ),
    ("task_cli", "the task command, kodare-task"),
    (
        "setup_decision",
        "the setup decision Kodare created (its ID), or why it could not (TASK-000081)",
    ),
    (
        "documentation_dir",
        "the AI workspace's documentation/ folder",
    ),
    (
        "status_cli",
        "the command that records the initialization's status, kodare-task init (TASK-000073)",
    ),
    (
        "kodare_md",
        "KODARE.md: .kodare/KODARE.md in the Kodare layout, else KODARE.md in the project folder",
    ),
];

/// The user's copy: `<config>/prompts/workspace-init.md`.
pub fn copy_path(config_dir: &Path) -> PathBuf {
    config_dir.join(PROMPTS_DIR).join(FILE)
}

/// Where the prompt comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PromptSource {
    Bundled,
    /// The user's copy in Kodare's config folder.
    Copy,
}

/// The prompt's source as Settings shows it (`init_prompt_status`, AC-M8-10).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitPromptStatus {
    pub bundled_version: u32,
    /// Where the user's copy is, or would be; None without a config folder (neither XDG_CONFIG_HOME nor HOME).
    pub copy_path: Option<String>,
    /// Something is at the copy's path: it is the source (or, with [`Self::problem`], rendering refuses).
    pub customized: bool,
    /// The bundled version the copy was made from (its stamp); None without a copy or when its stamp is gone.
    pub copy_version: Option<u32>,
    /// A newer version is bundled than the copy's (never applied to the copy).
    pub newer_bundled: bool,
    /// Why the copy cannot be used.
    pub problem: Option<String>,
}

/// The copy as read: its text, or why it cannot be used. None when nothing is at its path.
fn read_copy(path: &Path) -> Option<Result<String, String>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return None,
        Err(e) => return Some(Err(e.to_string())),
        Ok(_) => {}
    }
    // The config folder is the user's own: a link (a dotfile repository) is followed.
    Some(
        persist::read_bounded(path, ReadSource::Config, MAX_BYTES)
            .map_err(|e| match e.kind() {
                ErrorKind::NotFound => "it is a link to nothing".to_owned(),
                _ => e.to_string(),
            })
            .and_then(|bytes| String::from_utf8(bytes).map_err(|_| "it is not UTF-8 text".into())),
    )
}

/// The version in `text`'s `workspace-init` stamp.
fn version_of(text: &str) -> Option<u32> {
    parse_stamp(text.as_bytes())
        .filter(|s| s.name == NAME)
        .map(|s| s.version)
}

/// The prompt's source in the config folder `config_dir` (None: there is none).
pub fn status_at(config_dir: Option<&Path>) -> InitPromptStatus {
    let path = config_dir.map(copy_path);
    let copy = path.as_deref().and_then(read_copy);
    let copy_version = match &copy {
        Some(Ok(text)) => version_of(text),
        _ => None,
    };
    InitPromptStatus {
        bundled_version: BUNDLED_VERSION,
        copy_path: path.map(|p| p.display().to_string()),
        customized: copy.is_some(),
        copy_version,
        newer_bundled: copy_version.is_some_and(|v| v < BUNDLED_VERSION),
        problem: match copy {
            Some(Err(why)) => Some(why),
            _ => None,
        },
    }
}

/// The prompt's text and where it comes from: the user's copy when one is there (an error when it cannot be used),
/// else the bundled one. Never anything in a project (REQ-INIT-03).
pub fn source_at(config_dir: Option<&Path>) -> AppResult<(PromptSource, Cow<'static, str>)> {
    let Some(path) = config_dir.map(copy_path) else {
        return Ok((PromptSource::Bundled, Cow::Borrowed(BUNDLED)));
    };
    match read_copy(&path) {
        None => Ok((PromptSource::Bundled, Cow::Borrowed(BUNDLED))),
        Some(Ok(text)) => Ok((PromptSource::Copy, Cow::Owned(text))),
        Some(Err(why)) => Err(AppError::Invalid(format!(
            "your initialization prompt {} cannot be used: {why}; fix it, or reset it to the bundled one in Settings",
            path.display()
        ))),
    }
}

fn no_config_dir() -> AppError {
    AppError::Unavailable("neither XDG_CONFIG_HOME nor HOME is usable".into())
}

/// "Customize" (AC-M8-10): creates the user's copy from the bundled prompt when nothing is at its path (exclusive
/// create, 0600, a link in its place not followed); an existing copy is left exactly as it is. Returns the status.
pub fn customize_at(config_dir: Option<&Path>) -> AppResult<InitPromptStatus> {
    let config = config_dir.ok_or_else(no_config_dir)?;
    let dir = config.join(PROMPTS_DIR);
    for d in [config, dir.as_path()] {
        crate::paths::create_private_dir(d).map_err(|e| AppError::io_at(d, e))?;
    }
    let path = copy_path(config);
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(sys::O_NOFOLLOW)
        .open(&path)
    {
        Ok(mut file) => {
            if let Err(e) = file
                .write_all(BUNDLED.as_bytes())
                .and_then(|()| file.sync_all())
            {
                // A cut-off copy would be the source from now on: it is this call's own file.
                drop(file);
                let _ = fs::remove_file(&path);
                return Err(AppError::io_at(&path, e));
            }
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(AppError::io_at(&path, e)),
    }
    Ok(status_at(Some(config)))
}

/// "Reset to bundled": the user's copy stops being the source. It is moved aside in its folder as
/// `workspace-init.reset-<now_ms>.md` (a link is moved, not its target; an existing name is never replaced), so
/// nothing the user wrote is lost. Returns where it went; None when there was no copy.
pub fn reset_at(config_dir: Option<&Path>, now_ms: u128) -> AppResult<Option<PathBuf>> {
    let config = config_dir.ok_or_else(no_config_dir)?;
    let path = copy_path(config);
    if let Err(e) = fs::symlink_metadata(&path) {
        return match e.kind() {
            ErrorKind::NotFound => Ok(None),
            _ => Err(AppError::io_at(&path, e)),
        };
    }
    let dir = config.join(PROMPTS_DIR);
    for n in 0..100 {
        let name = match n {
            0 => format!("workspace-init.reset-{now_ms}.md"),
            n => format!("workspace-init.reset-{now_ms}-{n}.md"),
        };
        let aside = dir.join(name);
        // A hard link never replaces an existing name and does not follow a link (linkat without
        // AT_SYMLINK_FOLLOW); the copy's own name is removed only once the new one exists.
        match fs::hard_link(&path, &aside) {
            Ok(()) => {
                fs::remove_file(&path).map_err(|e| AppError::io_at(&path, e))?;
                return Ok(Some(aside));
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(AppError::io_at(&aside, e)),
        }
    }
    Err(AppError::Io(format!(
        "{}: no free name to keep the copy under",
        dir.display()
    )))
}

/// A rendered prompt (`init_prompt_render`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedPrompt {
    /// The rendered file's wire path under the project root ([`RENDERED`]).
    pub path: String,
    pub source: PromptSource,
    /// The bundled version, or the version the copy was made from (None when its stamp is gone).
    pub version: Option<u32>,
    /// `{{name}}` placeholders the source has that Kodare does not fill (left as written), sorted, once each.
    pub unknown: Vec<String>,
}

/// The values of [`PLACEHOLDERS`] for the project at `root` (canonical) and its AI workspace `status`, as Claude Code
/// sees them from the project folder. Refused when one has a control character (it would change the prompt's
/// meaning, not only name a place) or is overlong.
pub fn values(
    root: &Path,
    status: &AiwsStatus,
    setup: &super::setup_decision::Setup,
) -> AppResult<Vec<(&'static str, String)>> {
    let root_text = root.display().to_string();
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root_text.clone());
    let aiws = match (&status.wire_path, status.inside_root) {
        (Some(wire), true) => wire.clone(),
        _ => status.path.clone(),
    };
    let under = |rel: &str| format!("{aiws}/{rel}");
    // The Kodare layout (TASK-000078): `.kodare/` keeps its records in itself, and holds KODARE.md (TASK-000080).
    let layout = status.inside_root && crate::project::registry::is_kodare_dir(&status.abs);
    // Decided on the absolute path (`aiws` is relative inside the project). `/`-separated as the other values (a
    // joined path has `\` on Windows, TASK-000132).
    let status_file = if layout {
        "init-status.json".to_owned()
    } else {
        format!("{}/init-status.json", crate::project::registry::KODARE_DIR)
    };
    let values = vec![
        ("project_name", name),
        ("project_root", root_text),
        ("decisions_dir", under("decisions")),
        ("tasks_dir", under("tasks")),
        ("worklog_dir", under("worklog")),
        ("status_file", under(&status_file)),
        ("documentation_dir", under("documentation")),
        (
            "kodare_md",
            if layout {
                ".kodare/KODARE.md"
            } else {
                "KODARE.md"
            }
            .to_owned(),
        ),
        ("setup_decision", setup.text()),
        ("status_cli", "kodare-task init".to_owned()),
        ("ai_workspace", aiws),
        ("decision_cli", "kodare-decision".to_owned()),
        ("task_cli", "kodare-task".to_owned()),
    ];
    for (key, value) in &values {
        if value.len() > MAX_VALUE || value.chars().any(unsafe_char) {
            return Err(AppError::Invalid(format!(
                "the {} cannot be named in the prompt: it has a control character or is too long",
                PLACEHOLDERS
                    .iter()
                    .find(|(k, _)| k == key)
                    .map_or(*key, |(_, what)| what)
            )));
        }
    }
    Ok(values)
}

/// A control character, or a Unicode direction control (which can make text read differently from what it says).
fn unsafe_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// A placeholder name: lower-case letters, digits and `_`, starting with a letter, at most 32 bytes.
fn placeholder_name(s: &str) -> bool {
    (1..=32).contains(&s.len())
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// `source` with every `{{name}}` of `values` replaced by its value, in one pass; the names it has that `values`
/// does not (sorted, once each). Anything else between braces is left as written.
pub fn render(source: &str, values: &[(&str, String)]) -> (String, Vec<String>) {
    let mut out = String::with_capacity(source.len() + 1024);
    let mut unknown: Vec<String> = Vec::new();
    let mut rest = source;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let name = after
            .find("}}")
            .map(|end| &after[..end])
            .filter(|n| placeholder_name(n));
        match name {
            Some(name) => {
                match values.iter().find(|(k, _)| *k == name) {
                    Some((_, value)) => out.push_str(value),
                    None => {
                        out.push_str(&rest[start..start + 4 + name.len()]);
                        if !unknown.iter().any(|u| u == name) {
                            unknown.push(name.to_owned());
                        }
                    }
                }
                rest = &after[name.len() + 2..];
            }
            None => {
                out.push_str("{{");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    unknown.sort();
    (out, unknown)
}

/// The rendered file's text: the source's own stamp line gives way to a line saying what the file is.
fn rendered_text(source: &str, from: PromptSource, version: Option<u32>, body: &str) -> String {
    let rest = if version_of(source).is_some() {
        body.split_once('\n').map_or("", |(_, rest)| rest)
    } else {
        body
    };
    let version = version.map_or("an unknown version".to_owned(), |v| format!("v{v}"));
    let from = match from {
        PromptSource::Bundled => {
            format!("the initialization prompt bundled with Kodare ({NAME} {version})")
        }
        PromptSource::Copy => format!(
            "your own initialization prompt in Kodare's config folder (made from {NAME} {version})"
        ),
    };
    let sep = if version_of(source).is_some() {
        "\n"
    } else {
        "\n\n"
    };
    format!(
        "<!-- Kodare rendered this file from {from} for this project. It is written again each time initialization \
         starts: change the prompt in Kodare's Settings, not here. -->{sep}{rest}"
    )
}

/// Renders the prompt for the project at `root` (canonical, with UUID `project_id`) and writes it to
/// `<root>/.kodare/prompts/workspace-init.md` atomically (AC-M8-12). Refused unless the project's AI workspace is
/// `ok` (REQ-INIT-01), when the user's copy cannot be used, or when a value cannot be named safely.
pub fn render_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<RenderedPrompt> {
    let status = crate::aiws::resolve_at(root, project_id, config_dir, home);
    usable(&status)?;
    let (from, source) = source_at(config_dir)?;
    let version = match from {
        PromptSource::Bundled => Some(BUNDLED_VERSION),
        PromptSource::Copy => version_of(&source),
    };
    // The setup decision, once (TASK-000081): created before the prompt names it.
    let setup = super::setup_decision::ensure_with(
        crate::aiws::lock::Locks::global(),
        &status,
        project_id,
        root,
    );
    let (body, unknown) = render(&source, &values(root, &status, &setup)?);
    let text = rendered_text(&source, from, version, &body);
    write_rendered(root, text.as_bytes())?;
    Ok(RenderedPrompt {
        path: RENDERED.to_owned(),
        source: from,
        version,
        unknown,
    })
}

/// Refuses an AI workspace initialization cannot use.
fn usable(status: &AiwsStatus) -> AppResult<()> {
    let why = match status.state {
        State::Ok => return Ok(()),
        State::NotWritable => {
            return Err(AppError::NotWritable(format!(
                "the AI workspace {} is read-only",
                status.path
            )))
        }
        State::Missing => "does not exist yet; create it first",
        State::NotADirectory => "is not a folder",
        State::Inaccessible => "cannot be opened (no permission)",
        State::Unconfirmed => "is outside the project and has not been confirmed yet",
        State::Refused => "is a folder Kodare does not use as an AI workspace",
    };
    Err(AppError::Unavailable(format!(
        "the AI workspace {} {why}",
        status.path
    )))
}

/// Writes the rendered prompt to `<root>/.kodare/prompts/workspace-init.md`: `.kodare/` and `prompts/` real folders
/// (created when missing; a link refused), the file replaced atomically (a link in its place is replaced, not
/// followed).
fn write_rendered(root: &Path, bytes: &[u8]) -> AppResult<()> {
    write_rendered_as(root, FILE, bytes)
}

/// Writes a rendered prompt `name` into `<root>/.kodare/prompts/` (atomically, never through a link).
fn write_rendered_as(root: &Path, name: &str, bytes: &[u8]) -> AppResult<()> {
    prepare_project_kodare_dir(root)?;
    let dir = root.join(KODARE_DIR).join(PROMPTS_DIR);
    match fs::symlink_metadata(&dir) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => {
            return Err(AppError::NotWritable(format!(
                "{} is not a folder",
                dir.display()
            )))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => match fs::create_dir(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists && dir.is_dir() => {}
            Err(e) => return Err(AppError::io_at(&dir, e)),
        },
        Err(e) => return Err(AppError::io_at(&dir, e)),
    }
    persist::atomic_write(&dir.join(name), bytes)
}

/// The rebuild prompt (TASK-000083): bundled only, generic, stamped `workspace-rebuild v1`.
pub const REBUILD_BUNDLED: &str = include_str!("../../templates/prompts/workspace-rebuild.md");
/// Its file name, and its wire path under the project root once rendered.
pub const REBUILD_FILE: &str = "workspace-rebuild.md";
pub const REBUILD_RENDERED: &str = ".kodare/prompts/workspace-rebuild.md";

/// A rendered rebuild prompt (`rebuild_prompt_render`): where it is, its text (shown before anything is sent), and
/// placeholders it has that Kodare does not fill.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildPrompt {
    pub path: String,
    pub text: String,
    pub unknown: Vec<String>,
}

/// Renders the rebuild prompt for the project at `root` into `.kodare/prompts/` (TASK-000083). Refused when the AI
/// workspace cannot be used, or already is the Kodare layout's `.kodare/`. Writes only that file.
pub fn rebuild_render_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<RebuildPrompt> {
    let status = crate::aiws::resolve_at(root, project_id, config_dir, home);
    usable(&status)?;
    if status.inside_root && crate::project::registry::is_kodare_dir(&status.abs) {
        return Err(AppError::Invalid(
            "the project already uses Kodare's layout (.kodare/ is its AI workspace)".into(),
        ));
    }
    let setup = super::setup_decision::Setup::NotCreated("not part of a rebuild".into());
    let (body, unknown) = render(REBUILD_BUNDLED, &values(root, &status, &setup)?);
    // The stamp is Kodare's, not an instruction: the rendered file starts at the title.
    let text = body
        .split_once('\n')
        .map_or("", |(_, rest)| rest)
        .trim_start_matches('\n')
        .to_owned();
    write_rendered_as(root, REBUILD_FILE, text.as_bytes())?;
    Ok(RebuildPrompt {
        path: REBUILD_RENDERED.to_owned(),
        text,
        unknown,
    })
}

/// Renders the rebuild prompt of open project `id` (TASK-000083); the frontend shows it, then the line, and sends
/// nothing before the user confirms.
#[tauri::command(async)]
pub fn rebuild_prompt_render(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<RebuildPrompt> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    rebuild_render_at(
        &root,
        &project_id,
        crate::paths::config_dir().as_deref(),
        crate::aiws::resolve::home().as_deref(),
    )
}

/// The initialization prompt's source: bundled or the user's copy, its versions (Settings, AC-M8-10).
#[tauri::command(async)]
pub fn init_prompt_status() -> InitPromptStatus {
    status_at(crate::paths::config_dir().as_deref())
}

/// "Customize": creates the user's copy when it is missing (never replaces one).
#[tauri::command(async)]
pub fn init_prompt_customize() -> AppResult<InitPromptStatus> {
    customize_at(crate::paths::config_dir().as_deref())
}

/// "Reset to bundled": moves the user's copy aside; returns where it was kept (None: there was none).
#[tauri::command(async)]
pub fn init_prompt_reset() -> AppResult<Option<String>> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    reset_at(crate::paths::config_dir().as_deref(), now)
        .map(|kept| kept.map(|p| p.display().to_string()))
}

/// Shows the user's copy in the system file manager; refused while there is none.
#[tauri::command]
pub async fn init_prompt_reveal() -> AppResult<()> {
    let config = crate::paths::config_dir().ok_or_else(no_config_dir)?;
    let path = copy_path(&config);
    if fs::symlink_metadata(&path).is_err() {
        return Err(AppError::Invalid(format!(
            "{} does not exist yet; Customize creates it",
            path.display()
        )));
    }
    crate::fs::reveal::show(path, config.join(PROMPTS_DIR)).await
}

/// Renders the prompt for project `id` into its `.kodare/prompts/workspace-init.md` (AC-M8-12); the delivery
/// (TASK-000073) names that file in its line.
#[tauri::command(async)]
pub fn init_prompt_render(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<RenderedPrompt> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    render_at(
        &root,
        &project_id,
        crate::paths::config_dir().as_deref(),
        crate::aiws::resolve::home().as_deref(),
    )
}

/// The initialization status of a project (`init_status`, REQ-INIT-06, AC-M8-14): the status file as read (untrusted),
/// and whether the AI workspace can be initialized now. The frontend derives `interrupted` (running, but no Claude
/// Code in the upper terminal) — the backend does not know the terminals' foreground.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitStatus {
    /// The AI workspace is usable (`ok`): initialization is available.
    pub available: bool,
    pub file: crate::aiws::init_status::Read,
}

/// [`InitStatus`] of the project at `root`.
pub fn init_status_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> InitStatus {
    let status = crate::aiws::resolve_at(root, project_id, config_dir, home);
    let available = status.state == State::Ok;
    let file = if matches!(status.state, State::Ok | State::NotWritable) {
        crate::aiws::init_status::read(&status.canonical)
    } else {
        crate::aiws::init_status::Read::None
    };
    InitStatus { available, file }
}

/// After the line reached Claude Code (AC-M8-13): `running`, written by Kodare through its write gate (H9) into the
/// AI workspace's records folder — created like the owner record's when missing. Returns the status after it.
pub fn delivered_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<InitStatus> {
    let status = crate::aiws::resolve_at(root, project_id, config_dir, home);
    usable(&status)?;
    crate::aiws::lock::gate(&status, project_id, root)
        .map_err(|r| AppError::Unavailable(r.message()))?;
    crate::project::registry::prepare_records_dir(&status.canonical)?;
    crate::aiws::init_status::write(
        &status.canonical,
        crate::aiws::init_status::State::Running,
        crate::aiws::init_status::Writer::Kodare,
        None,
    )?;
    Ok(init_status_at(root, project_id, config_dir, home))
}

/// The initialization status of open project `id`.
#[tauri::command(async)]
pub fn init_status(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<InitStatus> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    Ok(init_status_at(
        &root,
        &project_id,
        crate::paths::config_dir().as_deref(),
        crate::aiws::resolve::home().as_deref(),
    ))
}

/// The frontend delivered the initialization line (or started Claude Code with it, or gave it to the user to paste,
/// TASK-000086): `running`, and the Activity row `initialization.delivered` (D-085) naming how (`sent` / `started` /
/// `copied`).
#[tauri::command(async)]
pub fn init_delivered(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    id: String,
    how: String,
) -> AppResult<InitStatus> {
    if !matches!(how.as_str(), "sent" | "started" | "copied") {
        return Err(AppError::Invalid(format!("unknown delivery {how}")));
    }
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let out = delivered_at(
        &root,
        &project_id,
        crate::paths::config_dir().as_deref(),
        crate::aiws::resolve::home().as_deref(),
    )?;
    activity.record(
        &root,
        &crate::activity::Event::new(
            crate::activity::EventSource::Kodare,
            "initialization.delivered",
            serde_json::json!({ "how": how, "prompt": RENDERED }),
        ),
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vals() -> Vec<(&'static str, String)> {
        vec![
            ("project_root", "/p".to_owned()),
            ("ai_workspace", "{{project_root}}".to_owned()),
        ]
    }

    #[test]
    fn the_bundled_prompt_carries_its_stamp_and_uses_only_known_placeholders() {
        assert_eq!(version_of(BUNDLED), Some(BUNDLED_VERSION));
        let all: Vec<(&str, String)> = PLACEHOLDERS
            .iter()
            .map(|(k, _)| (*k, "x".to_owned()))
            .collect();
        let (text, unknown) = render(BUNDLED, &all);
        assert!(unknown.is_empty(), "{unknown:?}");
        assert!(!text.contains("{{"));
        // Every placeholder is used, so none is documented for nothing.
        for (k, _) in PLACEHOLDERS {
            assert!(BUNDLED.contains(&format!("{{{{{k}}}}}")), "{k}");
        }
    }

    #[test]
    fn the_bundled_prompt_says_what_req_init_04_asks() {
        // REQ-INIT-04: inspect first, facts / assumptions / open questions, invent nothing, non-destructive and
        // idempotent, conflicts, the project's own method, the Decision Inbox; and the tasks and the worklog.
        for needle in [
            "Look before you write",
            "Keep facts, assumptions and open questions apart",
            "Invent nothing",
            "Change nothing that exists; make every step safe to repeat",
            "Report conflicts",
            "Follow the project's own way of working",
            "Decision Inbox",
            "{{decision_cli}}",
            "{{task_cli}}",
            "{{worklog_dir}}/worklog.md",
        ] {
            assert!(BUNDLED.contains(needle), "{needle}");
        }
    }

    #[test]
    fn renders_in_one_pass_and_reports_unknown_names() {
        let (text, unknown) = render(
            "a {{project_root}} b {{ai_workspace}} {{nope}} {{nope}} {{Not}} {{ x }} {{ {{project_root}}}} {{",
            &vals(),
        );
        assert_eq!(
            text,
            "a /p b {{project_root}} {{nope}} {{nope}} {{Not}} {{ x }} {{ /p}} {{"
        );
        assert_eq!(unknown, vec!["nope".to_owned()]);
        assert_eq!(render("", &vals()), (String::new(), vec![]));
        assert_eq!(render("}} {{}}", &vals()).0, "}} {{}}");
        // Multi-byte text around a placeholder.
        assert_eq!(render("å{{project_root}}ä", &vals()).0, "å/pä");
    }

    #[test]
    fn the_rendered_text_names_its_source_instead_of_the_stamp() {
        let src = "<!-- Kodare template workspace-init v1. x -->\n\n# T\n";
        let t = rendered_text(src, PromptSource::Bundled, Some(1), src);
        assert!(
            t.starts_with("<!-- Kodare rendered this file from the initialization prompt bundled")
        );
        assert!(t.ends_with("-->\n\n# T\n"), "{t}");
        assert!(!t.contains("Kodare template"));
        let t = rendered_text("# Mine\n", PromptSource::Copy, None, "# Mine\n");
        assert!(t.contains("your own initialization prompt"));
        assert!(t.contains("an unknown version"));
        assert!(t.ends_with("-->\n\n# Mine\n"), "{t}");
    }

    #[test]
    fn placeholder_names() {
        for ok in ["a", "project_root", "x1"] {
            assert!(placeholder_name(ok), "{ok}");
        }
        for bad in ["", "A", "1a", "_a", "a-b", "a b", &"a".repeat(33)] {
            assert!(!placeholder_name(bad), "{bad}");
        }
    }
}
