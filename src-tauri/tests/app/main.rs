//! The integration tests that can share one process, as modules of one binary: each binary links the whole app (about
//! 330 MB). One former file: `cargo test --test app settings::`.
//!
//! A new file belongs here, with its `mod` line below, except:
//! - in `tests/timed/` (`cargo test --test timed git::`) when it waits by the clock (a program, a terminal, a watch):
//!   the computing done here would slow it past its limits on a busy machine;
//! - in `tests/agents/` for another agent in a real terminal, whose home folder is the whole process's;
//! - otherwise what needs a process of its own (environment, umask, working folder) runs itself again: `kodare_testkit::part`.

#[path = "../support/mod.rs"]
mod support;

mod activity;
mod adf;
mod aiws;
#[cfg(unix)] // a read-only folder by its mode
mod app_state;
mod app_state_stores;
mod child_env;
mod claude_settings;
mod claude_theme;
mod cli;
mod decision_notify;
mod decisions_answer;
mod diagnostics;
mod documents_window;
mod drop;
mod fs;
mod fs_beneath;
mod fs_ops;
mod fs_protect;
mod heavy_hook;
mod hook_event;
mod inbox;
mod init_prompt;
mod ipc_contract;
mod jira;
mod jira_site;
mod managed_updates;
#[cfg(not(windows))]
mod nav_guard;
mod news;
mod open_url;
mod persist;
mod pictures;
mod project;
mod reveal;
mod search;
mod secrets;
mod service_links;
mod session_keep;
mod session_tell;
mod settings;
mod shared_config;
mod side_window;
mod state_fixtures;
mod tasks_window;
mod usage_computer;
mod usage_control;
mod usage_model;
mod usage_rules_hook;
mod window;
mod window_forms;

#[test]
fn every_file_here_is_a_module() {
    support::every_file_is_a_module("tests/app", include_str!("main.rs"));
}
