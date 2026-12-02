//! Tasks (T-TASK-00, D-200, DEC-000018): a project's own task list as plain files in its AI workspace — a
//! visualisation of Claude Code's work. Claude creates tasks and moves them through the statuses with `kodare-task`;
//! the user orders the backlog and can change any task in Kodare. Shared by the app (`kodare_lib::tasks`) and the
//! `kodare-task` binary.
//!
//! - `<aiws>/tasks/TASK-NNNNNN.md`: one task, YAML front matter and a Markdown body ([`model`], [`file`]).
//! - `<aiws>/tasks/backlog.yaml`: the order only ([`backlog`]).
//! - `<aiws>/tasks/README.md`: the protocol for agents, written by Kodare.
//!
//! - `<aiws>/tasks/archive/<year>/TASK-NNNNNN.md`: archived done tasks, read-only ([`archive`]).
//! - `<aiws>/tasks/deleted.yaml`: the IDs of deleted tasks, never used again ([`archive`]).
//!
//! [`board`] derives a folder's state; [`folder`] holds the write gates and the atomic writes; [`ops`] the changes.

pub mod archive;
pub mod backlog;
pub mod board;
pub mod file;
pub mod folder;
pub mod model;
pub mod ops;
