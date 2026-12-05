//! `kodare-statusline` (F-M13-R-05, D-090): Claude Code's statusline hook as a small binary of its own. It runs the
//! same code as `kodare statusline` (`statusline.rs`, included here directly), but links neither the app nor GTK /
//! WebKit, whose loading alone takes about 40 ms per run — and Claude Code waits for the hook on every statusline
//! refresh (AC-M13-02: < 50 ms added).
//!
//! `kodare-statusline hook` is the command hook Kodare registers for the Claude Code sessions it starts (T-HOOK-02,
//! `claude_hooks.rs`); Claude Code waits for it at every prompt, tool and turn end, so it is here for the same reason.

#[allow(dead_code)] // only `current` is used here (T-INV-12)
#[path = "../child_env.rs"]
mod child_env;
#[allow(dead_code)] // the app's reading side is not used here
#[path = "../claude_hooks.rs"]
mod claude_hooks;
#[allow(dead_code)] // the statusbar's reading side is not used here
#[path = "../statusline.rs"]
mod statusline;
/// The app's platform layer (T-INV-84), as far as the included files need it: the real files where they need std and
/// libc only, stubs where the real module needs GTK / WebKit (TASK-000063).
mod platform {
    /// `child_env` asks whether Kodare set WebKit's sandbox variable for its own web processes (T-INV-29); this
    /// helper has no web view and never does.
    pub mod web_sandbox {
        pub use crate::platform_webkit_vars::FORCE_SANDBOX as FORCE;
        pub fn set_by_kodare() -> bool {
            false
        }
    }
    /// Likewise for the rendering workaround's variable (T-INV-72).
    pub mod rendering {
        pub use crate::platform_webkit_vars::DISABLE_DMABUF as DMABUF;
        pub fn set_by_kodare() -> bool {
            false
        }
    }
    /// Where the chained statusline command runs: here, or on the host from the Flatpak (T-PUB-07a).
    pub(crate) use super::platform_host as host;
    /// Starting the hook's command (`statusline.rs`): Linux's parent-death signal (nothing on macOS and Windows).
    #[cfg(unix)] // Windows: a Job Object in `statusline.rs` instead
    pub(crate) use super::platform_process as process;
    /// Where the snapshot and the hook files go (`statusline.rs`, `claude_hooks.rs`).
    pub(crate) use super::platform_runtime::runtime_dir;
}
#[allow(dead_code)] // only `launch` is used here
#[cfg_attr(not(windows), path = "../platform/host.rs")]
#[cfg_attr(windows, path = "../platform/windows/host.rs")]
mod platform_host;
#[allow(dead_code)] // only `die_with_parent` is used here
#[cfg_attr(
    not(any(target_os = "macos", windows)),
    path = "../platform/process.rs"
)]
#[cfg_attr(target_os = "macos", path = "../platform/macos/process.rs")]
#[cfg_attr(windows, path = "../platform/windows/process.rs")]
mod platform_process;
#[cfg_attr(
    not(any(target_os = "macos", windows)),
    path = "../platform/runtime.rs"
)]
#[cfg_attr(target_os = "macos", path = "../platform/macos/runtime.rs")]
#[cfg_attr(windows, path = "../platform/windows/runtime.rs")]
mod platform_runtime;
#[path = "../platform/webkit_vars.rs"]
mod platform_webkit_vars;
// The Tauri-free core (T-DEC-01): `crate::xdg` in the included files.
use kodare_core::xdg;

/// The version, as the app's (`KODARE_VERSION` from build/install-local.sh and build/release.sh).
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

/// `kodare-statusline --help` (TASK-000095).
const HELP: &str = "\
usage: kodare-statusline [hook]

Kodare's helper for Claude Code; Claude Code runs it, you do not.

Without arguments it is Claude Code's statusline command: it reads the status Claude Code pipes to it, keeps the
usage and limits for Kodare's statusbar, and runs the statusline command you had before with the same input (its
output is the statusline; without one it prints nothing). Kodare puts it into Claude Code's settings when you choose
Install under Claude usage in Kodare's Settings, and takes it out again with Remove.

kodare-statusline hook is the command hook Kodare registers for the Claude Code sessions it starts: it tells Kodare
what Claude Code is doing (working, waiting for you, done).

options:
  -h, --help     this text
  -V, --version  the version
";

fn main() {
    let mut args = std::env::args_os().skip(1);
    let code = match args.next() {
        Some(a) if a == "--help" || a == "-h" => {
            print!("{HELP}");
            0
        }
        Some(a) if a == "--version" || a == "-V" => {
            println!("kodare-statusline {VERSION}");
            0
        }
        Some(a) if a == "hook" && args.next().is_none() => claude_hooks::hook_main(),
        _ => statusline::main(),
    };
    std::process::exit(code);
}
