//! The instruction for Claude Code when the user initializes the AI workspace.
//! - Only the bundled text is used: nothing is read from the project, the AI workspace or the
//!   config folder. The user's private working method is never part of it, which a test proves.
//! - Placeholders are filled in one pass, so a value is never expanded again, and a value with a
//!   control character is refused.
//! - The rendered file under `.kodare/prompts/` is the only one written, and only while the AI
//!   workspace is `ok`.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::Serialize;

use crate::aiws::resolve::State;
use crate::aiws::{AiwsStatus, At};
use crate::error::{AppError, AppResult};
use crate::persist;
use crate::project::registry::KODARE_DIR;
use kodare_core::fs::guard::Access;

/// In the stamp.
pub const NAME: &str = "workspace-init";
pub const BUNDLED: &str = include_str!("../../templates/prompts/workspace-init.md");
/// The one in [`BUNDLED`]'s stamp.
pub const BUNDLED_VERSION: u32 = 5;
/// Under the project's `.kodare/`.
pub const PROMPTS_DIR: &str = "prompts";
pub const FILE: &str = "workspace-init.md";
pub const RENDERED: &str = ".kodare/prompts/workspace-init.md";
/// In bytes.
const MAX_VALUE: usize = 4096;

/// With what each one names.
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
        "the setup decision Kodare created (its ID), or why it could not",
    ),
    (
        "documentation_dir",
        "the AI workspace's documentation/ folder",
    ),
    (
        "status_cli",
        "the command that records the initialization's status, kodare-task init",
    ),
    (
        "kodare_md",
        "KODARE.md: .kodare/KODARE.md in the Kodare layout, else KODARE.md in the project folder",
    ),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedPrompt {
    pub path: String,
    pub version: u32,
    /// Placeholders Kodare does not fill, left as written: sorted, once each.
    pub unknown: Vec<String>,
}

/// [`places`] and the setup decision.
pub fn values(
    root: &Path,
    status: &AiwsStatus,
    setup: &super::setup_decision::Setup,
) -> AppResult<Vec<(&'static str, String)>> {
    let mut values = places(root, status)?;
    values.push(("setup_decision", setup.text()));
    checked(values)
}

/// As Claude Code finds it from the project folder.
pub fn ai_workspace(status: &AiwsStatus) -> String {
    match (&status.wire_path, status.inside_root) {
        (Some(wire), true) => wire.clone(),
        _ => status.path.clone(),
    }
}

/// As Claude Code sees them from the project folder; `root` is canonical.
pub(super) fn places(root: &Path, status: &AiwsStatus) -> AppResult<Vec<(&'static str, String)>> {
    let root_text = root.display().to_string();
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| root_text.clone());
    let aiws = ai_workspace(status);
    let under = |rel: &str| format!("{aiws}/{rel}");
    // There `.kodare/` keeps its records in itself, and holds KODARE.md.
    let layout = status.inside_root && crate::project::registry::is_kodare_dir(&status.abs);
    // Decided on the absolute path, as `aiws` is relative inside the project; `/`-separated also on
    // Windows.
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
        ("status_cli", "kodare-task init".to_owned()),
        ("ai_workspace", aiws),
        ("decision_cli", "kodare-decision".to_owned()),
        ("task_cli", "kodare-task".to_owned()),
    ];
    checked(values)
}

