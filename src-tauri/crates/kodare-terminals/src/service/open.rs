//! Kodare's window, opened by the service: outside the service's own unit, or its end would take the window along.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kodare_core::process;

use super::launch::{own_variables, run_unit};

const WITHIN: Duration = Duration::from_secs(5);
/// Lets the new window come to the front; Kodare reads it at its start.
const TOKEN: &str = "XDG_ACTIVATION_TOKEN";

/// A Kodare that runs takes it over. `name`: the build's; `option`: of `kodare`.
pub fn open(
    program: &Path,
    name: &str,
    option: Option<&str>,
    project: Option<PathBuf>,
    token: Option<String>,
) -> io::Result<()> {
    let mut args: Vec<OsString> = option.map(OsString::from).into_iter().collect();
    args.extend(project.map(PathBuf::into_os_string));
    let token = token.map(OsString::from);
    let token = token.as_deref();
    let started = run_unit(WITHIN, |unique| {
        unit_args(program, name, unique, &args, token)
    });
    let Err(why) = started else {
        return Ok(());
    };
    crate::diag_warn!(
        "service",
        "kodare: Kodare opens without a unit of its own: {why}"
    );
    let args: Vec<&OsStr> = args.iter().map(OsString::as_os_str).collect();
    let token = token.map(|t| (OsStr::new(TOKEN), t));
    process::start_apart(program, &args, token.as_slice())
}

/// As the desktop starts it: the display is in the user manager's own environment.
fn unit_args(
    program: &Path,
    name: &str,
    unique: &str,
    args: &[OsString],
    token: Option<&OsStr>,
) -> Vec<OsString> {
    let mut all: Vec<OsString> = [
        "--user",
        "--quiet",
        "--collect",
        "--slice=app.slice",
        "--description=Kodare",
        "--property=ExitType=cgroup",
    ]
    .map(OsString::from)
    .into();
    all.push(format!("--unit=app-{name}@{unique}.service").into());
    all.extend(own_variables(crate::child_env::var_os));
    if let Some(token) = token {
        let mut arg = OsString::from(format!("--setenv={TOKEN}="));
        arg.push(token);
        all.push(arg);
    }
    // A debug build has a name of its own only by this.
    if cfg!(debug_assertions) {
        all.push(format!("--setenv=KODARE_DBUS_ID={name}").into());
    }
    all.extend(["--".into(), program.into()]);
    all.extend(args.iter().cloned());
    all
}
