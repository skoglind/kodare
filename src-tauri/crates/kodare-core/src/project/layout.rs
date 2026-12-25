//! The Kodare layout: the project's AI workspace is its own `.kodare/`, and nothing in it is in Git
//! unless the user shares it. `.kodare/.gitignore` is the one record of what is shared; one that
//! Kodare did not write in its own form is never changed. Existing projects move to this layout
//! only by their setting.

use std::fs;
use std::io::Write;
use std::path::Path;

use serde::Serialize;

use super::gitignore::{gitignore_path, read};
use super::registry::{KODARE_DIR, NOTHING_SHARED};
use crate::aiws::resolve;
use crate::error::{AppError, AppResult};
use crate::settings::{EffectiveAiWorkspace, DEFAULT_AI_WORKSPACE};

/// `.kodare/settings.json` of a new project.
pub const NEW_SETTINGS: &str = "{\n  \"aiWorkspace\": {\n    \"directory\": \".kodare\"\n  }\n}\n";
/// Above the rules when something is shared.
const HEADER: &str = "# Kodare: what Git sees in .kodare/ (Settings › Project › Share in Git). Kodare rewrites this file.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shareable {
    pub name: &'static str,
    pub folder: bool,
}

/// In the order Settings lists it. `memory/`, `pictures/`, `worktrees/`, `build/`, `settings.json`
/// and Kodare's own records are never offered.
pub const SHAREABLE: &[Shareable] = &[
    Shareable {
        name: "KODARE.md",
        folder: false,
    },
    Shareable {
        name: "config.json",
        folder: false,
    },
    Shareable {
        name: "workspace",
        folder: true,
    },
    Shareable {
        name: "decisions",
        folder: true,
    },
    Shareable {
        name: "tasks",
        folder: true,
    },
    Shareable {
        name: "documentation",
        folder: true,
    },
    Shareable {
        name: "worklog",
        folder: true,
    },
    Shareable {
        name: "changelog",
        folder: true,
    },
];

/// It has no `.kodare/`, not even a link or a file by that name, and no `workspace/`, the AI
/// workspace of the earlier layout.
pub fn is_new_project(root: &Path) -> bool {
    let missing = |name: &str| matches!(fs::symlink_metadata(root.join(name)), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    missing(KODARE_DIR) && missing(DEFAULT_AI_WORKSPACE)
}

/// Real folders only, never links.
fn holds_any(dir: &Path, folders: &[&str]) -> bool {
    let is_dir = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
    is_dir(dir) && folders.iter().any(|name| is_dir(&dir.join(name)))
}

/// Whether `.kodare/` is the AI workspace though no settings name one: a clone has what is shared in
/// Git and not the settings of the machine that set the project up. A project in the earlier layout
/// keeps its `workspace/`.
pub fn is_unnamed_layout(root: &Path) -> bool {
    let dir = root.join(KODARE_DIR);
    let shared: Vec<&str> = SHAREABLE
        .iter()
        .filter(|s| s.folder)
        .map(|s| s.name)
        .collect();
    let instructions = || {
        holds_any(root, &[KODARE_DIR])
            && fs::symlink_metadata(dir.join("KODARE.md")).is_ok_and(|m| m.is_file())
    };
    (holds_any(&dir, &shared) || instructions())
        && !holds_any(
            &root.join(DEFAULT_AI_WORKSPACE),
            &["tasks", "decisions", "worklog"],
        )
}

/// Makes `.kodare/`, for a project seen for the first time (also one whose `.kodare/` was deleted)
/// in the Kodare layout.
pub fn prepare(root: &Path) -> AppResult<()> {
    if is_new_project(root) {
        prepare_new(root)
    } else {
        super::registry::prepare_project_kodare_dir(root)
    }
}

/// Neither file is written over when it is there.
fn prepare_new(root: &Path) -> AppResult<()> {
    super::registry::prepare_kodare_dir(root)?;
    let path = crate::settings::project_settings_path(root);
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut f) => {
            if let Err(e) = f
                .write_all(NEW_SETTINGS.as_bytes())
                .and_then(|()| f.sync_all())
            {
                drop(f);
                let _ = fs::remove_file(&path);
                return Err(AppError::io_at(&path, e));
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(AppError::io_at(&path, e)),
    }
}

/// By the setting's value; [`resolve::is_kodare_layout`] also checks the folder.
pub fn is_layout(root: &Path, ai: &EffectiveAiWorkspace, home: Option<&Path>) -> bool {
    if ai.project_directory.is_none() {
        return is_unnamed_layout(root);
    }
    resolve::effective(root, ai, home).2 == root.join(KODARE_DIR)
}

/// As Settings shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareItem {
    pub name: String,
    pub folder: bool,
    pub shared: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareStatus {
    pub items: Vec<ShareItem>,
    /// Null: there is none. Passed back to [`share`] as its baseline.
    pub current: Option<String>,
    /// Why Kodare cannot change the `.gitignore`; None when it can.
    pub problem: Option<String>,
}

/// In [`SHAREABLE`]'s order; unknown names are not written.
pub fn gitignore_text(shared: &[&str]) -> String {
    let chosen: Vec<&Shareable> = SHAREABLE
        .iter()
        .filter(|s| shared.contains(&s.name))
        .collect();
    if chosen.is_empty() {
        return NOTHING_SHARED.to_owned();
    }
    let mut out = format!("{HEADER}\n*\n!/.gitignore\n");
    for s in chosen {
        if s.folder {
            out.push_str(&format!("!/{}/\n!/{}/**\n", s.name, s.name));
        } else {
            out.push_str(&format!("!/{}\n", s.name));
        }
    }
    out
}

/// None unless it is in the form Kodare writes, now or earlier (`*` + `!config.json`), or empty: Kodare writes `*` in it
/// at the next open.
pub fn parse(text: &str) -> Option<Vec<&'static str>> {
    if text.is_empty() {
        return Some(Vec::new());
    }
    let mut lines = text
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty() && !l.starts_with('#'));
    if !matches!(lines.next(), Some("*" | "/*")) {
        return None;
    }
    let mut shared: Vec<&'static str> = Vec::new();
    let mut lines = lines.peekable();
    while let Some(line) = lines.next() {
        if matches!(line, "!/.gitignore" | "!.gitignore") {
            continue;
        }
        let name = line.strip_prefix("!/").or_else(|| line.strip_prefix('!'))?;
        let folder = name.strip_suffix('/');
        let item = SHAREABLE
            .iter()
            .find(|s| s.name == folder.unwrap_or(name) && s.folder == folder.is_some())?;
        if item.folder
            && lines
                .next_if(|l| *l == format!("!/{}/**", item.name))
                .is_none()
        {
            return None;
        }
        if !shared.contains(&item.name) {
            shared.push(item.name);
        }
    }
    Some(shared)
}

