//! Where the programs Kodare runs for the user run, on Windows (TASK-000132; the Linux module is `platform/host.rs`).
//! There is no Flatpak and no other sandbox between Kodare and the user's programs on Windows: every program runs
//! here, as a child of Kodare ([`Place::Here`]), with Kodare's own environment and the caller's changes on top. The
//! functions keep the Linux module's shape so the callers do not change; what only a Flatpak needs (the host's
//! environment, its passwd database, the pid file of a terminal on the host, `flatpak-spawn`'s errors) has nothing to
//! answer here and says so.
//!
//! Executables: a file is one when its extension is in `PATHEXT` (`.COM;.EXE;.BAT;.CMD` by default) — Windows has no
//! execute bit. A name without an extension (`git`) is not; the caller looks up `git.exe` (see [`is_executable`]).
//!
//! Only std: the `kodare-statusline` binary includes this file on Windows.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The application id (the Linux module's Flatpak id; on Windows the AppUserModelID, `platform::app_id`).
pub const APP_ID: &str = "app.kodare.Kodare";

/// The extensions `PATHEXT` has when it is unset or empty.
const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";

/// Where the user's programs run: always here on Windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// Here, as a child of Kodare.
    Here,
}

/// Where the user's programs run for this process: here.
pub fn place() -> Place {
    Place::Here
}

/// Never sandboxed on Windows (no Flatpak).
pub fn sandboxed() -> bool {
    false
}

/// The application id ([`APP_ID`]; no `FLATPAK_ID` on Windows).
pub fn app_id() -> String {
    APP_ID.to_owned()
}

/// How to start a program: what is executed here, with which arguments, environment changes and folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: OsString,
    pub args: Vec<OsString>,
    /// Changes to the environment of the process started here (Some: set, None: remove), in order.
    pub env: Vec<(OsString, Option<OsString>)>,
    /// The folder the process starts in; None: Kodare's own.
    pub cwd: Option<PathBuf>,
}

/// [`launch_at`] for this process's [`place`].
pub fn launch(
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
) -> Launch {
    launch_at(place(), program, args, cwd, env)
}

/// `env` without the removals of names neither `inherited` has nor an earlier change of `env` sets (the Linux
/// module's filter for the host's environment; pure, kept for its callers and tests).
pub fn without_absent_removals(
    env: Vec<(OsString, Option<OsString>)>,
    inherited: &[(OsString, OsString)],
) -> Vec<(OsString, Option<OsString>)> {
    let mut out: Vec<(OsString, Option<OsString>)> = Vec::with_capacity(env.len());
    for (key, value) in env {
        let known = inherited.iter().any(|(k, _)| *k == key) || out.iter().any(|(k, _)| *k == key);
        if value.is_some() || known {
            out.push((key, value));
        }
    }
    out
}

/// [`terminal_launch_at`] for this process's [`place`].
pub fn terminal_launch(
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
    pid_file: Option<&Path>,
) -> Launch {
    terminal_launch_at(place(), program, args, cwd, env, pid_file)
}

/// How to start `program` with `args` in `cwd` (None: Kodare's own folder) with the environment changes `env`: here,
/// as it is.
pub fn launch_at(
    place: Place,
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
) -> Launch {
    match place {
        Place::Here => Launch {
            program: program.to_owned(),
            args: args.to_vec(),
            env,
            cwd: cwd.map(Path::to_path_buf),
        },
    }
}

/// [`launch_at`] for a terminal's program: the same here (no pid file is written: there is no host whose process ids
/// differ from Kodare's).
pub fn terminal_launch_at(
    place: Place,
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
    _pid_file: Option<&Path>,
) -> Launch {
    launch_at(place, program, args, cwd, env)
}

/// Never on Windows: a pid file is only for a terminal on a Flatpak's host. Always None.
pub fn pid_file(_runtime_dir: Option<&Path>) -> Option<PathBuf> {
    None
}

