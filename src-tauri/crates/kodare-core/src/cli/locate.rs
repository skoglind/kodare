//! Which folder of the AI workspace a CLI works on: `--dir`, then the project `$KODARE_PROJECT`
//! names (resolved now, so a terminal started before the AI workspace moved follows the move), then
//! `$KODARE_AIWS`, then the nearest Kodare project above the current folder. Nothing is created
//! here.

use crate::platform::os::Canonical;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use crate::aiws::resolve::{AiwsStatus, State};
use crate::project::registry::{KODARE_DIR, PROJECT_FILE};

/// Set in Kodare's terminals: the absolute path of the project's AI workspace.
pub const ENV_AIWS: &str = "KODARE_AIWS";
/// Set in Kodare's terminals: the project's root, whose AI workspace is resolved live.
pub const ENV_PROJECT: &str = "KODARE_PROJECT";
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Dir,
    Env,
    EnvProject,
    Project,
}

impl Source {
    pub fn describe(self) -> &'static str {
        match self {
            Source::Dir => "from --dir",
            Source::Env => "from $KODARE_AIWS",
            Source::EnvProject => "from the project $KODARE_PROJECT names",
            Source::Project => "from the project above the current folder",
        }
    }
}

/// Only for [`Source::Project`] and [`Source::EnvProject`].
#[derive(Debug, Clone, PartialEq)]
pub struct Project {
    pub root: PathBuf,
    pub id: crate::project::ProjectId,
    /// State `ok` or `notWritable`; for the write gate.
    pub status: AiwsStatus,
}

/// It need not exist.
#[derive(Debug, Clone, PartialEq)]
pub struct Location {
    /// Absolute.
    pub folder: PathBuf,
    pub source: Source,
    pub project: Option<Project>,
}

pub struct Inputs<'a> {
    pub dir: Option<&'a Path>,
    /// `$KODARE_AIWS`; empty counts as unset.
    pub env_aiws: Option<&'a OsStr>,
    /// `$KODARE_PROJECT`; empty counts as unset.
    pub env_project: Option<&'a OsStr>,
    /// Absolute.
    pub cwd: &'a Path,
    pub config_dir: Option<&'a Path>,
    pub home: Option<&'a Path>,
}

/// `Err` is a usage error (exit 2).
pub fn locate(inputs: &Inputs<'_>, subdir: &str) -> Result<Location, String> {
    if let Some(dir) = inputs.dir {
        return Ok(Location {
            folder: inputs.cwd.join(dir),
            source: Source::Dir,
            project: None,
        });
    }
    if let Some(root) = inputs.env_project.filter(|v| !v.is_empty()) {
        let root = Path::new(root);
        if !root.is_absolute() {
            return Err(format!(
                "${ENV_PROJECT} must be an absolute path, not {}",
                root.display()
            ));
        }
        let root = root
            .canonical()
            .map_err(|e| format!("the project ${ENV_PROJECT} names, {}: {e}", root.display()))?;
        if std::fs::symlink_metadata(root.join(KODARE_DIR).join(PROJECT_FILE)).is_err() {
            return Err(format!(
                "${ENV_PROJECT} names {}, which is no Kodare project (no {KODARE_DIR}/{PROJECT_FILE})",
                root.display()
            ));
        }
        return from_root(root, inputs, Source::EnvProject, subdir);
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
            folder: aiws.join(subdir),
            source: Source::Env,
            project: None,
        });
    }
    from_project(inputs, subdir)
}

/// Ignores `--dir` and `$KODARE_AIWS`: the project whose answer records apply.
pub fn project_above_cwd(inputs: &Inputs<'_>, subdir: &str) -> Result<Location, String> {
    from_project(inputs, subdir)
}

/// The canonical root of the project the folder belongs to, for its settings: with `--dir` or
/// `$KODARE_AIWS` the one it lies in, else the one found without them if this is its folder.
pub fn owner(inputs: &Inputs<'_>, location: &Location, subdir: &str) -> Option<PathBuf> {
    if let Some(p) = &location.project {
        return Some(p.root.clone());
    }
    let folder = location.folder.as_path().canonical().ok()?;
    project_above(&folder).or_else(|| {
        let found = locate(
            &Inputs {
                dir: None,
                env_aiws: None,
                ..*inputs
            },
            subdir,
        )
        .ok()?;
        let same = found.folder.as_path().canonical().ok()? == folder;
        found.project.filter(|_| same).map(|p| p.root)
    })
}

/// The same folder in the main checkout, when the one found is a linked Git worktree's copy: what is written there the
/// user does not see. None where the user has the worktree itself open, as `$KODARE_PROJECT` says.
pub fn copied_from(inputs: &Inputs<'_>, location: &Location) -> Option<PathBuf> {
    let folder = location.folder.as_path().canonical().ok()?;
    let (tree, main) = crate::gitdir::main_checkout(&folder)?;
    let open = inputs.env_project.map(Path::new);
    if open.is_some_and(|p| p.canonical().is_ok_and(|p| p.starts_with(&tree))) {
        return None;
    }
    let original = main.join(folder.strip_prefix(&tree).ok()?);
    original.is_dir().then_some(original)
}

/// At or above `cwd`. A link or a folder named `.kodare/project.json` counts as there, so a broken
/// one is reported instead of skipped.
fn project_above(cwd: &Path) -> Option<PathBuf> {
    cwd.ancestors()
        .find(|dir| std::fs::symlink_metadata(dir.join(KODARE_DIR).join(PROJECT_FILE)).is_ok())
        .map(Path::to_path_buf)
}

