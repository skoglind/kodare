//! Drafts of unsaved documents for crash recovery (J12, D-144), opt-in (`documents.keepDrafts`, off by default).
//!
//! While the setting is on, the frontend writes each document with unsaved changes (untitled ones too) here a moment
//! after the last change and when the session ends, and deletes the draft when the document is saved, its changes
//! are discarded, or a close without saving is confirmed. After a crash (or a session end with unsaved work) the next
//! start offers the drafts per project: Restore loads one into its document as unsaved changes, Discard deletes it.
//! Nothing here ever writes a project file.
//!
//! Layout: `<base>/<scope>/<key hash>.json`
//! - `<base>`: `$XDG_STATE_HOME/kodare/drafts` when that is absolute, else `$HOME/.local/state/kodare/drafts`:
//!   Kodare's private local state, outside every project, never synced or published by Kodare. Not
//!   `$XDG_RUNTIME_DIR`: that tmpfs is emptied at logout and reboot, exactly when a draft is needed (D-144).
//! - `<scope>`: the backups' project scope, a hash of the canonical root (stable across sessions and for projects
//!   without `.kodare`, and not taken from the project's own files).
//! - `<key hash>`: the SHA-256 of the document's key (root kind + path, or the untitled title): no name from the
//!   frontend ever becomes a path.
//!
//! Every folder is created 0700 and checked to be a real folder of this user, closed to others (never a link); files
//! are written 0600 through an exclusively created temporary file (O_NOFOLLOW) renamed over the old one, and read with
//! O_NOFOLLOW, only when they are this user's and closed to others. Modes are set explicitly (umask-independent).

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{ErrorKind, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use kodare_core::platform::os::{self, DirBuilderExt, OpenOptionsExt};
use kodare_core::platform::sys;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::fs::guard::RootKind;
use crate::fs::write::ExpectedBaseline;

/// The largest draft text (bytes); a larger document is not kept as a draft.
pub const MAX_TEXT: usize = 10 * 1024 * 1024;
/// At most this many drafts per project.
pub const MAX_PER_SCOPE: usize = 200;
const MAX_KEY: usize = 8192;
const MAX_TITLE: usize = 1024;
const SUFFIX: &str = ".json";

/// What a draft belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftKind {
    File,
    Untitled,
}

/// One document's unsaved text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The document's key within its project (the frontend's; hashed for the file name).
    pub key: String,
    pub kind: DraftKind,
    /// A file draft's wire path, relative to `root`.
    #[serde(default)]
    pub path: Option<String>,
    /// A file draft's root (absent = the project).
    #[serde(default)]
    pub root: Option<RootKind>,
    /// The tab's title ("a.md", "Untitled-2").
    pub title: String,
    pub text: String,
    /// The file as the tab's edits are based on it (null: untitled, or the file was deleted on disk).
    #[serde(default)]
    pub baseline: Option<ExpectedBaseline>,
    /// When the draft was written, milliseconds since the epoch (set by the backend).
    #[serde(default)]
    pub saved_ms: u64,
}

/// Where drafts are kept; tests use their own folder.
#[derive(Debug, Clone)]
pub struct Store {
    base: PathBuf,
}

fn io(what: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("draft {}: {e}", what.display()))
}

fn key_hash(key: &str) -> String {
    Sha256::digest(key.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(unix)]
fn owned_private(meta: &fs::Metadata) -> bool {
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    meta.uid() == uid && meta.mode() & 0o077 == 0
}

/// Windows (TASK-000132): the state folder is in the user's profile, private by its ACL ([`os::private_owner_ok`]).
#[cfg(windows)]
fn owned_private(meta: &fs::Metadata) -> bool {
    os::private_owner_ok(meta) && os::mode_of(meta) & 0o077 == 0
}

/// An existing `dir`: a real folder (not a link) of this user, closed to others.
fn check_private(dir: &Path) -> AppResult<()> {
    let meta = fs::symlink_metadata(dir).map_err(|e| io(dir, e))?;
    if !meta.file_type().is_dir() || !owned_private(&meta) {
        return Err(AppError::Io(format!(
            "the drafts folder {} is not a private folder of this user",
            dir.display()
        )));
    }
    Ok(())
}

/// Creates `dir` 0700 when missing (the mode set explicitly, whatever the umask) and checks it.
fn private_dir(dir: &Path) -> AppResult<()> {
    match DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => os::set_mode(dir, 0o700).map_err(|e| io(dir, e))?,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io(dir, e)),
    }
    check_private(dir)
}

