//! Projects: one open project root per bottom tab.

pub mod commands;
pub mod gitignore;
pub mod registry;

// Moved into the Tauri-free core (T-DEC-01); re-exported so `crate::project::state`, … keep working.
pub use kodare_core::project::{layout, lookup, state, ProjectId};
