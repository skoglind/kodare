//! Kodare's Tauri-free core, re-exported by the app under its own module names. The CLIs link only this
//! crate, so neither Tauri nor GTK/WebKit may enter its dependencies (`tests/all/main.rs`).

pub mod activity;
pub mod agent;
pub mod aiws;
pub mod child_env;
pub mod cli;
pub mod computer;
pub mod decisions;
pub mod error;
pub mod every;
pub mod files;
pub mod fs;
pub mod git;
pub mod gitdir;
pub mod heavy;
pub mod hex;
pub mod line;
pub mod paths;
pub mod percent;
pub mod persist;
pub mod pictures;
pub mod platform;
pub mod process;
pub mod project;
pub mod project_trust;
pub mod records;
pub mod settings;
pub mod shell;
pub mod sync;
pub mod tasks;
pub mod text;
pub mod time;
pub mod usage_rules;
pub mod warn;
pub mod xdg;
