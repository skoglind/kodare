//! The terminal gate for folders Kodare does not know. A terminal runs the user's shell in the
//! project folder, and there a Git-aware prompt, a folder hook (direnv, mise) or Claude Code's
//! project settings can run code from the folder. So `pty_spawn` refuses unless
//! - the user trusts the project, or
//! - the folder was in use when this version first started (`known-folders.json`, seeded once), and
//!   is still the same folder: another one put at its path is asked about, or
//! - the user started the terminals for this session.
//!
//! Only Kodare writes these files; a lost or unusable list is never seeded again, so the folders
//! ask.

use kodare_core::sync::lock;
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned_private, Source, Versioned};
use kodare_core::platform::os::Canonical;

pub const KNOWN_FILE: &str = "known-folders.json";
pub const KNOWN_VERSION: u32 = 1;
/// Written beside the list once it has been seeded: it is never seeded again.
pub const SEEDED_MARKER: &str = "known-folders.seeded";

/// The open projects and the recent ones, with room to spare.
pub const MAX_KNOWN: usize = 256;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownFile {
    pub version: u32,
    #[serde(default)]
    pub roots: Vec<String>,
    /// Each root's folder identity when it was bound; a root without one is not known.
    #[serde(default)]
    pub ids: BTreeMap<String, String>,
    /// Bound once; a folder that appears at a listed path later stays unknown.
    #[serde(default)]
    pub bound: bool,
}

impl Default for KnownFile {
    fn default() -> Self {
        Self {
            version: KNOWN_VERSION,
            roots: Vec::new(),
            ids: BTreeMap::new(),
            bound: false,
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

/// Tells the folder at `root` from one made later at the same path: device, inode and creation time
/// on Unix, the creation time elsewhere. None when it cannot be read.
fn identity(root: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(root)
        .ok()
        .filter(|m| m.is_dir())?;
    let born = meta
        .created()
        .map_or(0, |t| kodare_core::time::nanos(t).max(0));
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!("{}:{}:{born}", meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        (born != 0).then(|| born.to_string())
    }
}

/// Once: every listed folder to what is now at its path. A list from before the identities keeps
/// exactly what it let through, and a folder put at a path later is not known.
pub fn bind_identities(config_dir: &Path) -> AppResult<()> {
    let _guard = lock(&WRITE);
    let file = known_path(config_dir);
    let loaded = load_app_state::<KnownFile>(&file, Source::Config);
    let mut store = loaded.value;
    if store.bound {
        return Ok(());
    }
    store.bound = true;
    for root in store.roots.clone() {
        if store.ids.contains_key(&root) {
            continue;
        }
        if let Some(id) = identity(Path::new(&root)) {
            store.ids.insert(root, id);
        }
    }
    if loaded.writable {
        save_versioned_private(&file, &store)?;
    }
    Ok(())
}

/// Listed, and still the folder that was bound.
pub fn is_known(config_dir: Option<&Path>, root: &Path) -> bool {
    let (Some(dir), Some(want)) = (config_dir, root.to_str()) else {
        return false;
    };
    let store = load_app_state::<KnownFile>(&known_path(dir), Source::Config).value;
    store.roots.iter().any(|r| r == want)
        && store
            .ids
            .get(want)
            .is_some_and(|id| identity(root).as_ref() == Some(id))
}

/// Writes the list with `roots` once, canonical where they still exist, and then the marker. Later
/// starts never seed again, not even when the file is lost: `roots` would by then hold folders
/// opened behind the gate. A list from before the marker gets one. True when it wrote the list.
pub fn seed<'a>(config_dir: &Path, roots: impl IntoIterator<Item = &'a str>) -> AppResult<bool> {
    let _guard = lock(&WRITE);
    let file = known_path(config_dir);
    let marker = config_dir.join(SEEDED_MARKER);
    if std::fs::symlink_metadata(&marker).is_ok() {
        return Ok(false);
    }
    if std::fs::symlink_metadata(&file).is_ok() {
        write_marker(&marker)?;
        return Ok(false);
    }
    let mut store = KnownFile {
        bound: true,
        ..KnownFile::default()
    };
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
            if let Some(id) = identity(Path::new(&canonical)) {
                store.ids.insert(canonical.clone(), id);
            }
            store.roots.push(canonical);
        }
    }
    kodare_core::files::create_private_dir(config_dir)
        .map_err(|e| AppError::io_at(config_dir, e))?;
    save_versioned_private(&file, &store)?;
    write_marker(&marker)?;
    Ok(true)
}

