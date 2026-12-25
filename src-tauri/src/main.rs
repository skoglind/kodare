use std::io::IsTerminal;

fn main() {
    // Claude Code's statusline hook (`kodare statusline`) and command hook (`kodare hook`):
    // headless, without a window or a hand-over. A folder of that name opens as `kodare
    // ./statusline`.
    let mut args = std::env::args_os().skip(1);
    // Only with piped input, as Claude Code's: typed in a terminal, it opens the folder.
    if !std::io::stdin().is_terminal() {
        let words: Vec<_> = args.by_ref().take(3).collect();
        let words: Vec<_> = words.iter().map(|w| w.to_str().unwrap_or("")).collect();
        match words[..] {
            ["statusline"] => std::process::exit(kodare_lib::statusline::main()),
            ["hook", ref rest @ ..] => {
                if let Some(code) = kodare_lib::agent::hook_main(rest) {
                    std::process::exit(code);
                }
            }
            _ => {}
        }
    }
    // Before any window: an answer goes to stdout, a refusal (exit 2) to stderr.
    let all: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    if let Some((text, code)) = kodare_lib::cli::early_answer(&all, kodare_lib::KODARE_VERSION) {
        if code == 0 {
            print!("{text}");
        } else {
            eprint!("{text}");
        }
        std::process::exit(code);
    }
    if let Some(command) = kodare_lib::cli::service_command(&all) {
        let name = kodare_lib::cli::dbus_id();
        let (text, code) = kodare_lib::pty::service::command(&name, command);
        if code == 0 {
            print!("{text}");
        } else {
            eprint!("{text}");
        }
        std::process::exit(code);
    }
    kodare_lib::run();
}
