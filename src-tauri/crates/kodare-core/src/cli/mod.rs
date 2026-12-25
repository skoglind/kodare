//! What `kodare-decision` and `kodare-task` share.

pub mod args;
pub mod locate;
pub mod program;
pub mod report;

/// Whether `switch` is among the program's arguments, before a `--`.
pub fn has_switch<S: AsRef<std::ffi::OsStr>>(args: &[S], switch: &str) -> bool {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .take_while(|a| *a != "--")
        .any(|a| a == switch)
}
