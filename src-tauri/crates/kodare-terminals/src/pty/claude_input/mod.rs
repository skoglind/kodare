//! Every line Kodare gives the agent: when typing is safe, what is typed and whether it arrived. What its prompt looks like
//! is the agent's own (`crate::agent::prompt`). A window only asks (`src/terminal/claudeInput.ts`).

pub mod follow;
pub mod rules;
pub mod saving;
pub mod state;
pub mod typing;

#[cfg(test)]
mod table {
    use serde_json::Value;

    use crate::agent::AgentId;
    use crate::pty::hooks::ClaudeStatus;
    use crate::pty::manager::Foreground;

    pub use crate::pty::cases::status;

    /// Claude Code where a case names none.
    pub fn agent(of: &Value) -> AgentId {
        serde_json::from_value(of.clone()).unwrap_or_default()
    }

    /// What the terminal is seen to run from this step on, and what the hooks say of it.
    pub fn seen(step: &Value) -> Option<(Foreground, Option<ClaudeStatus>)> {
        let foreground = match step["foreground"].as_str() {
            None => step.get("claude").map(|_| Foreground::Claude)?,
            Some("shell") => Foreground::Shell,
            Some(_) => Foreground::Other,
        };
        Some((foreground, status(&step["claude"])))
    }
}
