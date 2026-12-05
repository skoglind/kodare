//! The platform seam (T-INV-84, PLAT-01, D-297): the calls into Linux, its desktop (D-Bus services, GTK, GIO, the XDG
//! portal, the Secret Service, logind) and WebKitGTK sit here, behind functions that say what Kodare needs, not how
//! Linux does it. The rest of the backend calls `crate::platform::*` and holds no such call of its own.
//!
//! - [`process`]: a process's session, terminal, group, cwd, command line and executable; this process's age;
//!   resident memory; the parent-death signal (`/proc`, `prctl`). The user's processes are read on the host when
//!   Kodare runs in a Flatpak sandbox ([`host::query`], T-PUB-07b).
//! - [`host`]: where the programs Kodare runs for the user run, and how they are started there — here natively, on
//!   the host through `flatpak-spawn --host` in a Flatpak sandbox (T-PUB-07a); the host's environment, login shell
//!   and files.
//! - [`pipe`]: a close-on-exec pipe (`pipe2`).
//! - [`snap_scope`]: a terminal's own systemd scope (`systemd-run --user --scope`) when Kodare runs in a snap's, so
//!   snapd does not count the terminal's programs as the snap running (TASK-000128; nothing on macOS: no cgroups).
//! - [`shutdown`]: the session-end inhibitor (logind on the system bus; the Inhibit portal in a Flatpak).
//! - [`instance`]: hand a second start over to the running Kodare, or end it (the single-instance plugin's D-Bus
//!   name).
//! - [`app_id`]: the application id the desktop knows the windows by (GLib's program name; TASK-000043).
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
//!   call Kodare makes; without `flock(1)` (util-linux; macOS has none) the script locks with a `mkdir` lock folder.
//! - The confined file access of the core crate: the core crate's own seam, `kodare_core::platform::beneath`
//!   (`openat2`, `O_PATH`, `renameat2`; still reached as `kodare_core::fs::beneath`; its macOS half is
//!   `beneath_macos`).
//!
//! `kodare-statusline` links neither GTK nor WebKit: it includes `process.rs`, `host.rs`, `runtime.rs` and
//! `webkit_vars.rs` (std and libc only) by path and stubs `web_sandbox` and `rendering` for `child_env` with the same
//! variable names.
//!
//! Flatpak (T-PUB-07a/b) runs the user's programs on the host and inspects the host's processes through [`host`]. The
//! macOS port (DEC-000016 `macos`) and the Windows port (TASK-000132) add an implementation of each module for their
//! target.
//!
//! macOS (TASK-000023, PLAT-13): each module that calls into Linux has a macOS file of the same name in `macos/`,
//! chosen by a `cfg_attr(path)` on its declaration below, with the same functions and meaning — libproc and `sysctl`
//! for [`process`], the Keychain, `NSPasteboard`, `NSFileManager`'s trash, `/usr/bin/open`, the user notification centre,
//! `NSUserDefaults` for the light/dark preference, a Unix socket of Kodare's own for the hand-over; and two of macOS's
//! own, `login_env` (the login shell's `PATH` and a UTF-8 `LANG` for an app started from the Finder) and
//! `application` (the menu bar, and the quit through the close handshake; TASK-000122). Where macOS has
//! no equivalent the module says so with an error ("not on macOS: …") or documents why nothing is needed, never a
//! silent no-op. Shared as they are: [`dialog`] (`rfd` has a macOS backend), [`rendering`] and `webkit_vars`
//! (WebKitGTK's environment switches, inert under WKWebView; [`web_sandbox`] says the system sandboxes the web content
//! there). The statusline binary includes the macOS `process.rs` and `runtime.rs` on macOS.
//!
//! Windows (TASK-000132): likewise a file of the same name in `windows/` for each module that calls into Linux, chosen
//! by a `cfg_attr(windows, path)`, with the same functions and meaning — the Toolhelp snapshot and process handles for
//! [`process`], the Credential Manager, the Win32 clipboard, the shell's open, reveal (`SHOpenFolderAndSelectItems`)
//! and Recycle Bin, the registry's `AppsUseLightTheme` for the light/dark preference, toast notifications under the
//! AppUserModelID ([`app_id`]), a named pipe of Kodare's own for the hand-over, a hidden window answering
//! `WM_QUERYENDSESSION` / `WM_ENDSESSION` for the session end, WebView2's `ProcessFailed` for the web process,
//! `%LOCALAPPDATA%\Kodare\runtime` as the runtime folder; [`host`] is always "here" and [`snap_scope`] changes nothing.
//! `windows/win.rs` holds the helpers they share. What Windows lacks is said where it is asked, never a silent no-op:
//! another process's working directory, POSIX sessions and process groups, the primary selection, and telling a drag
//! from the page apart from one from outside (file drops are then off). Shared as they are: [`dialog`] (`rfd`'s Win32
//! backend), [`rendering`] and `webkit_vars` (inert without WebKitGTK). The statusline binary includes the Windows
//! `host.rs`, `process.rs` and `runtime.rs` on Windows.
//!
//! Other targets stop at this module with a `compile_error!` (D-298) rather than building a Kodare whose credential
//! store, notifications or trash silently do nothing.

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
compile_error!(
    "Kodare builds for Linux, macOS and Windows only: the platform layer (src-tauri/src/platform/) has no \
     implementation for this target yet (T-INV-84, D-298)"
);

