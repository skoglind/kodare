//! Every file-operation message names its path once (F-T-M4-07-02, TASK-000058): each builder is run with a sample
//! path and every kind of I/O error it handles, and the path's file name must occur exactly once. The style is the
//! existing majority: the path first, then "<path>: <reason>" for an I/O reason and "<path> <predicate>" for the kinds
//! that word their path ("src/a.rs does not exist") — so a notice that names the file itself can drop the leading path
//! (`reasonAbout` in `src/ipc/errors.ts`).

use std::io::{Error, ErrorKind};
use std::path::Path;

use super::guard::{beneath_error, shown};
use super::{backup, ops, read, write};
use crate::error::AppError;
use crate::platform::trash;

/// The sample file; its name occurs nowhere else in the messages.
const NAME: &str = "sample.md";

fn rel() -> &'static Path {
    Path::new("docs/sample.md")
}

/// One of each error the builders tell apart.
fn errors() -> Vec<Error> {
    let mut all: Vec<Error> = [
        ErrorKind::NotFound,
        ErrorKind::PermissionDenied,
        ErrorKind::AlreadyExists,
    ]
    .into_iter()
    .map(Error::from)
    .collect();
    for code in [
        libc::EINVAL,
        libc::ELOOP,
        libc::ENOTDIR,
        libc::EXDEV,
        libc::EIO,
        libc::ENOSPC,
        libc::EROFS,
    ] {
        all.push(Error::from_raw_os_error(code));
    }
    all
}

fn messages() -> Vec<String> {
    let rel = rel();
    let mut out: Vec<AppError> = vec![
        // The kinds that word their path (`AppError`'s own messages).
        AppError::NotFound(shown(rel)),
        AppError::NotADirectory(shown(rel)),
        AppError::OutsideRoot(shown(rel)),
        AppError::AlreadyExists(shown(rel)),
        AppError::Binary(shown(rel)),
        AppError::InvalidName(NAME.into()),
        ops::gone(rel, Path::new("dest")),
        ops::gone(rel, Path::new("")),
        ops::op_error(rel, ops::CopyError::TargetExists),
        trash::no_free_name(rel),
    ];
    for e in errors() {
        out.push(AppError::io_at(rel, clone(&e)));
        out.push(beneath_error(rel, clone(&e)));
        out.push(ops::op_error(rel, clone(&e)));
        out.push(ops::create_error(Path::new("docs"), NAME, clone(&e)));
        out.push(ops::partial_copy(
            rel,
            Path::new("docs/sample copy.md"),
            clone(&e),
        ));
        out.push(read::io(rel, clone(&e)));
        out.push(write::save_error(rel, clone(&e)));
        // The inner error is the backup's own (the source not named again, or the backup folder).
        out.push(write::backup_failed(rel, &backup::source_error(clone(&e))));
        out.push(trash::no_trash(rel, clone(&e)));
        out.push(trash::not_moved(rel, clone(&e)));
        out.push(trash::unwritable_trash(
            rel,
            Path::new("/home/u/.local/share/Trash"),
            clone(&e),
        ));
    }
    out.iter().map(ToString::to_string).collect()
}

fn clone(e: &Error) -> Error {
    match e.raw_os_error() {
        Some(code) => Error::from_raw_os_error(code),
        None => Error::from(e.kind()),
    }
}

#[test]
fn no_file_operation_message_names_its_path_twice() {
    let all = messages();
    assert!(all.len() > 100, "{}", all.len());
    for message in &all {
        // Once; or not at all where the folder is what is missing ("docs does not exist", F-T-M4-07-01).
        let named = message.matches(NAME).count();
        assert!(
            named == 1 || (named == 0 && message == "docs does not exist"),
            "{message}"
        );
    }
}

#[test]
fn a_message_names_its_path_first() {
    // What `reasonAbout` relies on: the path leads, followed by ": " or a predicate.
    let shown = shown(rel());
    for message in messages() {
        if message.starts_with(&shown) {
            let rest = &message[shown.len()..];
            assert!(rest.starts_with(": ") || rest.starts_with(' '), "{message}");
        }
    }
    // The system's own text for EXDEV: glibc "Invalid cross-device link", macOS "Cross-device link".
    let exdev = Error::from_raw_os_error(libc::EXDEV);
    assert_eq!(
        trash::not_moved(rel(), Error::from_raw_os_error(libc::EXDEV)).to_string(),
        format!("docs/sample.md: {exdev}; nothing was deleted")
    );
    #[cfg(target_os = "linux")]
    assert_eq!(exdev.to_string(), "Invalid cross-device link (os error 18)");
    // The system's own text for the code: on Windows 5 is ERROR_ACCESS_DENIED.
    let eio = Error::from_raw_os_error(libc::EIO);
    assert_eq!(
        write::backup_failed(rel(), &backup::source_error(Error::from_raw_os_error(libc::EIO)))
            .to_string(),
        format!(
            "Kodare could not make a backup of docs/sample.md before saving, so nothing was saved: the file could not \
             be read ({eio})"
        )
    );
    #[cfg(unix)]
    assert_eq!(eio.to_string(), "Input/output error (os error 5)");
}
