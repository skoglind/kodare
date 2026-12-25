//! Claude Code's statusline hook and command hook (`kodare-statusline hook`) as a binary of its
//! own: Claude Code waits for them at every refresh, prompt, tool and turn end, and loading GTK and
//! WebKit alone takes about 40 ms. The code is the terminals' own crate, which has neither.

use kodare_terminals::{agent, statusline};

/// The app's, set by the build scripts.
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

const HELP: &str = "\
usage: kodare-statusline [hook [antigravity | codex | copilot | room | wait]]

Kodare's helper for Claude Code, Antigravity CLI, Codex and Copilot CLI; they run it, you do not.

Without arguments it is Claude Code's statusline command: it reads the status Claude Code pipes to it, keeps the
usage and limits for Kodare's statusbar, and runs the statusline command you had before with the same input (its
output is the statusline; without one it prints nothing). Kodare puts it into Claude Code's settings when you choose
Install under Claude usage in Kodare's Settings, and takes it out again with Remove.

kodare-statusline hook is the command hook Kodare registers for the Claude Code sessions it starts: it tells Kodare
what Claude Code is doing (working, waiting for you, done), and Claude Code what Kodare has to tell it. With wait it
runs in the background until there is something to tell an idle session. With room a command known to use much memory
waits, for at most five minutes, until the computer has room for it. With antigravity, codex or copilot it is the
same hook for the sessions of that agent that Kodare starts.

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
        Some(a) if a == "hook" => {
            let words: Vec<_> = args.map(|a| a.to_string_lossy().into_owned()).collect();
            let words: Vec<_> = words.iter().map(String::as_str).collect();
            agent::hook_main(&words).unwrap_or(0)
        }
        _ => statusline::main(),
    };
    std::process::exit(code);
}
