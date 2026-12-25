//! The terminals and their rules without Tauri: the sessions and their screens (`pty`), Claude Code's hooks and what they
//! are told, the usage rules in force, and what Kodare does by itself for Claude Code. The app re-exports it all under its
//! own module names and adds the commands. No window, and nothing of Tauri or GTK (`tests/service/main.rs`).

pub mod agent;
pub mod claude_hooks;
pub mod claude_settings;
pub mod computer;
pub mod heavy_hook;
pub mod keep_going;
pub mod platform;
pub mod private_file;
pub mod pty;
pub mod service;
pub mod session_keep;
pub mod session_tell;
pub mod statusline;
pub mod terminal_gate;
pub mod terminals;
pub mod typing_gate;
pub mod untold;
pub mod usage_computer;
pub mod usage_control;
pub mod usage_model;
pub mod usage_rules_hook;
pub mod usage_tick;
pub mod workspace_size;

use kodare_core::{child_env, diag_warn, error, percent, persist, xdg};