/// Reads only.
pub fn share_status(root: &Path) -> ShareStatus {
    let (current, parsed) = match read(root) {
        Err(reason) => (None, Err(reason)),
        // Kodare writes `*` at the next open, so nothing is shared.
        Ok(None) => (None, Ok(Vec::new())),
        Ok(Some(text)) => {
            let parsed = parse(&text).ok_or_else(|| {
                format!(
                    "{} has rules Kodare did not write; change it by hand, or empty it to let Kodare write it",
                    gitignore_path(root).display()
                )
            });
            (Some(text), parsed)
        }
    };
    let shared = parsed.as_deref().unwrap_or_default();
    ShareStatus {
        items: SHAREABLE
            .iter()
            .map(|s| ShareItem {
                name: s.name.to_owned(),
                folder: s.folder,
                shared: shared.contains(&s.name),
            })
            .collect(),
        current,
        problem: parsed.err(),
    }
}

/// Shares exactly the items named. `expected` is the text the user saw (null: no file); a file that
/// changed since is refused with `Changed`, one not in Kodare's form with `Invalid`. Never through
/// a link.
pub fn share(root: &Path, shared: &[String], expected: Option<&str>) -> AppResult<ShareStatus> {
    if let Some(bad) = shared
        .iter()
        .find(|n| !SHAREABLE.iter().any(|s| s.name == n.as_str()))
    {
        return Err(AppError::Invalid(format!("{bad} cannot be shared in Git")));
    }
    let current = read(root).map_err(AppError::Invalid)?;
    if current.as_deref() != expected {
        return Err(AppError::Changed(format!(
            "{} changed since it was shown; nothing was written. Look at it again",
            gitignore_path(root).display()
        )));
    }
    if current.as_deref().is_some_and(|t| parse(t).is_none()) {
        return Err(AppError::Invalid(format!(
            "{} has rules Kodare did not write; nothing was written",
            gitignore_path(root).display()
        )));
    }
    let dir = root.join(KODARE_DIR);
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return Err(AppError::NotFound(dir.display().to_string()));
    }
    let names: Vec<&str> = shared.iter().map(String::as_str).collect();
    crate::persist::atomic_write(&gitignore_path(root), gitignore_text(&names).as_bytes())?;
    Ok(share_status(root))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The memory and the prompts of a project may hold what is not for others.
    #[test]
    fn git_sees_the_shared_items_and_nothing_else() {
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let git = |args: &[&str]| kodare_testkit::git(&root, args);
        git(&["init", "-q"]);
        prepare_new(&root).unwrap();
        let kodare = root.join(".kodare");
        fs::write(kodare.join("owner.json"), "x").unwrap();
        for d in ["decisions/archive/2026", "tasks", "memory", "worklog"] {
            fs::create_dir_all(kodare.join(d)).unwrap();
            fs::write(kodare.join(d).join("a.md"), "x").unwrap();
        }
        let seen = || git(&["ls-files", "--others", "--exclude-standard", ".kodare"]);
        assert_eq!(seen(), "");
        let status = share(&root, &["decisions".into()], Some("*\n")).unwrap();
        let shared = ".kodare/.gitignore\n.kodare/decisions/archive/2026/a.md\n";
        assert_eq!(seen(), shared);
        // Chosen on an older list, or never to be shared.
        let now = status.current.as_deref();
        assert!(share(&root, &[], Some("*\n")).is_err());
        assert!(share(&root, &["memory".into()], now).is_err());
        assert_eq!(seen(), shared);
        share(&root, &[], now).unwrap();
        assert_eq!(seen(), "");
    }

    #[test]
    fn rules_kodare_did_not_write_are_not_written_over() {
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::platform::os::canonicalize(tmp.path()).unwrap();
        prepare_new(&root).unwrap();
        let file = root.join(".kodare/.gitignore");
        for theirs in ["node_modules\n", "*\n!/tasks/\n", "!config.json\n"] {
            fs::write(&file, theirs).unwrap();
            prepare_new(&root).unwrap();
            prepare(&root).unwrap();
            let current = share_status(&root).current;
            assert!(share(&root, &["tasks".into()], current.as_deref()).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), theirs);
        }
        // Emptied, they are Kodare's to write.
        fs::write(&file, "").unwrap();
        prepare(&root).unwrap();
        assert!(fs::read_to_string(&file).unwrap().starts_with("*\n"));
    }
}
