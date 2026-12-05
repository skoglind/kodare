//! Terminals: PTY sessions (`session`) owned per project (`manager`). The only module that starts processes for the
//! user.

pub mod cd;
pub mod claude;
pub mod commands;
pub mod documents;
pub mod hooks;
#[cfg(target_os = "linux")]
pub mod host_pty;
pub mod manager;
pub mod session;