/// Refused with a control character, which would change the prompt's meaning, or when overlong.
fn checked(values: Vec<(&'static str, String)>) -> AppResult<Vec<(&'static str, String)>> {
    for (key, value) in &values {
        if value.len() > MAX_VALUE || unsafe_text(value) {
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

/// More than one line, or something in it that the user cannot see.
fn unsafe_text(text: &str) -> bool {
    text.contains(['\n', '\t']) || kodare_core::text::has_hidden(text)
}

/// Lower-case letters, digits and `_`, starting with a letter, at most 32 bytes.
fn placeholder_name(s: &str) -> bool {
    (1..=32).contains(&s.len())
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// In one pass; also the names `values` does not have. Anything else between braces is left as
/// written.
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

/// The stamp line gives way to one saying what the file is.
fn rendered_text(body: &str) -> String {
    let rest = body.split_once('\n').map_or("", |(_, rest)| rest);
    format!(
        "<!-- Kodare rendered this file from the initialization prompt bundled with Kodare ({NAME} v{BUNDLED_VERSION}) \
         for this project. It is written again each time initialization starts: change nothing here. -->\n{rest}"
    )
}

/// Refused unless the AI workspace is `ok`, or when a value cannot be named safely.
pub fn render_at(at: &At<'_>) -> AppResult<RenderedPrompt> {
    let root = &at.root;
    let status = crate::aiws::resolve_at(at);
    status.usable(Access::Write)?;
    // Created before the prompt names it.
    let setup = super::setup_decision::ensure_with(at.locks, &status, &at.project_id, root);
    let (body, unknown) = render(BUNDLED, &values(root, &status, &setup)?);
    let text = rendered_text(&body);
    write_rendered(root, text.as_bytes())?;
    Ok(RenderedPrompt {
        path: RENDERED.to_owned(),
        version: BUNDLED_VERSION,
        unknown,
    })
}

/// `.kodare/` and `prompts/` must be real folders; the file is replaced atomically, and a link in
/// its place is replaced, not followed.
fn write_rendered(root: &Path, bytes: &[u8]) -> AppResult<()> {
    write_rendered_as(root, FILE, bytes)
}

/// Into `<root>/.kodare/prompts/`, as [`write_rendered`].
pub(super) fn write_rendered_as(root: &Path, name: &str, bytes: &[u8]) -> AppResult<()> {
    kodare_core::project::layout::prepare(root)?;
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

#[tauri::command(async)]
pub fn init_prompt_render(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<RenderedPrompt> {
    render_at(&registry.at(&id)?)
}

/// The status file as read (untrusted). The page derives `interrupted` itself: the backend does not
/// know what runs in the terminals.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitStatus {
    /// The AI workspace is `ok`.
    pub available: bool,
    pub file: crate::aiws::init_status::Read,
}

pub fn init_status_at(at: &At<'_>) -> InitStatus {
    let status = crate::aiws::resolve_at(at);
    let available = status.state == State::Ok;
    let file = if matches!(status.state, State::Ok | State::NotWritable) {
        crate::aiws::init_status::read(&status.canonical)
    } else {
        crate::aiws::init_status::Read::None
    };
    InitStatus { available, file }
}

/// After the line reached Claude Code: records `running`, through the write gate.
pub fn delivered_at(at: &At<'_>) -> AppResult<InitStatus> {
    let status = crate::aiws::resolve_at(at);
    status.usable(Access::Write)?;
    crate::aiws::lock::gate_with(at.locks, &status, &at.project_id, &at.root)
        .map_err(|r| AppError::Unavailable(r.message()))?;
    crate::project::registry::prepare_records_dir(&status.canonical)?;
    crate::aiws::init_status::write(
        &status.canonical,
        crate::aiws::init_status::State::Running,
        crate::aiws::init_status::Writer::Kodare,
        None,
    )?;
    Ok(init_status_at(at))
}

#[tauri::command(async)]
pub fn init_status(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<InitStatus> {
    Ok(init_status_at(&registry.at(&id)?))
}

/// `how` is `sent`, `started` or `copied`.
#[tauri::command(async)]
pub fn init_delivered(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    how: String,
) -> AppResult<InitStatus> {
    if !matches!(how.as_str(), "sent" | "started" | "copied") {
        return Err(AppError::Invalid(format!("unknown delivery {how}")));
    }
    delivered_at(&registry.at(&id)?)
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
    fn renders_in_one_pass_and_reports_unknown_names() {
        let (text, unknown) = render(
            "a {{project_root}} b {{ai_workspace}} {{nope}} {{nope}} {{Not}} {{1a}} {{ x }} {{ {{project_root}}}} {{",
            &vals(),
        );
        assert_eq!(
            text,
            "a /p b {{project_root}} {{nope}} {{nope}} {{Not}} {{1a}} {{ x }} {{ /p}} {{"
        );
        assert_eq!(unknown, vec!["nope".to_owned()]);
        assert_eq!(render("", &vals()), (String::new(), vec![]));
        assert_eq!(render("}} {{}}", &vals()).0, "}} {{}}");
        // Multi-byte text around a placeholder.
        assert_eq!(render("å{{project_root}}ä", &vals()).0, "å/pä");
    }
}
