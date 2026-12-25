//! The integration tests that wait by the clock (for programs, terminals and watches), as modules of one binary, apart
//! from the computing in `tests/app/`, which would slow them past their limits on a busy machine. Which file goes
//! where: `tests/app/main.rs`. One file: `cargo test --test timed git::`.

#[path = "../support/mod.rs"]
mod support;

mod agent_cli;
mod claude;
mod claude_hooks;
mod claude_typing;
mod decisions_state;
mod decisions_watch;
mod git;
mod github;
mod handover;
mod instance;
mod login_shells;
mod pty_manager;
mod pty_session;
mod pty_session_windows;
mod real_claude;
mod session_end;
mod statusline;
mod tasks_state;
mod terminal_scope;
mod terminal_service;
mod typing_gate;
mod watch;
mod worktrees;

#[test]
fn every_file_here_is_a_module() {
    support::every_file_is_a_module("tests/timed", include_str!("main.rs"));
}
