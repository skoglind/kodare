//! File access inside a project root. Every path from the frontend is relative to a registered
//! project's root and goes through [`guard`]; nothing here takes an absolute path from it.

pub mod backup;
pub mod editorconfig;
pub mod gitignore;
pub mod list;
pub mod ops;
pub mod read;
pub mod walk;
pub mod write;

pub use kodare_core::fs::{beneath, exclude, guard, relpath};
