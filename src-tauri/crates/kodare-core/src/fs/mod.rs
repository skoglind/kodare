//! Confined file access (REQ-SEC-02): the guard that names a place ([`guard`]), the opens beneath a root that reach it
//! ([`beneath`]), relative paths over IPC ([`relpath`]) and the exclude patterns ([`exclude`]). The app's file
//! commands live in `kodare_lib::fs`, which re-exports these.
//!
//! [`beneath`] is the core crate's platform seam (`crate::platform::beneath`, TASK-000063), re-exported here at the
//! path every caller uses.

pub use crate::platform::beneath;
pub mod exclude;
pub mod guard;
pub mod relpath;
