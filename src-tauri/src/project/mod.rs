//! Projects: one open project root per bottom tab.

pub mod commands;
pub mod gitignore;
pub mod registry;

pub use kodare_core::project::{layout, lookup, state, ProjectId};
