fn main() {
    // `kodare statusline` (T-M13-01): Claude Code's statusline hook, and `kodare hook` (T-HOOK-02): the command hook
    // Kodare registers for the Claude Code sessions it starts — both headless: no window, no single-instance
    // hand-over. A folder named `statusline` or `hook` opens as `kodare ./statusline`.
    let mut args = std::env::args_os().skip(1);
    // Only with piped input (Claude Code's): typed in a terminal, it opens the folder as before (F-M12-S-07).
    // SAFETY: isatty has no preconditions.
    let piped = unsafe { libc::isatty(0) } == 0;
    if piped {
        let first = args.next();
        if args.next().is_none() {
            match first.as_deref().and_then(std::ffi::OsStr::to_str) {
                Some("statusline") => std::process::exit(kodare_lib::statusline::main()),
                Some("hook") => std::process::exit(kodare_lib::claude_hooks::hook_main()),
                _ => {}
            }
        }
    }
    // `--version`, `--help` and unknown options are answered before any window (STAB-09); the answer goes to stdout,
    // a refusal (exit 2) to stderr.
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
    kodare_lib::run();
}