impl Store {
    /// `$XDG_STATE_HOME/kodare/drafts` (absolute only), else `$HOME/.local/state/kodare/drafts`; none without either.
    pub fn system() -> Option<Self> {
        Self::from_env(crate::xdg::base_var("XDG_STATE_HOME"), crate::xdg::home())
    }

    pub fn from_env(state_home: Option<PathBuf>, home: Option<PathBuf>) -> Option<Self> {
        let state = match state_home.filter(|p| p.is_absolute()) {
            Some(p) => p,
            None => home.filter(|p| p.is_absolute())?.join(".local/state"),
        };
        Some(Store {
            base: state.join("kodare").join("drafts"),
        })
    }

    pub fn at(base: PathBuf) -> Self {
        Store { base }
    }

    pub fn base(&self) -> &Path {
        &self.base
    }

    /// The scope's folder after checking the chain; `None` when it does not exist yet.
    fn existing_scope(&self, scope: &str) -> AppResult<Option<PathBuf>> {
        let dir = self.base.join(scope);
        for d in [&self.base, &dir] {
            match fs::symlink_metadata(d) {
                Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
                _ => check_private(d)?,
            }
        }
        Ok(Some(dir))
    }

    /// Writes (or replaces) the draft of `draft.key` in `scope`.
    pub fn write(&self, scope: &str, draft: &Draft) -> AppResult<()> {
        validate(draft)?;
        if let Some(parent) = self.base.parent() {
            // `kodare` under the state folder: created private, like the drafts folder itself.
            if fs::symlink_metadata(parent).is_err() {
                DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(parent)
                    .map_err(|e| io(parent, e))?;
            }
        }
        private_dir(&self.base)?;
        let dir = self.base.join(scope);
        private_dir(&dir)?;
        let name = format!("{}{SUFFIX}", key_hash(&draft.key));
        let target = dir.join(&name);
        if fs::symlink_metadata(&target).is_err() && entries(&dir).len() >= MAX_PER_SCOPE {
            return Err(AppError::Invalid(format!(
                "at most {MAX_PER_SCOPE} drafts are kept per project"
            )));
        }
        let mut stored = draft.clone();
        stored.saved_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let bytes = serde_json::to_vec(&stored).map_err(|e| AppError::Io(e.to_string()))?;
        let tmp = dir.join(format!(".{}.tmp", uuid::Uuid::new_v4().simple()));
        let result = (|| {
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(sys::O_NOFOLLOW)
                .open(&tmp)?;
            os::set_file_mode(&f, 0o600)?;
            f.write_all(&bytes)?;
            f.sync_all()?;
            drop(f);
            // A rename replaces whatever is at the name (a link included) without following it.
            fs::rename(&tmp, &target)
        })();
        if let Err(e) = result {
            let _ = fs::remove_file(&tmp);
            return Err(io(&target, e));
        }
        Ok(())
    }

    /// The drafts of `scope` (oldest first); unreadable or foreign files are skipped.
    pub fn list(&self, scope: &str) -> AppResult<Vec<Draft>> {
        let Some(dir) = self.existing_scope(scope)? else {
            return Ok(Vec::new());
        };
        let mut drafts: Vec<Draft> = entries(&dir)
            .into_iter()
            .filter_map(|name| read_draft(&dir, &name))
            .collect();
        drafts.sort_by(|a, b| a.saved_ms.cmp(&b.saved_ms).then(a.key.cmp(&b.key)));
        Ok(drafts)
    }

