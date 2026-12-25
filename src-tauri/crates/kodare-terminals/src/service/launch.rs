//! Finds the terminals' service, or starts it: as a unit of its own of the user's systemd, so that it is not ended with the
//! window's, and it ends with the graphical login. Without a user manager it is a process with a session of its own.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kodare_core::process::{self, Spec};

use super::client::{Client, News};
use super::copies::Copies;
use super::door::Place;
use super::known::Programs;
use super::messages::TURNED_AWAY;

pub const PROGRAM: &str = "kodare-service";

/// From its start until it answers.
const UP_WITHIN: Duration = Duration::from_secs(8);
/// For a service that hangs up as it ends.
const ENDS_WITHIN: Duration = Duration::from_secs(1);
const SYSTEMD_WITHIN: Duration = Duration::from_secs(5);

/// What the service itself needs. The terminals get the window's whole environment, over the socket: here every program of
/// the user could read it from the unit.
const NEEDED: &[&str] = &[
    "HOME",
    "PATH",
    "SHELL",
    "LANG",
    "TMPDIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
];

/// Which holds the `copies`.
pub fn data_dir() -> Option<PathBuf> {
    kodare_core::xdg::base_dir("XDG_DATA_HOME", &[".local", "share"])
}

#[derive(Debug, Clone)]
pub struct Launch {
    pub place: Place,
    /// The build's name, as in `place`.
    pub name: String,
    pub programs: Programs,
    /// This window's version.
    pub build: String,
}

impl Launch {
    /// Of the running Kodare. Err: it cannot have a service.
    pub fn of_this(name: &str, build: &str) -> io::Result<Self> {
        let program = std::env::current_exe()?.with_file_name(PROGRAM);
        if !program.is_file() {
            return Err(io::Error::other(format!("{PROGRAM} is not installed")));
        }
        Self::with(name, build, Programs::Beside(program))
    }

    /// As [`Self::of_this`], when it runs from an AppImage.
    pub fn of_appimage(name: &str, build: &str) -> io::Result<Self> {
        let data = data_dir().ok_or_else(|| io::Error::other("there is no data folder"))?;
        let program = std::env::current_exe()?;
        let from = program.parent().unwrap_or(Path::new("/"));
        let copies = Copies::new(&data, from, build)?;
        Self::with(name, build, Programs::Copied(copies))
    }

    fn with(name: &str, build: &str, programs: Programs) -> io::Result<Self> {
        let runtime = crate::platform::runtime_dir()
            .ok_or_else(|| io::Error::other("there is no runtime folder"))?;
        Ok(Launch {
            place: Place::new(&runtime, name)?,
            name: name.to_owned(),
            programs,
            build: build.to_owned(),
        })
    }

    /// The service that runs already. Ok(None): there is none.
    pub fn find(&self, news: impl Fn(News) + Send + Clone + 'static) -> io::Result<Option<Client>> {
        use io::ErrorKind::{BrokenPipe, ConnectionRefused, ConnectionReset, NotFound};
        let end = Instant::now() + ENDS_WITHIN;
        loop {
            match Client::connect(&self.place, &self.programs, &self.build, news.clone()) {
                Ok(client) => return Ok(Some(client)),
                Err(e) if matches!(e.kind(), NotFound | ConnectionRefused) => return Ok(None),
                // One that is about to end hangs up; so does an older one that turns this window away, each time.
                Err(e)
                    if matches!(e.kind(), ConnectionReset | BrokenPipe) && Instant::now() < end =>
                {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(e) if e.kind() == ConnectionReset => return Err(io::Error::other(TURNED_AWAY)),
                Err(e) => return Err(e),
            }
        }
    }

    /// Starts one, and waits until it answers.
    pub fn start(&self, news: impl Fn(News) + Send + Clone + 'static) -> io::Result<Client> {
        let (program, _turn) = self.programs.ready()?;
        if let Err(why) = self.as_unit(&program) {
            crate::diag_warn!(
                "service",
                "kodare: the terminals' service runs without a unit of its own: {why}"
            );
            process::start_apart(&program, &[OsStr::new(&self.name)], &[])?;
        }
        let end = Instant::now() + UP_WITHIN;
        loop {
            match self.find(news.clone()) {
                Ok(Some(client)) => return Ok(client),
                Err(e) if Instant::now() >= end => return Err(e),
                Ok(None) if Instant::now() >= end => {
                    return Err(io::Error::other("it does not answer"))
                }
                _ => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }

    fn as_unit(&self, program: &Path) -> Result<(), String> {
        run_unit(SYSTEMD_WITHIN, |unique| {
            unit_args(&self.name, unique, program, crate::child_env::var_os)
        })
    }
}

/// `args`: of `systemd-run`, given a word that no other unit's name has.
pub(super) fn run_unit(
    within: Duration,
    args: impl FnOnce(&str) -> Vec<OsString>,
) -> Result<(), String> {
    let run = process::find_on_path("systemd-run").ok_or("there is no systemd-run")?;
    let args = args(&uuid::Uuid::new_v4().simple().to_string());
    let args = args.iter().map(OsString::as_os_str).collect();
    let spec = Spec::new(&run, args, Path::new("/"), within, 4096);
    match process::run(&spec) {
        Ok(done) if done.success() => Ok(()),
        Ok(done) => Err(done.stderr_line()),
        Err(e) => Err(e.to_string()),
    }
}

/// For `systemd-run`: what [`NEEDED`] names.
pub(super) fn own_variables(var: impl Fn(&str) -> Option<OsString>) -> Vec<OsString> {
    let one = |name: &&str| {
        let mut arg = OsString::from(format!("--setenv={name}="));
        arg.push(var(name)?);
        Some(arg)
    };
    NEEDED.iter().filter_map(one).collect()
}

/// `unique`: a unit that failed keeps its name for a while.
fn unit_args(
    name: &str,
    unique: &str,
    program: &Path,
    var: impl Fn(&str) -> Option<OsString>,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "--user",
        "--quiet",
        "--collect",
        "--description=Kodare's terminals",
        // To the service alone at first: it ends the terminals as Kodare does.
        "--property=KillMode=mixed",
        "--property=TimeoutStopSec=10",
        "--property=PartOf=graphical-session.target",
    ]
    .map(OsString::from)
    .into();
    args.push(format!("--unit={name}.terminals-{unique}.service").into());
    args.extend(own_variables(var));
    args.extend(["--".into(), program.into(), name.into()]);
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_unit_gets_what_it_needs_and_none_of_the_users_secrets() {
        let args = unit_args(
            "app.kodare.Kodare",
            "1",
            Path::new("/o/kodare-service"),
            |n| match n {
                "HOME" => Some("/home/a b".into()),
                "PATH" => Some("/usr/bin".into()),
                "XDG_STATE_HOME" => None,
                n if NEEDED.contains(&n) => Some("x".into()),
                n => panic!("{n} is asked for"),
            },
        );
        let args: Vec<&str> = args.iter().map(|a| a.to_str().unwrap()).collect();
        assert!(args.contains(&"--setenv=HOME=/home/a b"));
        assert!(args.contains(&"--unit=app.kodare.Kodare.terminals-1.service"));
        assert!(!args.iter().any(|a| a.contains("STATE_HOME")));
        assert_eq!(
            args[args.len() - 3..],
            ["--", "/o/kodare-service", "app.kodare.Kodare"]
        );
    }
}
