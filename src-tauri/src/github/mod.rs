//! GitHub through the user's own `gh`, which keeps the login: Kodare holds no token.
//! - `gh` is found in absolute `PATH` entries only and runs in the home folder, from an argument
//!   vector.
//! - Every value from GitHub is data. Names, numbers and ids are checked before they reach `gh`;
//!   user text goes with `-f`, never `-F`, which would read `@file`.
//! - A write is one `gh` run, never repeated: after an unclear end the thread is read again to see
//!   whether it was done, else the outcome is "unknown".
//! - Nothing merges, approves or checks out.

mod commands;
mod inbox;
mod mark_read;
mod pull_request;
mod remotes;
mod run;
mod write;

pub use commands::*;
pub use inbox::*;
pub use mark_read::*;
pub use pull_request::*;
pub use remotes::*;
pub use run::*;
pub use write::*;
