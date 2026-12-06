//! The Kodare layout (TASK-000078, DEC-000025, DEC-000026, D-321): the project's AI workspace is its own `.kodare/`
//! folder, and nothing of Kodare's is in Git unless the user shares it.
//!
//! - **New projects** ([`is_new_project`], [`prepare_new`]): a folder opened for the first time — no `.kodare/` yet —
//!   that has no `workspace/` folder either, while the global `aiWorkspace.defaultDirectory` is not set, gets
//!   `aiWorkspace.directory: ".kodare"` in its `.kodare/settings.json` and a `.kodare/.gitignore` of `*`. Existing
//!   projects keep their AI workspace; a project is moved to this layout only by its setting.
//! - **Sharing per folder** ([`share_status`], [`share`]): `.kodare/.gitignore` is the one record of what is shared.
//!   Kodare writes it as `*` and, for each shared item of [`SHAREABLE`], an exception (plus one for the `.gitignore`
//!   itself, so a clone ignores the rest too). `config.json` is one of those items (D-147 amended: it follows the
//!   rule). Never shareable: `memory/`, `worktrees/`, `build/`, `settings.json` and Kodare's own records. The
//!   project's own `.gitignore` is never touched. A `.gitignore` Kodare did not write in this form is not changed:
//!   the status says why.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::registry::KODARE_DIR;
use crate::aiws::resolve;
use crate::error::{AppError, AppResult};
use crate::settings::{EffectiveAiWorkspace, DEFAULT_AI_WORKSPACE};

/// What a new project's `.kodare/settings.json` holds in the Kodare layout.
pub const NEW_SETTINGS: &str = "{\n  \"aiWorkspace\": {\n    \"directory\": \".kodare\"\n  }\n}\n";
/// `.kodare/.gitignore` with nothing shared.
pub const NOTHING_SHARED: &str = "*\n";
/// The first line Kodare writes above the rules when something is shared.
const HEADER: &str = "# Kodare: what Git sees in .kodare/ (Settings › Project › Share in Git). Kodare rewrites this file.";
/// A `.gitignore` larger than this is not Kodare's.
const MAX_BYTES: u64 = 64 * 1024;

/// One item of `.kodare/` that can be shared in Git.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shareable {
    pub name: &'static str,
    pub folder: bool,
}

/// What can be shared, in the order Settings lists it. `memory/`, `worktrees/`, `build/`, `settings.json` and
/// Kodare's own records (`project.json`, `owner.json`, `lock` …) are never offered.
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

/// Whether the project at `root` is opened for the first time and gets the Kodare layout: it has no `.kodare/` (not
/// even a link or a file by that name) and no `workspace/` (the AI workspace of the layout before), and the user has
/// not set a global default AI workspace (`default_from_global`).
pub fn is_new_project(root: &Path, default_from_global: bool) -> bool {
    let missing = |name: &str| matches!(fs::symlink_metadata(root.join(name)), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    !default_from_global && missing(KODARE_DIR) && missing(DEFAULT_AI_WORKSPACE)
}

/// Sets the project at `root` up in the Kodare layout ([`is_new_project`] said so): `.kodare/` with a `.gitignore`
/// of `*` and a `settings.json` naming `.kodare` as the AI workspace. Neither file is written over when it is there.
pub fn prepare_new(root: &Path) -> AppResult<()> {
    super::registry::prepare_new_kodare_layout_dir(root)?;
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

/// Whether the effective AI workspace `ai` of the project at `root` (canonical) is the Kodare layout's `.kodare/` (by
/// its value; [`resolve::is_kodare_layout`] also checks the folder).
pub fn is_layout(root: &Path, ai: &EffectiveAiWorkspace, home: Option<&Path>) -> bool {
    resolve::effective(root, ai, home).2 == root.join(KODARE_DIR)
}

/// One item as Settings shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareItem {
    pub name: String,
    pub folder: bool,
    pub shared: bool,
}

/// What is shared in Git from `.kodare/` (Settings › Project › Share in Git).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareStatus {
    pub items: Vec<ShareItem>,
    /// The `.gitignore` as it is (null: there is none): passed back to [`share`] as its baseline.
    pub current: Option<String>,
    /// Why Kodare cannot change the `.gitignore` (not in the form it writes, a link, unreadable); None when it can.
    pub problem: Option<String>,
}

fn gitignore_path(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(".gitignore")
}

/// The `.gitignore` sharing the items named `shared` (in [`SHAREABLE`]'s order; unknown names are not written).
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

/// The items `text` shares, when it is in the form Kodare writes ([`gitignore_text`]; also the earlier
/// `*` + `!config.json` of D-147); None otherwise.
pub fn parse(text: &str) -> Option<Vec<&'static str>> {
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

/// Reads `.kodare/.gitignore`: `Ok(None)` when there is none; `Err(reason)` when Kodare cannot change it.
fn read(root: &Path) -> Result<Option<String>, String> {
    let dir = root.join(KODARE_DIR);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!("{} is a symbolic link", dir.display()));
    }
    let path = gitignore_path(root);
    let meta = match fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{} cannot be read: {e}", path.display())),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "{} is not a plain file (a link or a folder)",
            path.display()
        ));
    }
    if meta.len() > MAX_BYTES {
        return Err(format!("{} is larger than 64 KiB", path.display()));
    }
    let bytes = fs::read(&path).map_err(|e| format!("{} cannot be read: {e}", path.display()))?;
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| format!("{} is not UTF-8 text", path.display()))
}

