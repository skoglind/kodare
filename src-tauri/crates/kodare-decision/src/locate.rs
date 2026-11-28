//! Which `decisions/` folder the CLI works on (T-DEC-02, D-169), read-only: `--dir` → `$KODARE_AIWS/decisions`
//! (Kodare sets it in the terminals it starts, for an AI workspace in state `ok`) → the decisions folder of the AI
//! workspace of the nearest Kodare project above the current folder, through the core resolver (the project's
//! settings, the confirmations and the project trust from Kodare's config directory). Nothing is created: not
//! `.kodare/`, not the AI workspace, not `decisions/` (AC-M6-09).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use kodare_core::aiws::resolve::{AiwsStatus, State};
use kodare_core::project::registry::{KODARE_DIR, PROJECT_FILE};

/// The environment variable Kodare sets in its terminals: the absolute path of the project's AI workspace.
pub const ENV_AIWS: &str = "KODARE_AIWS";
/// The decisions folder in an AI workspace.
pub const DECISIONS_DIR: &str = "decisions";

/// Where the decisions folder came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// `--dir`.
    Dir,
    /// `$KODARE_AIWS`.
    Env,
    /// The project above the current folder.
    Project,
}

impl Source {
    pub fn describe(self) -> &'static str {
        match self {
            Source::Dir => "from --dir",
            Source::Env => "from $KODARE_AIWS",
            Source::Project => "from the project above the current folder",
        }
    }
}

/// The project the folder was found through (only for [`Source::Project`]).
#[derive(Debug, Clone, PartialEq)]
pub struct Project {
    /// Canonical.
    pub root: PathBuf,
    pub id: kodare_core::project::ProjectId,
    /// Its AI workspace (state `ok` or `notWritable`), for the write gate.
    pub status: AiwsStatus,
}

/// The decisions folder to use. It need not exist (a command says so when it needs it).
#[derive(Debug, Clone, PartialEq)]
pub struct Location {
    /// Absolute.
    pub decisions: PathBuf,
    pub source: Source,
    pub project: Option<Project>,
}

/// What the folder is found from: the arguments, the environment and Kodare's config.
pub struct Inputs<'a> {
    pub dir: Option<&'a Path>,
    /// `$KODARE_AIWS` (an empty value counts as unset).
    pub env_aiws: Option<&'a OsStr>,
    /// The current folder (absolute).
    pub cwd: &'a Path,
    pub config_dir: Option<&'a Path>,
    pub home: Option<&'a Path>,
}

/// The decisions folder, or why there is none (a usage error: exit 2).
pub fn locate(inputs: &Inputs<'_>) -> Result<Location, String> {
    if let Some(dir) = inputs.dir {
        return Ok(Location {
            decisions: inputs.cwd.join(dir),
            source: Source::Dir,
            project: None,
        });
    }
    if let Some(aiws) = inputs.env_aiws.filter(|v| !v.is_empty()) {
        let aiws = Path::new(aiws);
        if !aiws.is_absolute() {
            return Err(format!(
                "${ENV_AIWS} must be an absolute path, not {}",
                aiws.display()
            ));
        }
        return Ok(Location {
            decisions: aiws.join(DECISIONS_DIR),
            source: Source::Env,
            project: None,
        });
    }
    from_project(inputs)
}

/// The decisions folder of the project above the current folder, ignoring `--dir` and `$KODARE_AIWS` (the project
/// whose auto level applies, [`crate::folder`]).
pub fn project_above_cwd(inputs: &Inputs<'_>) -> Result<Location, String> {
    from_project(inputs)
}

/// The nearest folder at or above `cwd` that holds `.kodare/project.json` (a link or a folder counts as there, so a
/// broken one is reported instead of skipped).
fn project_above(cwd: &Path) -> Option<PathBuf> {
    cwd.ancestors()
        .find(|dir| std::fs::symlink_metadata(dir.join(KODARE_DIR).join(PROJECT_FILE)).is_ok())
        .map(Path::to_path_buf)
}

