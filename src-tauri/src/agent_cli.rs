//! The agents' own programs (`kodare_terminals::agent::cli`), for the page.

use kodare_core::platform::os::Canonical;
use tauri::State;

use crate::agent::AgentId;
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;
use crate::pty::manager::Role;
use crate::terminals::Terminals;

pub use kodare_terminals::agent::cli::*;

#[tauri::command]
pub async fn claude_version() -> AppResult<Option<String>> {
    crate::proc::blocking(|| version(AgentId::Claude)).await
}

/// Of those that can be chosen, the ones on this computer.
#[tauri::command]
pub async fn agents_installed() -> AppResult<Vec<AgentId>> {
    crate::proc::blocking(installed).await
}

/// Looks where the launcher looks, for the agent that the project's upper terminal starts next. One that runs there
/// already needs no program to be found, whatever is chosen now.
#[tauri::command(async)]
pub fn ai_tool_status(
    registry: State<'_, Registry>,
    terminals: State<'_, Terminals>,
    id: String,
) -> AppResult<AiToolStatus> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    if terminals.runs(&id, Role::Claude) {
        return Ok(AiToolStatus {
            state: AiToolState::Ready,
            tools: Vec::new(),
        });
    }
    let config = crate::paths::config_dir();
    let settings = crate::settings::load(config.as_deref(), Some(&root)).settings;
    let (agent, install) = (settings.terminal.agent, settings.claude.auto_install);
    let shell = crate::pty::session::passwd_shell();
    Ok(ai_tool_status_with(agent, install, &shell, || {
        discover(agent)
    }))
}
