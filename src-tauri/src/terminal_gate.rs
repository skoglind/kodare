//! The terminal gate for folders Kodare does not know (T-INV-11, SEC-07; DEC-000013 `terminal_gate`).
//!
//! Starting a terminal runs the user's login shell in the project folder, and the upper one Claude Code: a Git-aware
//! prompt, a directory hook (direnv, mise) or Claude Code's project settings can then run code from the folder before
//! the user has seen it. So the terminals of a project start without a question only when
//!
//! - the user trusts the project (D-135: its UUID at this canonical root, `project-trust.json`), or
//! - the folder is known: it was open or in the recent list when this version of Kodare first started
//!   (`known-folders.json`, written once, the migration: users are not asked about the projects they already use), or
//! - the user started them for this session ("Start terminals" after "Not now", [`TerminalGate`]; not remembered).
//!
//! Otherwise the panes ask ("Trust and start" / "Not now") and `pty_spawn` refuses. Only Kodare writes these files:
//! nothing in a project can make it known. Revoking a project's trust also forgets its folder here.
//!
//! The known folders are keyed by canonical root only (app.json has no project UUIDs): another repository later
//! checked out at a known path is known too, as the path was opened before.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned, Source, Versioned};
use crate::project::registry::Registry;
use kodare_core::platform::os::Canonical;

pub const KNOWN_FILE: &str = "known-folders.json";
pub const KNOWN_VERSION: u32 = 1;

/// Most folders kept: the migration's (open projects + 10 recent ones) with room to spare.
pub const MAX_KNOWN: usize = 256;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownFile {
    pub version: u32,
    #[serde(default)]
    pub roots: Vec<String>,
}

impl Default for KnownFile {
    fn default() -> Self {
        Self {
            version: KNOWN_VERSION,
            roots: Vec::new(),
        }
    }
}

