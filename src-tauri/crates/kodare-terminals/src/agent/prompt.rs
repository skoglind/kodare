//! What Kodare must know of an agent's prompt to type to it.

use super::{antigravity, claude, copilot, AgentId};

#[derive(Debug, Clone, Copy)]
pub struct Prompt {
    /// Whether a question of the agent's own is on the screen: what is typed then answers it.
    pub asks: fn(&str) -> bool,
    /// Whether the prompt is seen to be empty. Anything uncertain is "not empty".
    pub is_empty: fn(&str) -> bool,
    /// It is always found when it is on the screen: a text in it is seen, also one that nobody saw typed.
    pub always_seen: bool,
    /// The key that sends the prompt.
    pub send: &'static str,
    /// What the page sends for a new line in it (`PROMPT_KEYS` in `src/terminal/keys.ts`).
    pub newline: &'static str,
    /// A line that begins with one of these is no prompt, and the hooks do not report it.
    pub commands: &'static [char],
    /// Whether Kodare may type this command.
    pub sendable: fn(&str) -> bool,
    /// Whether a line may be typed into a turn that goes on.
    pub in_a_turn: bool,
}

/// None: Kodare never types to it.
pub fn prompt(agent: AgentId) -> Option<&'static Prompt> {
    match agent {
        AgentId::Claude => Some(&claude::prompt::PROMPT),
        AgentId::Copilot => Some(&copilot::prompt::PROMPT),
        AgentId::Antigravity => Some(&antigravity::prompt::PROMPT),
        AgentId::Codex | AgentId::Opencode | AgentId::Qwen | AgentId::Unknown => None,
    }
}
