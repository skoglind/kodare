//! Jira Cloud.
//! - Requests go only to the configured `https://` host, with the token kept for that host;
//!   redirects are followed only on the same scheme, host and port.
//! - Errors are built from status codes and Jira's messages, never from request headers, so the
//!   token cannot leak into one.
//! - A write is sent exactly once. When its answer did not come back the issue is read again to
//!   tell whether it happened.

mod answer;
mod client;
mod commands;
mod model;
mod parse;

pub use answer::*;
pub use client::*;
pub use commands::*;
pub use model::*;
pub use parse::*;
