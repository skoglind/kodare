//! The other agents in a real terminal, started as Kodare starts them: programs of their names that do what the real ones
//! were recorded to do, with the real hook. What only a real one can show is in `tests/*-compat/`.
//!
//! A program of its own: it has a home folder of its own in the environment.
#![cfg(target_os = "linux")]

#[path = "../support/mod.rs"]
mod support;

mod fake;
mod opencode;
mod stories;
