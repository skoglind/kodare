//! `kodare-repack <package.rpm|package.deb> <from> <to>`: renames the file `from` to `to` (absolute paths) inside a
//! package the Tauri bundler wrote, in place (TASK-000125; see the library's documentation).

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [package, from, to] = args.as_slice() else {
        eprintln!("usage: kodare-repack <package.rpm|package.deb> <from> <to>");
        return ExitCode::from(2);
    };
    match kodare_repack::rename_in_file(std::path::Path::new(package), from, to) {
        Ok(()) => {
            println!("{package}: {from} -> {to}");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("kodare-repack: {e}");
            ExitCode::FAILURE
        }
    }
}
