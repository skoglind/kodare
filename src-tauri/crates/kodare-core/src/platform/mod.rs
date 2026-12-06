//! The core crate's platform seam (TASK-000063, T-INV-84b, PLAT-01; the app's is `src-tauri/src/platform/`, D-297):
//! the calls into the system that the core crate makes.
//!
//! - [`beneath`]: confined file access, every open, create, rename and removal beneath a root directory descriptor
//!   (`openat2` with `RESOLVE_BENEATH`, else the component walk over `O_PATH | O_NOFOLLOW`; `renameat2` with
//!   `RENAME_NOREPLACE`; `O_TMPFILE`). Callers reach it as `crate::fs::beneath`, its path before the move.
//!
//! Moved, not redesigned: the module's interface still speaks `libc` (open flags, `mode_t`, `libc::stat`), and some
//! thirty callers in this crate and the app pass those — the same on macOS, a Unix too, except `O_PATH`.
//!
//! macOS (TASK-000023, PLAT-13): the component walk is its only resolver (no `openat2`); `beneath_macos` emulates
//! `O_PATH` (a flag of Kodare's own, opened by the entry's type after an `fstatat`, never a device's or FIFO's real
//! open), `renameat2(RENAME_NOREPLACE)` (`renameatx_np(RENAME_EXCL)`) and reading a link from its own descriptor
//! (`O_SYMLINK`, `freadlink`). Callers pass `beneath::O_PATH` (Linux's own there). Both test suites must run on a Mac
//! (the macOS workflow): the walk's guarantees are this module's tests, unchanged.
//!
//! Windows (TASK-000132): `beneath_windows` gives the walk its primitives over NT handles — each name opened with
//! `NtCreateFile` relative to the directory handle before it, reparse points opened themselves (never followed by the
//! system), renames and links relative to the target directory's handle, removal by handle. [`sys`] is the shared
//! vocabulary (descriptor types, flags, file types, error numbers) so callers read the same on every platform.
//!
//! Other targets stop here with a `compile_error!`, as the app's seam does (D-298): this code does not build elsewhere.

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
compile_error!(
    "kodare-core builds for Linux, macOS and Windows only: its confined file access \
     (crates/kodare-core/src/platform/beneath.rs) has no implementation for this target yet (TASK-000063, D-298)"
);

pub mod beneath;
#[cfg(target_os = "macos")]
mod beneath_macos;
#[cfg(unix)]
mod beneath_unix;
#[cfg(windows)]
mod beneath_windows;
pub mod os;
pub mod sys;
