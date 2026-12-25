//! The calls into the system that only the terminals need, beside the ones they share (`kodare_core::platform`).

pub use kodare_core::platform::{pipe, process, process_tree, runtime_dir};

#[cfg(target_os = "linux")]
pub mod notify;
#[cfg(target_os = "linux")]
pub mod session_bus;
#[cfg_attr(not(target_os = "linux"), path = "terminal_scope_none.rs")]
pub mod terminal_scope;