fn write_marker(marker: &Path) -> AppResult<()> {
    std::fs::write(marker, b"").map_err(|e| AppError::io_at(marker, e))
}

/// The project's trust was revoked. Writes nothing when the folder is not known.
pub fn forget(config_dir: &Path, root: &Path) -> AppResult<()> {
    let Some(want) = root.to_str() else {
        return Ok(());
    };
    let _guard = lock(&WRITE);
    let file = known_path(config_dir);
    let loaded = load_app_state::<KnownFile>(&file, Source::Config);
    // A file that cannot be replaced (a newer Kodare's, unreadable) loads as the defaults, so the
    // folder cannot be seen in it: an error, not "nothing is known".
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    let mut store = loaded.value;
    if !store.roots.iter().any(|r| r == want) {
        return Ok(());
    }
    store.roots.retain(|r| r != want);
    store.ids.remove(want);
    save_versioned_private(&file, &store)
}

/// The terminals the user started for this session only.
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
        lock(&self.started)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateStatus {
    /// The terminals may start.
    pub allowed: bool,
    /// The user trusts the project.
    pub trusted: bool,
}

/// `root`: canonical.
pub fn status_at(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    gate: &TerminalGate,
) -> GateStatus {
    let trusted = kodare_core::project_trust::is_trusted(config_dir, project, root);
    GateStatus {
        allowed: trusted || gate.started(root) || is_known(config_dir, root),
        trusted,
    }
}

/// The refusal of `pty_spawn`; the panes show the question instead of asking for it.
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
        // Its own kind: the Documents window tells it from other start failures.
        assert_eq!(
            check(Some(&cfg), &uuid(1), root, &gate).unwrap_err().kind(),
            "Gated"
        );
        assert!(check(None, &uuid(1), root, &gate).is_err());
    }

    #[test]
    fn a_lost_or_unreadable_list_is_not_seeded_again_and_asks() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonical().unwrap();
        let (cfg, a) = (base.join("cfg"), base.join("a"));
        std::fs::create_dir(&a).unwrap();
        let recent = kodare_testkit::test_abs("/p/opened-behind-the-gate");
        assert!(seed(&cfg, [a.to_str().unwrap()]).unwrap());
        assert!(is_known(Some(&cfg), &a));
        // Lost, or unusable and moved aside: the next start must not seed from the recent list
        // again.
        std::fs::remove_file(known_path(&cfg)).unwrap();
        assert!(!seed(&cfg, [recent.to_str().unwrap()]).unwrap());
        assert!(!is_known(Some(&cfg), &recent));
        std::fs::write(known_path(&cfg), b"{ not json").unwrap();
        assert!(!seed(&cfg, [recent.to_str().unwrap()]).unwrap());
        assert!(!is_known(Some(&cfg), &recent));
        assert!(!is_known(Some(&cfg), &a));
    }

    #[test]
    fn a_folder_replaced_at_a_known_path_asks_again() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("cfg");
        let proj = dir.path().join("proj");
        std::fs::create_dir(&proj).unwrap();
        let root = proj.canonical().unwrap();
        seed(&cfg, [root.to_str().unwrap()]).unwrap();
        assert!(is_known(Some(&cfg), &root));
        // Deleted, and another folder put at the same path: a re-clone, a reused temporary folder.
        std::fs::remove_dir(&proj).unwrap();
        assert!(!is_known(Some(&cfg), &root));
        std::fs::create_dir(&proj).unwrap();
        assert!(!is_known(Some(&cfg), &root));
        // A list from before the identities is bound to what is at its paths at the next start, not
        // to later folders.
        let (old, gone) = (dir.path().join("old"), dir.path().join("gone"));
        std::fs::create_dir(&old).unwrap();
        let old = old.canonical().unwrap();
        let file = KnownFile {
            roots: vec![old.to_str().unwrap().into(), gone.to_str().unwrap().into()],
            ..KnownFile::default()
        };
        save_versioned_private(&known_path(&cfg), &file).unwrap();
        assert!(!is_known(Some(&cfg), &old));
        bind_identities(&cfg).unwrap();
        assert!(is_known(Some(&cfg), &old));
        std::fs::create_dir(&gone).unwrap();
        bind_identities(&cfg).unwrap();
        assert!(!is_known(Some(&cfg), &gone));
        std::fs::remove_dir(&old).unwrap();
        std::fs::create_dir(&old).unwrap();
        assert!(!is_known(Some(&cfg), &old));
    }
}