    /// Deletes the draft of `key` in `scope` (none: nothing to do).
    pub fn delete(&self, scope: &str, key: &str) -> AppResult<()> {
        let Some(dir) = self.existing_scope(scope)? else {
            return Ok(());
        };
        let path = dir.join(format!("{}{SUFFIX}", key_hash(key)));
        match fs::remove_file(&path) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(io(&path, e)),
            _ => Ok(()),
        }
    }

    /// Deletes every draft of every project (the setting was turned off).
    pub fn clear(&self) -> AppResult<()> {
        match fs::symlink_metadata(&self.base) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            _ => check_private(&self.base)?,
        }
        let scopes = fs::read_dir(&self.base).map_err(|e| io(&self.base, e))?;
        for scope in scopes.flatten() {
            let dir = scope.path();
            // Only real folders; a link is removed as a link, never followed.
            if !scope.file_type().is_ok_and(|t| t.is_dir()) {
                let _ = fs::remove_file(&dir);
                continue;
            }
            if let Ok(read) = fs::read_dir(&dir) {
                for f in read.flatten() {
                    let _ = fs::remove_file(f.path());
                }
            }
            let _ = fs::remove_dir(&dir);
        }
        Ok(())
    }
}

fn validate(draft: &Draft) -> AppResult<()> {
    if draft.key.is_empty() || draft.key.len() > MAX_KEY {
        return Err(AppError::Invalid("not a draft key".into()));
    }
    if draft.title.len() > MAX_TITLE || draft.title.chars().any(char::is_control) {
        return Err(AppError::Invalid("not a document title".into()));
    }
    if draft.text.len() > MAX_TEXT {
        return Err(AppError::TooLarge(format!(
            "{} is too large to keep as a draft",
            draft.title
        )));
    }
    match (draft.kind, &draft.path) {
        (DraftKind::File, Some(path)) => {
            // Only a relative path of plain names (it is opened again through the guarded fs commands).
            let rel = crate::fs::relpath::decode(path)?;
            if path.is_empty()
                || !rel
                    .components()
                    .all(|c| matches!(c, std::path::Component::Normal(_)))
            {
                return Err(AppError::Invalid("not a document path".into()));
            }
        }
        (DraftKind::Untitled, None) => {}
        _ => return Err(AppError::Invalid("a file draft needs a path".into())),
    }
    Ok(())
}

/// The draft file names in `dir` (regular files only).
fn entries(dir: &Path) -> Vec<String> {
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    read.flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| {
            n.strip_suffix(SUFFIX)
                .is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        })
        .collect()
}

/// One draft file: never through a link, only this user's private file, and only when its key hashes to its name.
fn read_draft(dir: &Path, name: &str) -> Option<Draft> {
    let path = dir.join(name);
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(sys::O_NOFOLLOW | sys::O_NONBLOCK)
        .open(&path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !owned_private(&meta) {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_TEXT as u64 * 7 + 64 * 1024)
        .read_to_end(&mut bytes)
        .ok()?;
    let draft: Draft = serde_json::from_slice(&bytes).ok()?;
    (format!("{}{SUFFIX}", key_hash(&draft.key)) == name && validate(&draft).is_ok())
        .then_some(draft)
}

/// The drafts' scope of project `root` (its canonical root).
pub fn scope_of(root: &Path) -> String {
    crate::fs::backup::project_scope(root)
}

fn store() -> AppResult<Store> {
    Store::system()
        .ok_or_else(|| AppError::Unavailable("drafts need XDG_STATE_HOME or HOME to be set".into()))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Io(format!("draft operation failed: {e}")))?
}

/// Writes the draft of one document of project `id` (J12).
#[tauri::command]
pub async fn drafts_write(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    draft: Draft,
) -> AppResult<()> {
    let scope = scope_of(&registry.root(&id)?);
    blocking(move || {
        // The opt-in is checked here too, not only in the window (PR-A-04): a draft timer that fires after the
        // setting was turned off (and every draft deleted) writes nothing.
        if !enabled(crate::paths::config_dir().as_deref()) {
            return Ok(());
        }
        store()?.write(&scope, &draft)
    })
    .await
}

/// Whether the user keeps drafts (`documents.keepDrafts` in the global settings; off when they cannot be read).
pub fn enabled(config_dir: Option<&Path>) -> bool {
    crate::settings::load(config_dir, None)
        .settings
        .documents
        .keep_drafts
}

/// The drafts of project `id`, oldest first.
#[tauri::command]
pub async fn drafts_list(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
) -> AppResult<Vec<Draft>> {
    let scope = scope_of(&registry.root(&id)?);
    blocking(move || store()?.list(&scope)).await
}

/// Deletes the draft of `key` in project `id`.
#[tauri::command]
pub async fn drafts_delete(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    key: String,
) -> AppResult<()> {
    let scope = scope_of(&registry.root(&id)?);
    blocking(move || store()?.delete(&scope, &key)).await
}

