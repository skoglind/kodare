//! Claude Code sessions (REQ-AGT-03, -07, ADR-0012, T-M10-02): `claude agents --json [--all]`, parsed defensively.
//!
//! Only what the CLI reports is kept; a field that is missing or of another type is unknown (None), never inferred.
//! Unknown fields are ignored, unknown `state` / `status` values are kept verbatim. Output that is not a JSON array
//! is an error the widget shows. Each session is matched to the open projects whose canonical root contains its
//! canonical `cwd` (a sibling folder with a common prefix is not inside).

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::claude_cli::{self, Discovery};

/// One Claude Code session as the CLI reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// The background job id (`claude attach` / `logs` take it); interactive sessions have none.
    pub id: Option<String>,
    pub session_id: Option<String>,
    pub pid: Option<u64>,
    pub cwd: Option<String>,
    /// "interactive", "background", … (verbatim).
    pub kind: Option<String>,
    /// Milliseconds since the epoch.
    pub started_at: Option<i64>,
    pub name: Option<String>,
    /// A background job's state ("working", "done", …), verbatim.
    pub state: Option<String>,
    /// An interactive session's status ("busy", "idle", "waiting", …), verbatim.
    pub status: Option<String>,
    pub waiting_for: Option<String>,
    /// Open projects (session ids) whose root contains `cwd`.
    pub projects: Vec<String>,
}

/// What `agents_list` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AgentsList {
    Sessions {
        sessions: Vec<Session>,
    },
    /// `claude` was not found (Settings says where it was looked for).
    CliMissing,
}

/// At most this many sessions are kept from one answer.
pub const MAX_SESSIONS: usize = 500;

/// Parses `claude agents --json` output. Err: not a JSON array.
pub fn parse(out: &[u8]) -> Result<Vec<Session>, String> {
    let value: serde_json::Value = serde_json::from_slice(out)
        .map_err(|_| "claude agents --json did not answer with JSON".to_owned())?;
    let serde_json::Value::Array(items) = value else {
        return Err("claude agents --json did not answer with a list".to_owned());
    };
    let text = |o: &serde_json::Map<String, serde_json::Value>, k: &str| {
        o.get(k)
            .and_then(|v| v.as_str())
            .map(|s| s.chars().take(1000).collect::<String>())
    };
    Ok(items
        .iter()
        .filter_map(|v| v.as_object())
        .take(MAX_SESSIONS)
        .map(|o| Session {
            id: text(o, "id"),
            session_id: text(o, "sessionId"),
            pid: o.get("pid").and_then(|v| v.as_u64()),
            cwd: text(o, "cwd"),
            kind: text(o, "kind"),
            started_at: o.get("startedAt").and_then(|v| v.as_i64()),
            name: text(o, "name"),
            state: text(o, "state"),
            status: text(o, "status"),
            waiting_for: text(o, "waitingFor"),
            projects: Vec::new(),
        })
        .collect())
}

/// Fills each session's `projects`: the open projects whose canonical root is its canonical `cwd` or contains it.
pub fn match_projects(sessions: &mut [Session], roots: &[(String, PathBuf)]) {
    for s in sessions {
        let Some(cwd) = s.cwd.as_deref().filter(|c| Path::new(c).is_absolute()) else {
            continue;
        };
        let cwd = std::fs::canonicalize(cwd).unwrap_or_else(|_| PathBuf::from(cwd));
        s.projects = roots
            .iter()
            .filter(|(_, root)| cwd.starts_with(root))
            .map(|(id, _)| id.clone())
            .collect();
    }
}

/// Runs `claude agents --json` (`--all`: completed background jobs too) with the `claude` found for `configured`.
pub fn list(configured: Option<&str>, all: bool) -> Result<AgentsList, String> {
    let Discovery::Found { path, .. } = claude_cli::discover(configured) else {
        return Ok(AgentsList::CliMissing);
    };
    let mut args = vec!["agents", "--json"];
    if all {
        args.push("--all");
    }
    let out = claude_cli::run(Path::new(&path), &args).map_err(|e| e.to_string())?;
    if !out.success() {
        let line = out.stderr_line();
        return Err(if line.is_empty() {
            format!("claude agents --json exited with code {:?}", out.code)
        } else {
            format!("claude agents --json failed: {line}")
        });
    }
    Ok(AgentsList::Sessions {
        sessions: parse(&out.stdout)?,
    })
}

/// The sessions, matched to the open projects (`agents_list`). Off the async runtime. The live list (`all` false)
/// also records the session observations since its previous answer in each project's Activity (AC-M12-02).
#[tauri::command]
pub async fn agents_list(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, crate::activity::Activity>,
    all: bool,
) -> crate::error::AppResult<AgentsList> {
    let roots = registry.roots();
    let activity = activity.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let configured = claude_cli::configured_path();
        let mut list = list(configured.as_deref(), all)?;
        if let AgentsList::Sessions { sessions } = &mut list {
            match_projects(sessions, &roots);
            // Observations come from the live list only (T-M12-01, D-083).
            crate::activity::observe_answer(&activity, all, sessions, &roots);
        }
        Ok::<_, String>(list)
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))?
    .map_err(crate::error::AppError::Unavailable)
}