/// What the project at `root` shares in Git from `.kodare/`. Reads only.
pub fn share_status(root: &Path) -> ShareStatus {
    let (current, parsed) = match read(root) {
        Err(reason) => (None, Err(reason)),
        // No `.gitignore`: Kodare writes `*` at the next open, so nothing is shared.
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

/// Shares exactly the items `shared` (names from [`SHAREABLE`]) by rewriting `.kodare/.gitignore`. `expected` is the
/// file's text when the user saw it (null: there was none): a file that changed since is refused with `Changed`, one
/// not in Kodare's form with `Invalid`. Atomic; never through a link; the project's own `.gitignore` is not touched.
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

    fn project() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::platform::os::canonicalize(tmp.path()).unwrap();
        (tmp, root)
    }

    #[test]
    fn only_a_folder_without_kodare_or_workspace_is_new() {
        let (_tmp, root) = project();
        assert!(is_new_project(&root, false));
        assert!(
            !is_new_project(&root, true),
            "a global default is the user's choice"
        );
        fs::create_dir(root.join("workspace")).unwrap();
        assert!(!is_new_project(&root, false));
        fs::remove_dir(root.join("workspace")).unwrap();
        fs::create_dir(root.join(".kodare")).unwrap();
        assert!(!is_new_project(&root, false));
    }

    #[test]
    fn a_new_project_names_kodare_and_ignores_everything() {
        let (_tmp, root) = project();
        prepare_new(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(".kodare/.gitignore")).unwrap(),
            "*\n"
        );
        let mut notices = Vec::new();
        let p = crate::settings::load_project(&root, &mut notices);
        assert_eq!(p.ai_workspace.directory.as_deref(), Some(".kodare"));
        assert!(notices.is_empty(), "{notices:?}");
        // Never written over.
        fs::write(root.join(".kodare/settings.json"), "{}").unwrap();
        prepare_new(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(".kodare/settings.json")).unwrap(),
            "{}"
        );
    }

    #[test]
    fn the_gitignore_round_trips() {
        assert_eq!(gitignore_text(&[]), "*\n");
        assert_eq!(parse("*\n"), Some(vec![]));
        assert_eq!(parse("*\n!config.json\n"), Some(vec!["config.json"]));
        let text = gitignore_text(&["tasks", "config.json", "decisions", "memory"]);
        assert!(!text.contains("memory"));
        assert_eq!(
            parse(&text),
            Some(vec!["config.json", "decisions", "tasks"])
        );
        for foreign in [
            "",
            "node_modules\n",
            "*\n!memory/\n!memory/**\n",
            "*\n!/tasks/\n",
            "*\n!x\n",
            "!config.json\n",
        ] {
            assert_eq!(parse(foreign), None, "{foreign:?}");
        }
    }

    #[test]
    fn git_sees_exactly_the_shared_items() {
        let (_tmp, root) = project();
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(&root)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
        };
        if git(&["init", "-q"]).is_err() {
            return; // no git here
        }
        prepare_new(&root).unwrap();
        for f in ["project.json", "owner.json", "KODARE.md", "config.json"] {
            fs::write(root.join(".kodare").join(f), "x").unwrap();
        }
        for d in [
            "decisions",
            "decisions/archive/2026",
            "tasks",
            "memory",
            "worklog",
        ] {
            fs::create_dir_all(root.join(".kodare").join(d)).unwrap();
            fs::write(root.join(".kodare").join(d).join("a.md"), "x").unwrap();
        }
        let seen = || {
            let out = git(&["ls-files", "--others", "--exclude-standard", ".kodare"]).unwrap();
            let mut v: Vec<String> = String::from_utf8(out.stdout)
                .unwrap()
                .lines()
                .map(str::to_owned)
                .collect();
            v.sort();
            v
        };
        assert!(seen().is_empty());
        let status = share(
            &root,
            &["decisions".into(), "config.json".into()],
            Some("*\n"),
        )
        .unwrap();
        assert_eq!(status.problem, None);
        assert!(status
            .items
            .iter()
            .any(|i| i.name == "decisions" && i.shared));
        assert_eq!(
            seen(),
            [
                ".kodare/.gitignore",
                ".kodare/config.json",
                ".kodare/decisions/a.md",
                ".kodare/decisions/archive/2026/a.md"
            ]
        );
        // A stale baseline, an unknown or a never-shared name: refused.
        assert!(matches!(
            share(&root, &[], Some("*\n")),
            Err(AppError::Changed(_))
        ));
        let now = status.current.clone();
        assert!(matches!(
            share(&root, &["memory".into()], now.as_deref()),
            Err(AppError::Invalid(_))
        ));
        share(&root, &[], now.as_deref()).unwrap();
        assert!(seen().is_empty());
    }

    #[test]
    fn a_foreign_gitignore_is_not_changed() {
        let (_tmp, root) = project();
        fs::create_dir(root.join(".kodare")).unwrap();
        fs::write(root.join(".kodare/.gitignore"), "*\n!notes/\n").unwrap();
        let status = share_status(&root);
        assert!(status.problem.is_some());
        assert!(status.items.iter().all(|i| !i.shared));
        let current = status.current.clone();
        assert!(matches!(
            share(&root, &[], current.as_deref()),
            Err(AppError::Invalid(_))
        ));
        assert_eq!(
            fs::read_to_string(root.join(".kodare/.gitignore")).unwrap(),
            "*\n!notes/\n"
        );
    }
}
