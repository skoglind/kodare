//! Kodare's own text in the user's files: templates created only where nothing is, marked blocks in
//! KODARE.md and the agents' own files, and the instructions for the agent where a file may hold the
//! user's text.

pub mod block;
pub mod init_prompt;
pub mod sections;
pub mod setup_decision;
pub mod templates;
pub mod update;
