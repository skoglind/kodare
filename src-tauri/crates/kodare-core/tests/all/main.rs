//! One program: each links the whole crate. One file's tests: `cargo test --workspace --test all lock::`.

mod archive;
mod common;
mod create;
#[cfg(unix)]
mod files;
mod lock;
mod persist;
#[cfg(unix)]
mod process;
mod status;
mod tasks;
mod usage_rules;
mod validate;
mod yaml;

/// The command line tools link this crate, and must neither start nor reach Kodare's window.
#[test]
fn the_core_has_no_gui_dependency() {
    kodare_testkit::assert_no_gui_in_tree_but(env!("CARGO_MANIFEST_DIR"), "kodare-core", &[]);
}
