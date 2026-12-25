//! The configuration a read must know first: the caches a status may use, and the filter drivers
//! every read of the work tree turns off. Reading it runs nothing.

use std::ffi::OsStr;
use std::path::Path;

use super::GitError;
use crate::proc::{self, ProcError};

/// Keys that match `pattern`, in order, as Git prints them (section and name in lower case); None
/// for a key written without `=`.
pub(super) fn config_entries(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
    pattern: &str,
) -> Result<Vec<(String, Option<String>)>, GitError> {
    let out = git(
        root,
        &[
            "config".as_ref(),
            "--null".as_ref(),
            "--get-regexp".as_ref(),
            pattern.as_ref(),
        ],
    )?;
    // Exit 1: no such keys. Any other failure is not "no filters".
    if !matches!(out.code, Some(0 | 1)) {
        return Err(GitError(format!(
            "the repository's configuration could not be read, so Kodare reads nothing else from it ({})",
            out.stderr_line()
        )));
    }
    parse_config_entries(&out.stdout)
}

/// `key\nvalue\0` per entry, `key\0` without a value. A key that is not UTF-8 cannot be named in a
/// `-c` override, so it is refused.
pub fn parse_config_entries(out: &[u8]) -> Result<Vec<(String, Option<String>)>, GitError> {
    out.split(|b| *b == 0)
        .filter(|e| !e.is_empty())
        .map(|e| {
            let (key, value) = match e.iter().position(|b| *b == b'\n') {
                Some(i) => (&e[..i], Some(&e[i + 1..])),
                None => (e, None),
            };
            let key = std::str::from_utf8(key).map_err(|_| {
                GitError(
                    "the repository configures a filter Kodare cannot turn off (its name is not UTF-8); Kodare reads nothing from it"
                        .to_owned(),
                )
            })?;
            Ok((
                key.to_owned(),
                value.map(|v| String::from_utf8_lossy(v).into_owned()),
            ))
        })
        .collect()
}

/// A key without a value is true, an empty value false. None for anything else, such as a hook
/// program's path in `core.fsmonitor`.
pub fn git_bool(value: Option<&str>) -> Option<bool> {
    let Some(v) = value else { return Some(true) };
    match v.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" | "" => Some(false),
        _ => None,
    }
}

/// The repository's own caches for a status, after `SAFE` turned both off:
/// - `core.untrackedCache` true or `keep`: it runs nothing, and Kodare never writes it.
/// - `core.fsmonitor` true, only while Git's built-in daemon already runs (`listening`): a hook
///   path stays off, and no daemon is started.
///
/// The last value of a key wins, as in Git.
pub fn cache_overrides(
    entries: &[(String, Option<String>)],
    listening: impl FnOnce() -> bool,
) -> Vec<String> {
    let last = |key: &str| {
        entries
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_deref())
    };
    let mut out = Vec::new();
    match last("core.untrackedcache") {
        Some(Some(v)) if v.trim().eq_ignore_ascii_case("keep") => {
            out.extend(["-c".to_owned(), "core.untrackedCache=keep".to_owned()]);
        }
        Some(v) if git_bool(v) == Some(true) => {
            out.extend(["-c".to_owned(), "core.untrackedCache=true".to_owned()]);
        }
        _ => {}
    }
    if last("core.fsmonitor").is_some_and(|v| git_bool(v) == Some(true)) && listening() {
        out.extend(["-c".to_owned(), "core.fsmonitor=true".to_owned()]);
    }
    out
}

/// The daemon's socket accepts a connection. It is closed at once, which the daemon takes as a
/// client that left.
#[cfg(unix)]
pub(super) fn fsmonitor_listening(git_dir: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(git_dir.join("fsmonitor--daemon.ipc")).is_ok()
}

/// On Windows the daemon listens on a named pipe; one whose instances are all busy listens too.
#[cfg(windows)]
pub(super) fn fsmonitor_listening(git_dir: &Path) -> bool {
    /// ERROR_PIPE_BUSY.
    const PIPE_BUSY: i32 = 231;
    let Ok(dir) = kodare_core::platform::os::canonicalize(git_dir) else {
        return false;
    };
    let pipe = fsmonitor_pipe(&dir.join("fsmonitor--daemon.ipc").to_string_lossy());
    match std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(pipe)
    {
        Ok(_) => true,
        Err(e) => e.raw_os_error() == Some(PIPE_BUSY),
    }
}

/// As Git for Windows names it (`compat/simple-ipc/ipc-win32.c`, `initialize_pipe_name`):
/// `\\.\pipe\`, then the path with its drive `C:` as `/C` and every `/` as `\`.
#[cfg_attr(not(windows), allow(dead_code))]
fn fsmonitor_pipe(path: &str) -> String {
    let mut name: Vec<char> = path.chars().collect();
    if name.len() >= 2 && name[1] == ':' {
        name[1] = name[0];
        name[0] = '/';
    }
    let tail: String = name
        .into_iter()
        .map(|c| if c == '/' { '\\' } else { c })
        .collect();
    format!(r"\\.\pipe\{tail}")
}

/// `-c filter.<name>.<key>=` for every filter driver, so no clean or process filter runs (an empty
/// command is no filter). A name `-c` cannot carry (with `=`) refuses the read.
pub(super) fn filter_overrides(
    git: &impl Fn(&Path, &[&OsStr]) -> Result<proc::Output, ProcError>,
    root: &Path,
) -> Result<Vec<String>, GitError> {
    filter_overrides_of(&config_entries(git, root, r"^filter\.")?)
}

/// Of entries already read; other keys are skipped.
pub(super) fn filter_overrides_of(
    entries: &[(String, Option<String>)],
) -> Result<Vec<String>, GitError> {
    let mut names: Vec<String> = Vec::new();
    for (key, _) in entries {
        let Some(rest) = key.strip_prefix("filter.") else {
            continue;
        };
        let Some((name, _)) = rest.rsplit_once('.') else {
            continue;
        };
        if name.contains('=') || name.contains('\0') {
            return Err(GitError(format!(
                "the repository configures a filter Kodare cannot turn off (\"{name}\"); Kodare reads nothing from it"
            )));
        }
        if !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
    }
    Ok(names
        .iter()
        .flat_map(|n| {
            ["clean", "smudge", "process"]
                .into_iter()
                .flat_map(move |k| ["-c".to_owned(), format!("filter.{n}.{k}=")])
                .chain(["-c".to_owned(), format!("filter.{n}.required=false")])
        })
        .collect())
}