fn from_project(inputs: &Inputs<'_>) -> Result<Location, String> {
    let cwd = inputs
        .cwd
        .canonicalize()
        .map_err(|e| format!("the current folder {}: {e}", inputs.cwd.display()))?;
    let Some(root) = project_above(&cwd) else {
        return Err(format!(
            "no Kodare project at or above {} (no {KODARE_DIR}/{PROJECT_FILE}); open the folder in Kodare, run this \
             in a Kodare terminal, or pass --dir <decisions folder>",
            cwd.display()
        ));
    };
    let Some(id) = kodare_core::project::lookup(&root) else {
        return Err(format!(
            "{} names no usable project (open the project in Kodare once), or pass --dir <decisions folder>",
            root.join(KODARE_DIR).join(PROJECT_FILE).display()
        ));
    };
    let context = kodare_core::aiws::context_at(&root, &id, inputs.config_dir, inputs.home);
    let status = &context.status;
    let Some(base) = context.base.as_ref() else {
        let why = match status.state {
            State::Missing => "does not exist yet (Kodare creates it)".to_owned(),
            State::NotADirectory => "is not a folder".to_owned(),
            State::Inaccessible => "cannot be read".to_owned(),
            State::Unconfirmed => {
                "is outside the project and not confirmed; confirm it in Kodare (Settings › Project) or pass --dir"
                    .to_owned()
            }
            State::Refused => format!(
                "is refused: {}",
                status.caution.as_deref().unwrap_or("not a usable folder")
            ),
            State::Ok | State::NotWritable => {
                "cannot be read (it leads into or contains the project)".to_owned()
            }
        };
        return Err(format!(
            "the AI workspace {} of the project at {} {why}",
            status.path,
            root.display()
        ));
    };
    let decisions = base.root.join(&base.rel).join(DECISIONS_DIR);
    Ok(Location {
        decisions,
        source: Source::Project,
        project: Some(Project {
            root,
            id,
            status: context.status,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inputs<'a>(cwd: &'a Path, config: &'a Path) -> Inputs<'a> {
        Inputs {
            dir: None,
            env_aiws: None,
            cwd,
            config_dir: Some(config),
            home: None,
        }
    }

    fn project(root: &Path, settings: Option<&str>) -> uuid::Uuid {
        let id = uuid::Uuid::new_v4();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare/project.json"),
            format!(r#"{{"version":1,"projectId":"{id}"}}"#),
        )
        .unwrap();
        if let Some(s) = settings {
            std::fs::write(root.join(".kodare/settings.json"), s).unwrap();
        }
        id
    }

    #[test]
    fn dir_wins_and_is_taken_relative_to_the_current_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let mut i = inputs(tmp.path(), tmp.path());
        i.dir = Some(Path::new("x/decisions"));
        i.env_aiws = Some(OsStr::new("/elsewhere"));
        let got = locate(&i).unwrap();
        assert_eq!(got.decisions, tmp.path().join("x/decisions"));
        assert_eq!(got.source, Source::Dir);
    }

    #[test]
    fn the_environment_comes_next() {
        let tmp = tempfile::tempdir().unwrap();
        let mut i = inputs(tmp.path(), tmp.path());
        i.env_aiws = Some(OsStr::new("/ai/p"));
        let got = locate(&i).unwrap();
        assert_eq!(got.decisions, PathBuf::from("/ai/p/decisions"));
        assert_eq!(got.source, Source::Env);
        i.env_aiws = Some(OsStr::new("relative"));
        assert!(locate(&i).unwrap_err().contains("absolute"));
    }

    #[test]
    fn an_empty_environment_value_counts_as_unset() {
        let tmp = tempfile::tempdir().unwrap();
        let mut i = inputs(tmp.path(), tmp.path());
        i.env_aiws = Some(OsStr::new(""));
        assert!(locate(&i).unwrap_err().contains("no Kodare project"));
    }

    #[test]
    fn the_project_above_a_nested_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("p").canonicalize_or_create();
        let id = project(&root, None);
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        // The AI workspace's own `.kodare/` (owner record) is not a project.
        std::fs::create_dir_all(root.join("workspace/.kodare")).unwrap();
        let nested = root.join("workspace/sub/deeper");
        std::fs::create_dir_all(&nested).unwrap();
        let config = tmp.path().join("config");
        let got = locate(&inputs(&nested, &config)).unwrap();
        assert_eq!(got.decisions, root.join("workspace/decisions"));
        assert_eq!(got.source, Source::Project);
        let project = got.project.unwrap();
        assert_eq!((project.root, project.id), (root, id));
    }

    #[test]
    fn an_unconfirmed_outside_ai_workspace_is_refused_with_the_reason() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("p").canonicalize_or_create();
        project(&root, Some(r#"{"aiWorkspace":{"directory":"../outside"}}"#));
        std::fs::create_dir_all(tmp.path().join("outside")).unwrap();
        let err = locate(&inputs(&root, &tmp.path().join("config"))).unwrap_err();
        assert!(err.contains("not confirmed"), "{err}");
    }

    #[test]
    fn a_missing_ai_workspace_is_not_created() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("p").canonicalize_or_create();
        project(&root, None);
        let err = locate(&inputs(&root, &tmp.path().join("config"))).unwrap_err();
        assert!(err.contains("does not exist"), "{err}");
        assert!(!root.join("workspace").exists());
    }

    #[test]
    fn a_broken_project_file_is_reported() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("p").canonicalize_or_create();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(root.join(".kodare/project.json"), "not json").unwrap();
        let err = locate(&inputs(&root, &tmp.path().join("config"))).unwrap_err();
        assert!(err.contains("names no usable project"), "{err}");
    }

    #[test]
    fn no_project_above() {
        let tmp = tempfile::tempdir().unwrap();
        let err = locate(&inputs(tmp.path(), tmp.path())).unwrap_err();
        assert!(err.contains("no Kodare project"), "{err}");
        assert!(std::fs::read_dir(tmp.path()).unwrap().next().is_none());
    }

    trait CanonicalizeOrCreate {
        fn canonicalize_or_create(&self) -> PathBuf;
    }

    impl CanonicalizeOrCreate for PathBuf {
        fn canonicalize_or_create(&self) -> PathBuf {
            std::fs::create_dir_all(self).unwrap();
            self.canonicalize().unwrap()
        }
    }
}