/// Deletes every draft (the setting was turned off).
#[tauri::command]
pub async fn drafts_clear() -> AppResult<()> {
    blocking(|| store()?.clear()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(key: &str, text: &str) -> Draft {
        Draft {
            key: key.into(),
            kind: DraftKind::File,
            path: Some("src/a.md".into()),
            root: None,
            title: "a.md".into(),
            text: text.into(),
            baseline: Some(ExpectedBaseline {
                mtime_ns: "1".into(),
                size: 2,
                sha256: "ab".into(),
            }),
            saved_ms: 0,
        }
    }

    fn untitled(title: &str, text: &str) -> Draft {
        Draft {
            key: format!("untitled:{title}"),
            kind: DraftKind::Untitled,
            path: None,
            root: None,
            title: title.into(),
            text: text.into(),
            baseline: None,
            saved_ms: 0,
        }
    }

    fn mode(p: &Path) -> u32 {
        kodare_core::platform::os::mode_of(&fs::symlink_metadata(p).unwrap()) & 0o777
    }

    /// Runs `f` with umask 002 (as on Fedora desktops), then restores the old umask (Windows has none: `f` alone).
    fn with_umask<T>(f: impl FnOnce() -> T) -> T {
        #[cfg(unix)]
        {
            // SAFETY: umask has no preconditions.
            let old = unsafe { libc::umask(0o002) };
            let out = f();
            // SAFETY: as above.
            unsafe { libc::umask(old) };
            out
        }
        #[cfg(windows)]
        f()
    }

    #[test]
    fn writes_private_files_in_private_folders_and_lists_them() {
        let t = tempfile::tempdir().unwrap();
        let s = Store::from_env(Some(t.path().join("state")), None).unwrap();
        assert_eq!(s.base(), t.path().join("state/kodare/drafts"));
        with_umask(|| {
            s.write("p", &draft("file:project:src/a.md", "one"))
                .unwrap();
            s.write("p", &untitled("Untitled-1", "hello")).unwrap();
        });
        assert_eq!(mode(&t.path().join("state/kodare")), 0o700);
        assert_eq!(mode(s.base()), 0o700);
        assert_eq!(mode(&s.base().join("p")), 0o700);
        for f in fs::read_dir(s.base().join("p")).unwrap().flatten() {
            assert_eq!(mode(&f.path()), 0o600);
        }
        let list = s.list("p").unwrap();
        assert_eq!(list.len(), 2);
        assert!(list.iter().all(|d| d.saved_ms > 0));
        let file = list.iter().find(|d| d.kind == DraftKind::File).unwrap();
        assert_eq!(file.text, "one");
        assert_eq!(file.path.as_deref(), Some("src/a.md"));
        assert_eq!(
            list.iter()
                .find(|d| d.kind == DraftKind::Untitled)
                .unwrap()
                .text,
            "hello"
        );
        assert!(s.list("other").unwrap().is_empty());
    }

    #[test]
    fn keys_replace_and_delete_one_draft() {
        let t = tempfile::tempdir().unwrap();
        let s = Store::at(t.path().join("d"));
        s.write("p", &draft("file:project:src/a.md", "one"))
            .unwrap();
        s.write("p", &draft("file:project:src/a.md", "two"))
            .unwrap();
        s.write("p", &draft("file:aiWorkspace:src/a.md", "ai"))
            .unwrap();
        s.write("q", &draft("file:project:src/a.md", "other project"))
            .unwrap();
        let list = s.list("p").unwrap();
        assert_eq!(list.len(), 2);
        assert!(list.iter().any(|d| d.text == "two"));
        s.delete("p", "file:project:src/a.md").unwrap();
        let list = s.list("p").unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].text, "ai");
        // Deleting what is not there is fine; the other project keeps its draft.
        s.delete("p", "file:project:src/a.md").unwrap();
        s.delete("none", "x").unwrap();
        assert_eq!(s.list("q").unwrap().len(), 1);
        s.clear().unwrap();
        assert!(s.list("p").unwrap().is_empty());
        assert!(s.list("q").unwrap().is_empty());
    }

    #[test]
    fn refuses_links_and_folders_open_to_others() {
        let t = tempfile::tempdir().unwrap();
        let elsewhere = t.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        kodare_core::platform::os::symlink(&elsewhere, t.path().join("d")).unwrap();
        let linked = Store::at(t.path().join("d"));
        assert!(linked.write("p", &draft("k", "x")).is_err());
        assert!(linked.list("p").is_err());
        assert!(fs::read_dir(&elsewhere).unwrap().next().is_none());

        let s = Store::at(t.path().join("ok"));
        s.write("p", &draft("k", "x")).unwrap();
        // A draft file replaced by a link to another file is not read through.
        let secret = t.path().join("secret.json");
        fs::write(&secret, serde_json::to_vec(&draft("k", "stolen")).unwrap()).unwrap();
        #[cfg(unix)]
        kodare_core::platform::os::set_mode(&secret, 0o600).unwrap();
        let name = format!("{}{SUFFIX}", key_hash("k"));
        let at = s.base().join("p").join(&name);
        fs::remove_file(&at).unwrap();
        kodare_core::platform::os::symlink(&secret, &at).unwrap();
        assert!(s.list("p").unwrap().is_empty());
        // Writing again replaces the link with a file; the link's target is untouched.
        s.write("p", &draft("k", "mine")).unwrap();
        assert!(!fs::symlink_metadata(&at).unwrap().file_type().is_symlink());
        assert!(fs::read_to_string(&secret).unwrap().contains("stolen"));
        assert_eq!(s.list("p").unwrap()[0].text, "mine");
        // A draft readable by others is not offered; a folder open to others is refused (Unix modes).
        #[cfg(unix)]
        {
            kodare_core::platform::os::set_mode(&at, 0o644).unwrap();
            assert!(s.list("p").unwrap().is_empty());
            kodare_core::platform::os::set_mode(s.base().join("p"), 0o755).unwrap();
            assert!(s.list("p").is_err());
            assert!(s.write("p", &draft("k", "x")).is_err());
        }
    }

    #[test]
    fn a_file_under_another_keys_name_is_not_offered() {
        let t = tempfile::tempdir().unwrap();
        let s = Store::at(t.path().join("d"));
        s.write("p", &draft("a", "x")).unwrap();
        let dir = s.base().join("p");
        fs::rename(
            dir.join(format!("{}{SUFFIX}", key_hash("a"))),
            dir.join(format!("{}{SUFFIX}", key_hash("b"))),
        )
        .unwrap();
        assert!(s.list("p").unwrap().is_empty());
    }

    #[test]
    fn validates_drafts() {
        let t = tempfile::tempdir().unwrap();
        let s = Store::at(t.path().join("d"));
        assert!(s.write("p", &draft("", "x")).is_err());
        let mut no_path = draft("k", "x");
        no_path.path = None;
        assert!(s.write("p", &no_path).is_err());
        let mut bad_path = draft("k", "x");
        bad_path.path = Some("../etc/passwd".into());
        assert!(s.write("p", &bad_path).is_err());
        let big = "x".repeat(MAX_TEXT + 1);
        assert!(matches!(
            s.write("p", &draft("k", &big)),
            Err(AppError::TooLarge(_))
        ));
        let mut title = untitled("Untitled-1", "x");
        title.title = "a\nb".into();
        assert!(s.write("p", &title).is_err());
    }

    #[test]
    fn falls_back_to_home_and_needs_an_absolute_base() {
        let abs = crate::test_abs;
        let s = Store::from_env(Some("rel".into()), Some(abs("/home/u"))).unwrap();
        assert_eq!(s.base(), abs("/home/u/.local/state/kodare/drafts"));
        assert!(Store::from_env(None, Some("rel".into())).is_none());
    }

    // PR-A-04: drafts are written only while the global opt-in is on (off by default and without a config folder).
    #[test]
    fn drafts_are_enabled_only_by_the_global_opt_in() {
        let t = tempfile::tempdir().unwrap();
        assert!(!enabled(None));
        assert!(!enabled(Some(t.path())));
        fs::write(
            t.path().join("settings.json"),
            r#"{ "documents": { "keepDrafts": true } }"#,
        )
        .unwrap();
        assert!(enabled(Some(t.path())));
        fs::write(
            t.path().join("settings.json"),
            r#"{ "documents": { "keepDrafts": false } }"#,
        )
        .unwrap();
        assert!(!enabled(Some(t.path())));
    }
}
