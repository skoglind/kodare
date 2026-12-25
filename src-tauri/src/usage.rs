//! `usage_read`: the usage an agent has told of its account, for the statusbar.

use crate::agent::{self, AgentId};
use crate::statusline::UsageSnapshot;

/// The agent's latest usage snapshot (`usage_read`); null without one.
#[tauri::command(async)]
pub fn usage_read(agent: AgentId) -> Option<UsageSnapshot> {
    agent::usage(agent, crate::platform::runtime_dir().as_deref())
}
