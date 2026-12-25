//! The read-only Git source. A repository's configuration is untrusted, and many of its keys run
//! programs: every call has the safe flags of `run.rs`, and only commands that write nothing are
//! used. "Not a repository" and "git not found" are states, not errors.

mod blame;
mod commands;
mod commit;
mod config;
mod diff;
mod log;
mod paths;
mod remote;
mod run;
mod status;

pub use blame::*;
pub use commands::*;
pub use commit::*;
pub use config::*;
pub use diff::*;
pub use log::*;
use paths::*;
pub use remote::*;
pub use run::*;
pub use status::*;