/// The process id written to `file`, waiting at most `wait` for it; the file is removed once read. Never called on
/// Windows ([`pid_file`] gives no file); kept for the callers.
pub fn read_pid_file(file: &Path, wait: Duration) -> Option<i32> {
    let deadline = std::time::Instant::now() + wait;
    loop {
        if let Some(pid) = std::fs::read_to_string(file)
            .ok()
            .filter(|t| t.ends_with('\n'))
            .and_then(|t| t.trim().parse::<i32>().ok())
            .filter(|p| *p > 0)
        {
            let _ = std::fs::remove_file(file);
            return Some(pid);
        }
        if std::time::Instant::now() >= deadline {
            let _ = std::fs::remove_file(file);
            return None;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Never on Windows: no `flatpak-spawn`, whose start failure this reads. Always None.
pub fn host_start_failure(_stderr: &[u8]) -> Option<String> {
    None
}

/// `env -0` output → (name, value) pairs; entries without '=' are skipped (UTF-8; pure, kept for the callers).
pub fn parse_env0(bytes: &[u8]) -> Vec<(OsString, OsString)> {
    bytes
        .split(|b| *b == 0)
        .filter_map(|entry| {
            let eq = entry.iter().position(|b| *b == b'=').filter(|i| *i > 0)?;
            Some((
                OsString::from(String::from_utf8_lossy(&entry[..eq]).into_owned()),
                OsString::from(String::from_utf8_lossy(&entry[eq + 1..]).into_owned()),
            ))
        })
        .collect()
}

/// The environment a child inherits before the caller's changes: this process's own.
pub fn env_vars() -> Vec<(OsString, OsString)> {
    std::env::vars_os().collect()
}

/// [`env_vars`]'s value of `name` (Windows compares names without case).
pub fn env_var(name: &str) -> Option<OsString> {
    std::env::var_os(name)
}

/// The login shell field of a passwd line (`name:x:uid:gid:gecos:home:shell`; pure, kept for the callers).
pub fn passwd_line_shell(line: &str) -> Option<PathBuf> {
    let shell = line.trim_end_matches('\n').split(':').nth(6)?;
    Some(PathBuf::from(shell)).filter(|p| p.is_absolute())
}

/// Never on Windows: no host and no passwd database. Always None.
pub fn host_passwd_shell() -> Option<PathBuf> {
    None
}

/// Whether `path` is a regular file whose extension is one of `PATHEXT`'s (see the module).
pub fn is_executable(path: &Path) -> bool {
    let pathext = std::env::var("PATHEXT")
        .ok()
        .filter(|v| !v.trim().is_empty());
    has_executable_extension(path, pathext.as_deref().unwrap_or(DEFAULT_PATHEXT))
        && std::fs::metadata(path).is_ok_and(|m| m.is_file())
}

/// Whether `path`'s extension is one of the `;`-separated `pathext` (`.EXE;.CMD`), compared without case.
pub fn has_executable_extension(path: &Path, pathext: &str) -> bool {
    let Some(ext) = path.extension().and_then(OsStr::to_str) else {
        return false;
    };
    pathext
        .split(';')
        .filter_map(|e| e.trim().strip_prefix('.'))
        .any(|e| e.eq_ignore_ascii_case(ext))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_run_here_as_they_are() {
        let launch = launch_at(
            Place::Here,
            OsStr::new(r"C:\Program Files\Git\cmd\git.exe"),
            &["status".into()],
            Some(Path::new(r"C:\p")),
            vec![("A".into(), Some("1".into())), ("B".into(), None)],
        );
        assert_eq!(
            launch.program,
            OsString::from(r"C:\Program Files\Git\cmd\git.exe")
        );
        assert_eq!(launch.args, [OsString::from("status")]);
        assert_eq!(launch.cwd.as_deref(), Some(Path::new(r"C:\p")));
        assert_eq!(launch.env.len(), 2);
        assert!(!sandboxed());
        assert_eq!(pid_file(Some(Path::new(r"C:\x"))), None);
    }

    #[test]
    fn an_executable_is_named_by_its_extension() {
        let ext = ".COM;.EXE;.BAT;.CMD";
        assert!(has_executable_extension(Path::new(r"C:\a\git.exe"), ext));
        assert!(has_executable_extension(Path::new(r"C:\a\claude.CMD"), ext));
        assert!(!has_executable_extension(Path::new(r"C:\a\git"), ext));
        assert!(!has_executable_extension(Path::new(r"C:\a\notes.txt"), ext));
        assert!(is_executable(&std::env::current_exe().unwrap()));
        assert!(!is_executable(Path::new(r"C:\no\such\program.exe")));
    }
}
