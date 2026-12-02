//! The platform seam (T-INV-84, PLAT-01, D-297): the calls into Linux, its desktop (D-Bus services, GTK, GIO, the XDG
//! portal, the Secret Service, logind) and WebKitGTK sit here, behind functions that say what Kodare needs, not how
//! Linux does it. The rest of the backend calls `crate::platform::*` and holds no such call of its own.
//!
//! - [`process`]: a process's session, terminal, group, cwd, command line and executable; this process's age;
//!   resident memory; the parent-death signal (`/proc`, `prctl`).
//! - [`pipe`]: a close-on-exec pipe (`pipe2`).
//! - [`shutdown`]: the session-end inhibitor (logind on the system bus).
//! - [`instance`]: hand a second start over to the running Kodare, or end it (the single-instance plugin's D-Bus
//!   name).
//! - [`activation`]: the desktop's activation token (`XDG_ACTIVATION_TOKEN`, `DESKTOP_STARTUP_ID`), handed to GDK
//!   when a window is raised.
//! - [`dialog`]: a native message dialog before Tauri runs (GTK through `rfd`).
//! - [`desktop`]: open a URI with the default handler (GIO); reveal an entry in the file manager
//!   (`org.freedesktop.FileManager1`).
//! - [`clipboard`]: the clipboard and the primary selection (GTK).
//! - [`keyring`]: the credential store (the Secret Service through the `keyring` crate).
//! - [`trash`]: the desktop trash (freedesktop.org Trash 1.0).
//! - [`filesystem`]: whether a folder is on a network file system (`statfs` type numbers).
//! - [`portal`]: the desktop's light/dark preference (the XDG desktop portal).
//! - [`web_sandbox`], [`rendering`]: WebKit's web-process sandbox and the rendering workaround (WebKitGTK's
//!   environment variables).
//! - [`webview`]: drags in the page; the web process's crash and hang (GTK signals on the WebKitWebView).
//! - [`system`]: the system's description in the diagnostics report (`/etc/os-release`, `/proc`, `XDG_*`).
//! - [`notify`]: desktop notifications and their clicks (`org.freedesktop.Notifications`).
//! - [`runtime_dir`]: the user's runtime folder (`$XDG_RUNTIME_DIR` when absolute; no common fallback, each caller
//!   keeps its own — `runtime.rs` says why).
//!
//! Left where they are, on purpose (TASK-000063):
//! - The single-instance identity (`cli::dbus_id`): not a call into Linux but the build's identity (release, debug,
//!   an E2E run's `KODARE_DBUS_ID`), which also names the instance lock file (`handover`) and the crash marker
//!   (`crash`) on any target. Only its use as a D-Bus name is Linux's, and that is here already ([`instance`]).
//! - The `flock` in the Claude launcher (`pty/claude.rs`): a line of the POSIX script run in the user's terminal, not a
//!   call Kodare makes; the script already checks for `flock` (util-linux) and says what to do without it. A target
//!   without `flock(1)` changes that line of the script where it is.
//! - The confined file access of the core crate: the core crate's own seam, `kodare_core::platform::beneath`
//!   (`openat2`, `O_PATH`, `renameat2`; still reached as `kodare_core::fs::beneath`).
//!
//! `kodare-statusline` links neither GTK nor WebKit: it includes `process.rs`, `runtime.rs` and `webkit_vars.rs` (std
//! and libc only) by path and stubs `web_sandbox` and `rendering` for `child_env` with the same variable names.
//!
//! Planned users of the seam: Flatpak (T-PUB-07a/b) runs programs on the host and inspects host processes — spawning
//! on the host belongs next to [`process`] as a new module, and [`process`] then asks the host. A macOS port
//! (DEC-000016 `macos`: later) adds an implementation of each module for its target.
//!
//! Other targets: Kodare builds for Linux only. Any other target stops at this module with a `compile_error!` (D-298)
//! rather than building a Kodare whose credential store, notifications or trash silently do nothing.

#[cfg(not(target_os = "linux"))]
compile_error!(
    "Kodare builds for Linux only: the platform layer (src-tauri/src/platform/) has no implementation for this \
     target yet (T-INV-84, D-298)"
);

pub mod activation;
pub mod clipboard;
pub mod desktop;
pub mod dialog;
pub mod filesystem;
pub mod instance;
pub mod keyring;
pub mod notify;
pub mod pipe;
pub mod portal;
pub mod process;
pub mod rendering;
mod runtime;
pub mod shutdown;
pub mod system;
pub mod trash;
pub mod web_sandbox;
mod webkit_vars;
pub mod webview;

pub use runtime::runtime_dir;
