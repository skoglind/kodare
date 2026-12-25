//! The terminals' service (`kodare_terminals::service`): Kodare starts it when the user has chosen that, and it outlives
//! the window. A binary of its own, as it needs neither GTK nor WebKit. On Linux only so far.

/// The app's, set by the build scripts.
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

const HELP: &str = "\
usage: kodare-service NAME

Runs Kodare's terminals in a process of their own, so that they go on when Kodare's window does not. Kodare starts it
when Settings says so, you do not. It ends when no terminal and no window is left. NAME is the Kodare it belongs to.

options:
  -h, --help     this text
  -V, --version  the version
";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["-h" | "--help"] => {
            print!("{HELP}");
            0
        }
        ["-V" | "--version"] => {
            println!("kodare-service {VERSION}");
            0
        }
        [name] if !name.starts_with('-') => serve(name),
        _ => {
            eprint!("{HELP}");
            2
        }
    };
    std::process::exit(code);
}

#[cfg(target_os = "linux")]
fn serve(name: &str) -> i32 {
    kodare_terminals::service::program::main(name, VERSION)
}

#[cfg(not(target_os = "linux"))]
fn serve(_: &str) -> i32 {
    eprintln!("kodare-service: not on this system yet");
    1
}
