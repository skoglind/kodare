//! The man page of kodare and kodare-statusline is its --help (TASK-000095): build/man.sh writes src-tauri/man/<command>.1 from it. Fails when
//! a --help changed and build/man.sh was not run again.

use std::path::Path;
use std::process::Command;

/// The --help text the page holds: its no-fill block after "The text of …", roff escapes undone.
fn page_help(page: &str) -> String {
    let from = page.find("\n.PP\n.nf\n").expect("the page's help block") + "\n.PP\n.nf\n".len();
    let to = page[from..]
        .find("\n.fi\n")
        .expect("the end of the help block")
        + from;
    page[from..to]
        .lines()
        .map(|l| {
            l.strip_prefix("\\&")
                .unwrap_or(l)
                .replace("\\-", "-")
                .replace("\\e", "\\")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn check(name: &str, exe: &str) {
    let page = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("man")
            .join(format!("{name}.1")),
    )
    .unwrap_or_else(|e| panic!("{name}.1: {e} (run build/man.sh)"));
    let out = Command::new(exe).arg("--help").output().unwrap();
    assert!(out.status.success(), "{name} --help failed");
    let help = String::from_utf8(out.stdout).unwrap();
    assert_eq!(
        page_help(&page),
        help.trim_end_matches('\n'),
        "{name}.1 is not {name} --help: run build/man.sh"
    );
}

#[test]
fn kodare_and_kodare_statusline_pages_are_their_help() {
    check("kodare", env!("CARGO_BIN_EXE_kodare"));
    check("kodare-statusline", env!("CARGO_BIN_EXE_kodare-statusline"));
}
