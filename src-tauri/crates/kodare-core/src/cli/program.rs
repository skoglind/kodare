//! How a command starts and what it says: the same for both programs.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use super::locate::{self, Inputs, Location};
use super::report::{printable, problem_line, PROBLEMS, USAGE};
use crate::records::check::Problem;

pub struct Program {
    pub name: &'static str,
    /// The text of `--help`.
    pub usage: &'static str,
    /// The folder of the AI workspace that it works on.
    pub folder: &'static str,
}

impl Program {
    /// On stderr.
    pub fn say(&self, why: &str) {
        eprintln!("{}: {}", self.name, printable(why));
    }

    /// Says why; answers [`PROBLEMS`].
    pub fn refuse(&self, why: &str) -> u8 {
        self.say(why);
        PROBLEMS
    }

    /// Each problem on its line, `shown` as the file's name, then `why`.
    pub fn refuse_file(&self, shown: &str, problems: &[Problem], why: &str) -> u8 {
        for p in problems {
            eprintln!("{}", problem_line(shown, p));
        }
        self.refuse(why)
    }

    pub fn usage_error(&self, why: &str) -> ExitCode {
        self.say(&format!("{why}\n"));
        eprintln!("{}", self.usage);
        ExitCode::from(USAGE)
    }

    /// `Err`: said.
    pub fn cwd(&self) -> Result<PathBuf, ExitCode> {
        std::env::current_dir().map_err(|e| {
            self.say(&format!("the current folder cannot be read: {e}"));
            ExitCode::from(USAGE)
        })
    }

    /// The program's folder, by `--dir` and the environment. `Err`: said.
    pub fn find(&self, cwd: PathBuf, dir: Option<PathBuf>) -> Result<Found, ExitCode> {
        let place = Surroundings {
            dir,
            env_aiws: std::env::var_os(locate::ENV_AIWS),
            env_project: std::env::var_os(locate::ENV_PROJECT),
            cwd,
            config_dir: crate::paths::config_dir(),
            home: crate::xdg::home(),
        };
        match locate::locate(&place.inputs(), self.folder) {
            Ok(location) => Ok(Found { place, location }),
            Err(why) => {
                self.say(&why);
                Err(ExitCode::from(USAGE))
            }
        }
    }

    /// Before a change. `Err`: said that the folder is a worktree's copy.
    pub fn not_a_copy(&self, place: &Surroundings, location: &Location) -> Result<(), ExitCode> {
        let Some(original) = locate::copied_from(&place.inputs(), location) else {
            return Ok(());
        };
        let why = format!(
            "nothing was changed: {} is this Git worktree's own copy, which the user does not see. Say --dir {}",
            location.folder.display(),
            original.display()
        );
        Err(ExitCode::from(self.refuse(&why)))
    }

    /// The root of the project that the folder belongs to; see [`locate::owner`].
    pub fn owner(&self, found: &Found) -> Option<PathBuf> {
        locate::owner(&found.place.inputs(), &found.location, self.folder)
    }
}

pub struct Found {
    pub place: Surroundings,
    pub location: Location,
}

/// What a folder is looked for by.
pub struct Surroundings {
    dir: Option<PathBuf>,
    env_aiws: Option<OsString>,
    env_project: Option<OsString>,
    /// Absolute.
    cwd: PathBuf,
    config_dir: Option<PathBuf>,
    home: Option<PathBuf>,
}

impl Surroundings {
    fn inputs(&self) -> Inputs<'_> {
        Inputs {
            dir: self.dir.as_deref(),
            env_aiws: self.env_aiws.as_deref(),
            env_project: self.env_project.as_deref(),
            cwd: &self.cwd,
            config_dir: self.config_dir.as_deref(),
            home: self.home.as_deref(),
        }
    }

    /// Of the project above the current folder, whatever `--dir` and the environment say.
    pub fn above_cwd(&self, folder: &str) -> Result<Location, String> {
        locate::project_above_cwd(&self.inputs(), folder)
    }

    pub fn config_dir(&self) -> Option<&Path> {
        self.config_dir.as_deref()
    }
}