impl Versioned for KnownFile {
    const VERSION: u32 = KNOWN_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// One read-modify-write at a time.
static WRITE: Mutex<()> = Mutex::new(());

pub fn known_path(config_dir: &Path) -> PathBuf {
    config_dir.join(KNOWN_FILE)
}

/// Whether the folder at canonical `root` is known (false without a config directory or a usable file).
pub fn is_known(config_dir: Option<&Path>, root: &Path) -> bool {
    let (Some(dir), Some(want)) = (config_dir, root.to_str()) else {
        return false;
    };
    load_app_state::<KnownFile>(&known_path(dir), Source::Config)
        .value
        .roots
        .iter()
        .any(|r| r == want)
}

/// The migration (T-INV-11): when the file does not exist yet, writes it with `roots` (app.json's open projects and
/// recent list from before this version), canonical where they still exist — also when there are none, so later
/// starts never seed again from a list that by then holds folders opened behind the gate. True when it wrote.
pub fn seed<'a>(config_dir: &Path, roots: impl IntoIterator<Item = &'a str>) -> AppResult<bool> {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let file = known_path(config_dir);
    if std::fs::symlink_metadata(&file).is_ok() {
        return Ok(false);
    }
    let mut store = KnownFile::default();
    for root in roots {
        let path = Path::new(root);
        if !path.is_absolute() {
            continue;
        }
        let canonical = path
            .canonical()
            .ok()
            .and_then(|p| p.to_str().map(str::to_owned))
            .unwrap_or_else(|| root.to_owned());
        if !store.roots.contains(&canonical) && store.roots.len() < MAX_KNOWN {
            store.roots.push(canonical);
        }
    }
    std::fs::create_dir_all(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    save_versioned(&file, &store)?;
    Ok(true)
}

/// Forgets the folder at canonical `root` (the project's trust was revoked). Nothing is written when it is not known.
pub fn forget(config_dir: &Path, root: &Path) -> AppResult<()> {
    let Some(want) = root.to_str() else {
        return Ok(());
    };
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let file = known_path(config_dir);
    let loaded = load_app_state::<KnownFile>(&file, Source::Config);
    let mut store = loaded.value;
    if !store.roots.iter().any(|r| r == want) || !loaded.writable {
        return Ok(());
    }
    store.roots.retain(|r| r != want);
    save_versioned(&file, &store)
}

/// The folders whose terminals the user started in this session without trusting them ("Start terminals").
#[derive(Debug, Default)]
pub struct TerminalGate {
    started: Mutex<HashSet<PathBuf>>,
}

impl TerminalGate {
    pub fn start(&self, root: &Path) {
        self.lock().insert(root.to_path_buf());
    }

    pub fn started(&self, root: &Path) -> bool {
        self.lock().contains(root)
    }

    pub fn stop(&self, root: &Path) {
        self.lock().remove(root);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashSet<PathBuf>> {
        self.started.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// What `terminal_gate_status` and `terminal_gate_start` answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateStatus {
    /// The terminals may start.
    pub allowed: bool,
    /// The user trusts the project (D-135).
    pub trusted: bool,
}

/// The gate for the project `project` at canonical `root`.
pub fn status_at(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    gate: &TerminalGate,
) -> GateStatus {
    let trusted = crate::project_trust::is_trusted(config_dir, project, root);
    GateStatus {
        allowed: trusted || gate.started(root) || is_known(config_dir, root),
        trusted,
    }
}

/// The refusal of `pty_spawn` behind the gate (the panes never ask for it: they show the question instead).
pub fn check(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    gate: &TerminalGate,
) -> AppResult<()> {
    if status_at(config_dir, project, root, gate).allowed {
        return Ok(());
    }
    Err(AppError::Gated(
        "The terminals of this folder have not been started: Kodare has not opened it before. Trust the project or \
         start them in the terminal pane."
            .into(),
    ))
}

fn canonical_root(registry: &Registry, id: &str) -> AppResult<(PathBuf, uuid::Uuid)> {
    let root = registry.root(id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    Ok((root, registry.project_id(id)?))
}

/// Whether the terminals of the open project `id` may start (T-INV-11).
#[tauri::command(async)]
pub fn terminal_gate_status(
    registry: State<'_, Registry>,
    gate: State<'_, TerminalGate>,
    id: String,
) -> AppResult<GateStatus> {
    let (root, project) = canonical_root(&registry, &id)?;
    Ok(status_at(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
        &gate,
    ))
}

/// "Start terminals": the user's click starts the terminals of the open project `id` for this session, without
/// trusting it (its next open asks again).
#[tauri::command(async)]
pub fn terminal_gate_start(
    registry: State<'_, Registry>,
    gate: State<'_, TerminalGate>,
    id: String,
) -> AppResult<GateStatus> {
    let (root, project) = canonical_root(&registry, &id)?;
    gate.start(&root);
    Ok(status_at(
        crate::paths::config_dir().as_deref(),
        &project,
        &root,
        &gate,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn uuid(n: u128) -> uuid::Uuid {
        uuid::Uuid::from_u128(n)
    }

    #[test]
    fn an_unknown_untrusted_folder_is_gated() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        let gate = TerminalGate::default();
        let root = Path::new("/p/stranger");
        let s = status_at(Some(&cfg), &uuid(1), root, &gate);
        assert_eq!(
            s,
            GateStatus {
                allowed: false,
                trusted: false
            }
        );
        // Its own kind (TASK-000117): the Documents window tells it from other start failures.
        assert_eq!(
            check(Some(&cfg), &uuid(1), root, &gate).unwrap_err().kind(),
            "Gated"
        );
        assert!(check(None, &uuid(1), root, &gate).is_err());
    }

    #[test]
    fn trust_a_known_folder_or_a_start_in_this_session_opens_the_gate() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        let gate = TerminalGate::default();
        let abs = crate::test_abs;
        let (a, b, c) = (&abs("/p/a"), &abs("/p/b"), &abs("/p/c"));
        crate::project_trust::set(&cfg, &uuid(1), a, true).unwrap();
        seed(&cfg, [b.to_str().unwrap()]).unwrap();
        gate.start(c);
        let trusted = status_at(Some(&cfg), &uuid(1), a, &gate);
        assert!(trusted.allowed && trusted.trusted);
        let known = status_at(Some(&cfg), &uuid(2), b, &gate);
        assert!(known.allowed && !known.trusted);
        let started = status_at(Some(&cfg), &uuid(3), c, &gate);
        assert!(started.allowed && !started.trusted);
        // Trust is bound to the UUID too: another project at a trusted root is not let through by it.
        assert!(!status_at(Some(&cfg), &uuid(9), a, &gate).allowed);
        gate.stop(c);
        assert!(!status_at(Some(&cfg), &uuid(3), c, &gate).allowed);
    }

    #[test]
    fn the_migration_seeds_once_also_with_nothing_to_seed() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("kodare");
        assert!(seed(&cfg, std::iter::empty()).unwrap());
        // A later start, whose recent list now holds a folder opened behind the gate, does not seed again.
        assert!(!seed(&cfg, ["/p/later"]).unwrap());
        assert!(!is_known(Some(&cfg), Path::new("/p/later")));
    }

    #[test]
    fn the_migration_keeps_absolute_roots_canonical_and_once() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("cfg");
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        let link = dir.path().join("link");
        kodare_core::platform::os::symlink(&real, &link).unwrap();
        let real_s = real.canonical().unwrap().to_string_lossy().into_owned();
        let link_s = link.to_string_lossy().into_owned();
        let gone = crate::test_abs("/gone/away").to_string_lossy().into_owned();
        seed(
            &cfg,
            [
                link_s.as_str(),
                real_s.as_str(),
                "relative/x",
                gone.as_str(),
            ],
        )
        .unwrap();
        let file: KnownFile =
            serde_json::from_slice(&std::fs::read(known_path(&cfg)).unwrap()).unwrap();
        assert_eq!(file.roots, vec![real_s.clone(), gone]);
        assert!(is_known(Some(&cfg), Path::new(&real_s)));
        assert!(!is_known(None, Path::new(&real_s)));
    }

    #[test]
    fn forget_removes_only_that_folder() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().to_path_buf();
        let abs = crate::test_abs;
        let (a, b) = (abs("/p/a"), abs("/p/b"));
        seed(&cfg, [a.to_str().unwrap(), b.to_str().unwrap()]).unwrap();
        forget(&cfg, &a).unwrap();
        forget(&cfg, &abs("/p/zzz")).unwrap();
        assert!(!is_known(Some(&cfg), &a));
        assert!(is_known(Some(&cfg), &b));
    }

    #[test]
    fn forget_without_a_file_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("missing");
        forget(&cfg, Path::new("/p")).unwrap();
        assert!(!cfg.exists());
    }
}