fn from_project(inputs: &Inputs<'_>, subdir: &str) -> Result<Location, String> {
    let cwd = inputs
        .cwd
        .canonical()
        .map_err(|e| format!("the current folder {}: {e}", inputs.cwd.display()))?;
    let Some(root) = project_above(&cwd) else {
        return Err(format!(
            "no Kodare project at or above {} (no {KODARE_DIR}/{PROJECT_FILE}); open the folder in Kodare, run this \
             in a Kodare terminal, or pass --dir <{subdir} folder>",
            cwd.display()
        ));
    };
    from_root(root, inputs, Source::Project, subdir)
}

/// `root`: canonical, holding `.kodare/project.json`.
fn from_root(
    root: PathBuf,
    inputs: &Inputs<'_>,
    source: Source,
    subdir: &str,
) -> Result<Location, String> {
    let Some(id) = crate::project::lookup(&root) else {
        return Err(format!(
            "{} names no usable project (open the project in Kodare once), or pass --dir <{subdir} folder>",
            root.join(KODARE_DIR).join(PROJECT_FILE).display()
        ));
    };
    if let Some(file) = crate::settings::unusable_ai_workspace_file(&root) {
        return Err(format!(
            "{} cannot be used, so which AI workspace the project has is not known; fix the file or pass --dir \
             <{subdir} folder>",
            file.display()
        ));
    }
    let context = crate::aiws::context_at(&crate::aiws::At {
        config_dir: inputs.config_dir.map(Path::to_path_buf),
        home: inputs.home.map(Path::to_path_buf),
        ..crate::aiws::At::here(&root, id)
    });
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
    let folder = base.root.join(&base.rel).join(subdir);
    Ok(Location {
        folder,
        source,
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

    /// A project `p`, a folder `elsewhere`, and Kodare's settings folder.
    struct Setup {
        _tmp: tempfile::TempDir,
        base: PathBuf,
        root: PathBuf,
        config: PathBuf,
        id: uuid::Uuid,
    }

    impl Setup {
        fn new() -> Setup {
            let tmp = tempfile::tempdir().unwrap();
            let base = crate::platform::os::canonicalize(tmp.path()).unwrap();
            let (root, config) = (base.join("p"), base.join("config"));
            let id = uuid::Uuid::new_v4();
            for dir in [".kodare", "workspace", "ai", "../elsewhere", "../outside"] {
                std::fs::create_dir_all(root.join(dir)).unwrap();
            }
            let s = Setup {
                _tmp: tmp,
                base,
                root,
                config,
                id,
            };
            s.set(
                "project.json",
                &format!(r#"{{"version":1,"projectId":"{id}"}}"#),
            );
            s
        }

        fn set(&self, file: &str, text: &str) {
            std::fs::write(self.root.join(".kodare").join(file), text).unwrap();
        }

        fn from<'a>(&'a self, cwd: &'a Path) -> Inputs<'a> {
            Inputs {
                dir: None,
                env_aiws: None,
                env_project: None,
                cwd,
                config_dir: Some(&self.config),
                home: None,
            }
        }
    }

    /// A terminal keeps the folder it was started with while the user moves the AI workspace.
    #[test]
    fn the_project_kodare_names_is_read_now_and_wins_over_the_folder_it_named_then() {
        let s = Setup::new();
        s.set("settings.json", r#"{"aiWorkspace":{"directory":"ai"}}"#);
        let (cwd, old) = (s.base.join("elsewhere"), s.root.join("workspace"));
        let mut i = s.from(&cwd);
        i.env_aiws = Some(old.as_os_str());
        i.env_project = Some(s.root.as_os_str());
        let got = locate(&i, "decisions").unwrap();
        assert_eq!(got.folder, s.root.join("ai/decisions"));
        assert!(got.project.is_some());
        for bad in [cwd.as_os_str(), OsStr::new("relative")] {
            i.env_project = Some(bad);
            assert!(locate(&i, "decisions").is_err());
        }
    }

    #[test]
    fn the_project_is_the_one_above_the_current_folder() {
        let s = Setup::new();
        // The AI workspace's own `.kodare/` (owner record) is not a project.
        std::fs::create_dir_all(s.root.join("workspace/.kodare")).unwrap();
        let nested = s.root.join("workspace/sub/deeper");
        std::fs::create_dir_all(&nested).unwrap();
        let got = locate(&s.from(&nested), "decisions").unwrap();
        assert_eq!(got.folder, s.root.join("workspace/decisions"));
        let project = got.project.unwrap();
        assert_eq!((&project.root, project.id), (&s.root, s.id));
    }

    /// The agent would write where the user does not look.
    #[test]
    fn settings_that_cannot_be_used_do_not_fall_back_to_the_default_folder() {
        let s = Setup::new();
        let tasks = || locate(&s.from(&s.root), "tasks").map(|l| l.folder);
        for file in ["settings.json", "config.json"] {
            for text in [
                r#"{"aiWorkspace":{"directory":"ai"}"#,
                r#"{"aiWorkspace":{"directory":5}}"#,
            ] {
                s.set(file, text);
                assert!(tasks().is_err(), "{file} {text}");
            }
            s.set(file, "{}");
            assert_eq!(tasks().unwrap(), s.root.join("workspace/tasks"));
        }
        // The local file decides: a broken shared one below it changes nothing.
        s.set("settings.json", r#"{"aiWorkspace":{"directory":"ai"}}"#);
        s.set("config.json", "{");
        assert_eq!(tasks().unwrap(), s.root.join("ai/tasks"));
        // Nor is a folder outside the project used before the user confirmed it.
        s.set(
            "settings.json",
            r#"{"aiWorkspace":{"directory":"../outside"}}"#,
        );
        assert!(tasks().is_err());
    }
}
