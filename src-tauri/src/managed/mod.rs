//! IDE-provided content in the user's files (ADR-0008): create-only, versioned templates ([`templates`], T-M5-05),
//! the workspace-initialization prompt ([`init_prompt`], TASK-000072) and managed blocks in Markdown files
//! ([`block`], TASK-000068): KODARE.md and the CLAUDE.md block (M8); the setup decision ([`setup_decision`],
//! TASK-000081).

pub mod block;
pub mod init_prompt;
pub mod setup_decision;
pub mod templates;
