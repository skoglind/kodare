//! `kodare-statusline` (F-M13-R-05, D-090): Claude Code's statusline hook as a small binary of its own. It runs the
//! same code as `kodare statusline` (`statusline.rs`, included here directly), but links neither the app nor GTK /
//! WebKit, whose loading alone takes about 40 ms per run — and Claude Code waits for the hook on every statusline
//! refresh (AC-M13-02: < 50 ms added).
//!
//! `kodare-statusline hook` is the command hook Kodare registers for the Claude Code sessions it starts (T-HOOK-02,
//! `claude_hooks.rs`); Claude Code waits for it at every prompt, tool and turn end, so it is here for the same reason.

#[allow(dead_code)] // the app's reading side is not used here
#[path = "../claude_hooks.rs"]
mod claude_hooks;
#[allow(dead_code)] // the statusbar's reading side is not used here
#[path = "../statusline.rs"]
mod statusline;
// The Tauri-free core (T-DEC-01): `crate::xdg` in the included files.
use kodare_core::xdg;

fn main() {
    let mut args = std::env::args_os().skip(1);
    let code = match args.next() {
        Some(a) if a == "hook" && args.next().is_none() => claude_hooks::hook_main(),
        _ => statusline::main(),
    };
    std::process::exit(code);
}
