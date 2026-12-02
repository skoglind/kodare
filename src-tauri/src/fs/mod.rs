//! File access inside a project root (M3). Every path from the frontend is relative to a registered project's root
//! and goes through [`guard`] (REQ-SEC-01..03); nothing here takes an absolute path from the frontend.

pub mod backup;
pub mod commands;
pub mod drop;
pub mod editorconfig;
pub mod gitignore;
pub mod list;
#[cfg(test)]
mod message_tests;
pub mod ops;
pub mod read;
pub mod reveal;
pub mod walk;
pub mod watch;
pub mod write;

// Moved into the Tauri-free core (T-DEC-01); re-exported so `crate::fs::guard`, … keep working.
pub use kodare_core::fs::{beneath, exclude, guard, relpath};
