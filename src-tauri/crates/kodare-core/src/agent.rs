//! The command-line agents Kodare can start in a project's upper terminal.

use serde::{Deserialize, Serialize};

/// Its name in settings, kept files and messages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentId {
    /// Also where none is named: before there were several.
    #[default]
    Claude,
    Codex,
    Copilot,
    Opencode,
    Qwen,
    Antigravity,
    /// A later version's word. It is never started, and never taken for another.
    #[serde(other)]
    Unknown,
}

impl AgentId {
    /// As it is written.
    pub fn word(self) -> &'static str {
        match self {
            AgentId::Claude => "claude",
            AgentId::Codex => "codex",
            AgentId::Copilot => "copilot",
            AgentId::Opencode => "opencode",
            AgentId::Qwen => "qwen",
            AgentId::Antigravity => "antigravity",
            AgentId::Unknown => "unknown",
        }
    }

    /// For the user.
    pub fn name(self) -> &'static str {
        match self {
            AgentId::Claude => "Claude Code",
            AgentId::Codex => "Codex",
            AgentId::Copilot => "Copilot CLI",
            AgentId::Opencode => "opencode",
            AgentId::Qwen => "Qwen Code",
            AgentId::Antigravity => "Antigravity CLI",
            AgentId::Unknown => "an agent this version of Kodare does not know",
        }
    }
}

/// What Kodare can do with an agent. What is missing is neither tried nor shown; an agent gets an ability when it is built and
/// tried for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Abilities {
    /// Kodare knows whether it runs, needs the user or is idle: marks, notices, the pause, "keep going", the save at a close.
    pub state: bool,
    /// It is told what happened and what the user wants, by its hooks or by typing.
    pub told: bool,
    /// Its prompt can be read: Kodare types to it, and knows whether it holds a text that is not sent.
    pub sees_prompt: bool,
    /// It tells how much of the quotas is used, so the usage rules hold.
    pub usage: bool,
    /// Its model and effort can be read and chosen.
    pub model: bool,
    /// It can be asked to compact its context.
    pub compacts: bool,
    /// The number of its own agents can be limited.
    pub limits_agents: bool,
    /// Kodare may run its official installer on the user's click.
    pub installs: bool,
}

impl AgentId {
    /// Those that can be chosen.
    pub const ALL: &[AgentId] = &[
        AgentId::Claude,
        AgentId::Codex,
        AgentId::Copilot,
        AgentId::Opencode,
        AgentId::Qwen,
        AgentId::Antigravity,
    ];

    pub fn abilities(self) -> Abilities {
        match self {
            AgentId::Claude => Abilities {
                state: true,
                told: true,
                sees_prompt: true,
                usage: true,
                model: true,
                compacts: true,
                limits_agents: true,
                installs: true,
            },
            AgentId::Codex => Abilities {
                state: true,
                told: true,
                usage: true,
                limits_agents: true,
                ..Abilities::default()
            },
            AgentId::Copilot | AgentId::Antigravity => Abilities {
                state: true,
                told: true,
                sees_prompt: true,
                ..Abilities::default()
            },
            AgentId::Opencode => Abilities {
                state: true,
                told: true,
                ..Abilities::default()
            },
            // What holds for 0.x and for 1.0.
            AgentId::Qwen => Abilities {
                state: true,
                ..Abilities::default()
            },
            AgentId::Unknown => Abilities::default(),
        }
    }
}

/// What an agent reads by itself when it starts, where a section of Kodare's points it to KODARE.md. Several agents may read the
/// same one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstructionFile {
    /// Also its path from the project's root, but for `in_layout`.
    pub name: &'static str,
    /// Its path in the Kodare layout.
    pub in_layout: &'static str,
}

/// In the Kodare layout not the project's own, but the one beside it: `.claude/`'s is read too.
pub const CLAUDE_MD: InstructionFile = InstructionFile {
    name: "CLAUDE.md",
    in_layout: ".claude/CLAUDE.md",
};

/// Read only from the project's root: there it may be the user's own.
pub const AGENTS_MD: InstructionFile = InstructionFile {
    name: "AGENTS.md",
    in_layout: "AGENTS.md",
};

impl AgentId {
    pub fn instructions(self) -> Option<InstructionFile> {
        match self {
            // Copilot CLI reads both, and follows the import.
            AgentId::Claude | AgentId::Copilot => Some(CLAUDE_MD),
            AgentId::Codex | AgentId::Opencode | AgentId::Qwen | AgentId::Antigravity => {
                Some(AGENTS_MD)
            }
            AgentId::Unknown => None,
        }
    }
}

/// An agent as the page knows it (`src/state/agents.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: AgentId,
    pub name: &'static str,
    pub abilities: Abilities,
    pub instructions: Option<InstructionFile>,
}

impl AgentInfo {
    pub fn all() -> Vec<AgentInfo> {
        AgentId::ALL
            .iter()
            .map(|id| AgentInfo {
                id: *id,
                name: id.name(),
                abilities: id.abilities(),
                instructions: id.instructions(),
            })
            .collect()
    }
}
