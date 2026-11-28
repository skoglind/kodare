//! Confined file access (REQ-SEC-02): the guard that names a place ([`guard`]), the opens beneath a root that reach it
//! ([`beneath`]), relative paths over IPC ([`relpath`]) and the exclude patterns ([`exclude`]). The app's file
//! commands live in `kodare_lib::fs`, which re-exports these.

pub mod beneath;
pub mod exclude;
pub mod guard;
pub mod relpath;
