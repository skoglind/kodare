//! The core crate's platform seam (TASK-000063, T-INV-84b, PLAT-01; the app's is `src-tauri/src/platform/`, D-297):
//! the calls into Linux that the core crate makes.
//!
//! - [`beneath`]: confined file access, every open, create, rename and removal beneath a root directory descriptor
//!   (`openat2` with `RESOLVE_BENEATH`, else the component walk over `O_PATH | O_NOFOLLOW`; `renameat2` with
//!   `RENAME_NOREPLACE`; `O_TMPFILE`). Callers reach it as `crate::fs::beneath`, its path before the move.
//!
//! Moved, not redesigned: the module's interface still speaks Linux (`libc` open flags such as `O_PATH`, `mode_t`,
//! `libc::stat`), and some thirty callers in this crate and the app pass those. A port-neutral interface means
//! changing every one of them in the code that guards every file access, and its shape depends on the other target's
//! means (macOS has neither `openat2` nor `O_PATH`: a third resolver that `fstatat`s before it opens, `renameatx_np`;
//! `workspace/quality/inventory-2026-11-28/platforms.md`). So it waits for that port and is designed against it, with
//! both test suites running there.
//!
//! Other targets stop here with a `compile_error!`, as the app's seam does (D-298): this code does not build elsewhere.

#[cfg(not(target_os = "linux"))]
compile_error!(
    "kodare-core builds for Linux only: its confined file access (crates/kodare-core/src/platform/beneath.rs) has \
     no implementation for this target yet (TASK-000063, D-298)"
);

pub mod beneath;