#[cfg_attr(target_os = "macos", path = "macos/activation.rs")]
#[cfg_attr(windows, path = "windows/activation.rs")]
pub mod activation;
#[cfg_attr(target_os = "macos", path = "macos/app_id.rs")]
#[cfg_attr(windows, path = "windows/app_id.rs")]
pub mod app_id;
#[cfg(target_os = "macos")]
#[path = "macos/application.rs"]
pub mod application;
#[cfg_attr(target_os = "macos", path = "macos/clipboard.rs")]
#[cfg_attr(windows, path = "windows/clipboard.rs")]
pub mod clipboard;
#[cfg_attr(target_os = "macos", path = "macos/desktop.rs")]
#[cfg_attr(windows, path = "windows/desktop.rs")]
pub mod desktop;
pub mod dialog;
#[cfg_attr(target_os = "macos", path = "macos/filesystem.rs")]
#[cfg_attr(windows, path = "windows/filesystem.rs")]
pub mod filesystem;
#[cfg_attr(windows, path = "windows/host.rs")]
pub mod host;
#[cfg_attr(target_os = "macos", path = "macos/instance.rs")]
#[cfg_attr(windows, path = "windows/instance.rs")]
pub mod instance;
#[cfg_attr(target_os = "macos", path = "macos/keyring.rs")]
#[cfg_attr(windows, path = "windows/keyring.rs")]
pub mod keyring;
#[cfg(target_os = "macos")]
#[path = "macos/login_env.rs"]
pub mod login_env;
#[cfg_attr(target_os = "macos", path = "macos/notify.rs")]
#[cfg_attr(windows, path = "windows/notify.rs")]
pub mod notify;
#[cfg_attr(target_os = "macos", path = "macos/pipe.rs")]
#[cfg_attr(windows, path = "windows/pipe.rs")]
pub mod pipe;
#[cfg_attr(target_os = "macos", path = "macos/portal.rs")]
#[cfg_attr(windows, path = "windows/portal.rs")]
pub mod portal;
#[cfg_attr(target_os = "macos", path = "macos/process.rs")]
#[cfg_attr(windows, path = "windows/process.rs")]
pub mod process;
pub mod rendering;
#[cfg_attr(target_os = "macos", path = "macos/runtime.rs")]
#[cfg_attr(windows, path = "windows/runtime.rs")]
mod runtime;
#[cfg_attr(target_os = "macos", path = "macos/shutdown.rs")]
#[cfg_attr(windows, path = "windows/shutdown.rs")]
pub mod shutdown;
#[cfg_attr(windows, path = "windows/snap_scope.rs")]
pub mod snap_scope;
#[cfg_attr(target_os = "macos", path = "macos/system.rs")]
#[cfg_attr(windows, path = "windows/system.rs")]
pub mod system;
#[cfg_attr(target_os = "macos", path = "macos/trash.rs")]
#[cfg_attr(windows, path = "windows/trash.rs")]
pub mod trash;
#[cfg_attr(target_os = "macos", path = "macos/web_sandbox.rs")]
#[cfg_attr(windows, path = "windows/web_sandbox.rs")]
pub mod web_sandbox;
mod webkit_vars;
#[cfg_attr(target_os = "macos", path = "macos/webview.rs")]
#[cfg_attr(windows, path = "windows/webview.rs")]
pub mod webview;
#[cfg(windows)]
#[path = "windows/win.rs"]
mod win;

pub use runtime::runtime_dir;
