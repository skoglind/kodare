//! Kodare's Tauri-free core (T-DEC-01, J7, C6): confined file access, the AI workspace (where it is, whose it is, its
//! write gate and lock), atomic persistence, the settings readers and a read-only project lookup. The app
//! (`kodare_lib`) re-exports these modules at their old paths; the `kodare-decision` binary links only this crate, so
//! neither Tauri nor GTK/WebKit may enter its dependencies (`tests/no_gui_deps.rs`).

pub mod activity;
pub mod aiws;
pub mod decisions;
pub mod error;
pub mod fs;
pub mod paths;
pub mod persist;
pub mod platform;
pub mod project;
pub mod project_trust;
pub mod settings;
pub mod tasks;
pub mod xdg;
