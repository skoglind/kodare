//! Drafts of unsaved documents, back at the next start (`documents.keepDrafts`, on unless turned
//! off). Nothing here writes a project file.
//! `$XDG_STATE_HOME/kodare/drafts/<scope>/<hash of the document's key>.json`, else under
//! `$HOME/.local/state`. Not `$XDG_RUNTIME_DIR`, which is emptied at logout and reboot, exactly
//! when a draft is needed. The scope is the backups' (a hash of the canonical root), so no name
//! from the page or the project becomes a path. Beside the drafts lies whose they are ([`Owner`]):
//! they follow a project whose folder is moved or renamed, but never go to a copy of it.
//! Folders are 0700, files 0600, and both are used only when they are this user's, closed to others
//! and no links.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use kodare_core::files::{self, OTHERS};
use kodare_core::hex::sha256_hex;
use serde::{Deserialize, Serialize};

use crate::documents_window::DOCUMENTS_WINDOW;
use crate::error::{AppError, AppResult};
use crate::fs::guard::RootKind;
use crate::fs::write::ExpectedBaseline;
use crate::inbox::INBOX_WINDOW;
use crate::private_folder::PrivateFolders;
use crate::proc::blocking_result;
use crate::tasks_window::TASKS_WINDOW;
use crate::window::MAIN_WINDOW;

/// In bytes; a larger document is not kept.
pub const MAX_TEXT: usize = 10 * 1024 * 1024;
pub const MAX_PER_SCOPE: usize = 200;
const MAX_KEY: usize = 8192;
const MAX_TITLE: usize = 1024;
const SUFFIX: &str = ".json";
/// [`Owner`], in each scope.
const OWNER: &str = "project.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftKind {
    File,
    Untitled,
    /// A half-written answer, task or comment: `text` is the page's own JSON.
    Form,
}

/// One document's unsaved text, or one form's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The page's name for the document within its project.
    pub key: String,
    pub kind: DraftKind,
    /// A file draft's wire path, relative to `root`.
    #[serde(default)]
    pub path: Option<String>,
    /// A file draft's; absent: the project.
    #[serde(default)]
    pub root: Option<RootKind>,
    /// The tab's ("a.md", "Untitled-2").
    pub title: String,
    pub text: String,
    /// The file the edits are based on; null: untitled, or deleted on disk.
    #[serde(default)]
    pub baseline: Option<ExpectedBaseline>,
    /// Milliseconds since the epoch; set by the backend.
    #[serde(default)]
    pub saved_ms: u64,
}

/// Tests use a folder of their own.
#[derive(Debug, Clone)]
pub struct Store {
    base: PathBuf,
}

/// Whose drafts a scope holds: written beside them, as the scope's name does not say it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Owner {
    /// The UUID in `project.json`, which moves with the folder and which a copy of it shares.
    pub id: uuid::Uuid,
    /// Canonical.
    pub root: PathBuf,
}

fn io(what: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("draft {}: {e}", what.display()))
}

/// Of the draft of `key`.
fn file_name(key: &str) -> String {
    format!("{}{SUFFIX}", sha256_hex(key.as_bytes()))
}

const PRIVATE: PrivateFolders = PrivateFolders {
    noun: "draft",
    folder: "the drafts folder",
    consequence: "",
};

fn check_private(dir: &Path) -> AppResult<()> {
    PRIVATE.check(dir)
}

fn private_dir(dir: &Path) -> AppResult<()> {
    PRIVATE.create(dir)
}

impl Store {
    /// None without a state or home folder.
    pub fn system() -> Option<Self> {
        Some(Self::at(crate::xdg::state_dir()?.join("drafts")))
    }

    pub fn at(base: PathBuf) -> Self {
        Store { base }
    }

    pub fn base(&self) -> &Path {
        &self.base
    }

    /// After checking the chain; None when it does not exist yet.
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

    pub fn write(&self, scope: &str, draft: &Draft) -> AppResult<()> {
        validate(draft)?;
        if let Some(parent) = self.base.parent() {
            // Created private, like the drafts folder itself.
            files::create_private_dir(parent).map_err(|e| io(parent, e))?;
        }
        private_dir(&self.base)?;
        let dir = self.base.join(scope);
        private_dir(&dir)?;
        let name = file_name(&draft.key);
        let target = dir.join(&name);
        if fs::symlink_metadata(&target).is_err() && entries(&dir).len() >= MAX_PER_SCOPE {
            return Err(AppError::Invalid(format!(
                "at most {MAX_PER_SCOPE} drafts are kept per project"
            )));
        }
        let mut stored = draft.clone();
        stored.saved_ms = kodare_core::time::now_ms().unsigned_abs();
        let bytes = serde_json::to_vec(&stored).map_err(|e| AppError::Io(e.to_string()))?;
        kodare_core::persist::atomic_write_owner_only(&target, &bytes)
    }

    /// What a crash left between a write and its rename: [`kodare_core::persist`]'s temporary files
    /// older than `older_than`, in real folders only.
    pub fn remove_stale_temps(&self, older_than: std::time::Duration) {
        let Ok(read) = fs::read_dir(&self.base) else {
            return;
        };
        for e in read
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        {
            kodare_core::persist::remove_stale_temps(&e.path(), older_than);
        }
    }

    /// Oldest first; unreadable or foreign files are skipped.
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

    pub fn write_of(&self, owner: &Owner, draft: &Draft) -> AppResult<()> {
        let scope = scope_of(&owner.root);
        self.write(&scope, draft)?;
        self.note_owner(&self.base.join(scope), owner);
        Ok(())
    }

    /// With the drafts of the same project in a folder that is gone: it was moved or renamed.
    /// `open`: the roots open now, whose drafts stay theirs.
    pub fn list_of(&self, owner: &Owner, open: &[PathBuf]) -> AppResult<Vec<Draft>> {
        let scope = scope_of(&owner.root);
        if let Err(e) = self.take_over(owner, open) {
            crate::diag_warn!(
                "drafts",
                "kodare: could not look for the drafts of a moved project: {e}"
            );
        }
        let drafts = self.list(&scope)?;
        if !drafts.is_empty() {
            // Those of an earlier Kodare have none.
            self.note_owner(&self.base.join(scope), owner);
        }
        Ok(drafts)
    }

    /// A failure is only logged: the drafts themselves are kept.
    fn note_owner(&self, dir: &Path, owner: &Owner) {
        if read_owner(dir).as_ref() == Some(owner) {
            return;
        }
        let written = serde_json::to_vec(owner)
            .map_err(|e| AppError::Io(e.to_string()))
            .and_then(|b| kodare_core::persist::atomic_write_owner_only(&dir.join(OWNER), &b));
        if let Err(e) = written {
            crate::diag_warn!(
                "drafts",
                "kodare: could not note whose drafts {} holds: {e}",
                dir.display()
            );
        }
    }

    fn take_over(&self, owner: &Owner, open: &[PathBuf]) -> AppResult<()> {
        let own = scope_of(&owner.root);
        match fs::symlink_metadata(&self.base) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            _ => check_private(&self.base)?,
        }
        let scopes = fs::read_dir(&self.base).map_err(|e| io(&self.base, e))?;
        let moved: Vec<PathBuf> = scopes
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|scope| *scope != own)
            .filter_map(|scope| {
                let dir = self.existing_scope(&scope).ok()??;
                let was = read_owner(&dir)?;
                let theirs = was.id == owner.id && scope_of(&was.root) == scope;
                (theirs && !open.contains(&was.root) && moved_to(&was.root, &owner.root))
                    .then_some(dir)
            })
            .collect();
        if moved.is_empty() {
            return Ok(());
        }
        let mut drafts: Vec<(u64, PathBuf, String)> = Vec::new();
        for dir in &moved {
            for name in entries(dir) {
                if let Some(d) = read_draft(dir, &name) {
                    drafts.push((d.saved_ms, dir.clone(), name));
                }
            }
        }
        // The newest of one document first: the others find its place taken.
        drafts.sort_by_key(|(saved_ms, ..)| std::cmp::Reverse(*saved_ms));
        let to = self.base.join(&own);
        if !drafts.is_empty() {
            private_dir(&to)?;
        }
        let room = MAX_PER_SCOPE.saturating_sub(entries(&to).len());
        for (_, dir, name) in drafts.into_iter().take(room) {
            let from = dir.join(&name);
            // Never over a draft that is there, which a rename would replace.
            match fs::hard_link(&from, to.join(&name)) {
                Ok(()) => fs::remove_file(&from).map_err(|e| io(&from, e))?,
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(e) => return Err(io(&from, e)),
            }
        }
        for dir in moved.iter().filter(|d| entries(d).is_empty()) {
            let _ = fs::remove_file(dir.join(OWNER));
            let _ = fs::remove_dir(dir);
        }
        Ok(())
    }

    /// None there: nothing to do.
    pub fn delete(&self, scope: &str, key: &str) -> AppResult<()> {
        let Some(dir) = self.existing_scope(scope)? else {
            return Ok(());
        };
        let path = dir.join(file_name(key));
        match fs::remove_file(&path) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(io(&path, e)),
            _ => Ok(()),
        }
    }

    /// Every project's: the setting was turned off.
    pub fn clear(&self) -> AppResult<()> {
        match fs::symlink_metadata(&self.base) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            _ => check_private(&self.base)?,
        }
        let scopes = fs::read_dir(&self.base).map_err(|e| io(&self.base, e))?;
        for scope in scopes.flatten() {
            let dir = scope.path();
            // A link is removed as a link, never followed.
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
            // Only a relative path of plain names; it is opened again through the guarded fs
            // commands.
            let rel = crate::fs::relpath::decode(path)?;
            if path.is_empty()
                || !rel
                    .components()
                    .all(|c| matches!(c, std::path::Component::Normal(_)))
            {
                return Err(AppError::Invalid("not a document path".into()));
            }
        }
        (DraftKind::Untitled | DraftKind::Form, None) => {}
        _ => return Err(AppError::Invalid("a file draft needs a path".into())),
    }
    Ok(())
}

/// Regular files only.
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

fn read_owner(dir: &Path) -> Option<Owner> {
    let bytes = files::read_own(&dir.join(OWNER), OTHERS, 64 * 1024).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// The canonical root `was` is `now`: it is not there any more, or a link to `now` took its place.
/// Not when it only cannot be looked at.
fn moved_to(was: &Path, now: &Path) -> bool {
    match fs::symlink_metadata(was) {
        Err(e) => e.kind() == ErrorKind::NotFound,
        Ok(_) => kodare_core::platform::os::canonicalize(was).is_ok_and(|at| at == now),
    }
}

/// Never through a link, only this user's private file, and only when its key hashes to its name.
fn read_draft(dir: &Path, name: &str) -> Option<Draft> {
    let path = dir.join(name);
    let bytes = files::read_own(&path, OTHERS, MAX_TEXT as u64 * 7 + 64 * 1024).ok()?;
    let draft: Draft = serde_json::from_slice(&bytes).ok()?;
    (file_name(&draft.key) == name && validate(&draft).is_ok()).then_some(draft)
}

/// Of the project's canonical root.
pub fn scope_of(root: &Path) -> String {
    crate::fs::backup::project_scope(root)
}

fn store() -> AppResult<Store> {
    Store::system()
        .ok_or_else(|| AppError::Unavailable("drafts need XDG_STATE_HOME or HOME to be set".into()))
}

fn owner_of(registry: &crate::project::registry::Registry, id: &str) -> AppResult<Owner> {
    Ok(Owner {
        id: registry.project_id(id)?,
        root: registry.root(id)?,
    })
}

/// Whether the page in `window` may write or delete the draft `key`; `kind` when it writes. The main window puts what it
/// finds into its own tabs and forms, so the others reach only what their page made: under `window-<a UUID of the
/// page's>-`, and from those that edit no files only what is half-written in their forms.
fn may_touch(window: &str, key: &str, kind: Option<DraftKind>) -> AppResult<()> {
    let own = || {
        let (page, name) = key.strip_prefix("window-")?.split_at_checked(36)?;
        uuid::Uuid::try_parse(page).ok()?;
        name.strip_prefix('-')
    };
    let may = match window {
        MAIN_WINDOW => true,
        DOCUMENTS_WINDOW => own().is_some(),
        INBOX_WINDOW | TASKS_WINDOW => {
            own() == Some("forms") && kind.is_none_or(|k| k == DraftKind::Form)
        }
        _ => false,
    };
    may.then_some(())
        .ok_or_else(|| AppError::Invalid("not a draft of this window's".into()))
}

/// Of one document of project `id`.
#[tauri::command]
pub async fn drafts_write(
    webview: tauri::Webview,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    draft: Draft,
) -> AppResult<()> {
    may_touch(webview.label(), &draft.key, Some(draft.kind))?;
    let owner = owner_of(&registry, &id)?;
    blocking_result(move || {
        let config = crate::paths::config_dir();
        write_if_kept(config.as_deref(), &store()?, &owner, &draft)
    })
    .await
}

/// Also when a timer fires after the setting was turned off and every draft deleted: nothing then.
fn write_if_kept(
    config_dir: Option<&Path>,
    store: &Store,
    owner: &Owner,
    draft: &Draft,
) -> AppResult<()> {
    if !enabled(config_dir) {
        return Ok(());
    }
    store.write_of(owner, draft)
}

/// `documents.keepDrafts` in the global settings; off when they exist and cannot be read.
pub fn enabled(config_dir: Option<&Path>) -> bool {
    crate::settings::load(config_dir, None)
        .settings
        .documents
        .keep_drafts
}

/// Oldest first, without those that a page of another window still writes. A project whose folder was
/// moved gets its drafts from there.
#[tauri::command]
pub async fn drafts_list(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    documents_window: tauri::State<'_, crate::documents_window::DocumentsWindowHub>,
    window_forms: tauri::State<'_, crate::window_forms::WindowForms>,
    id: String,
) -> AppResult<Vec<Draft>> {
    let owner = owner_of(&registry, &id)?;
    let open: Vec<PathBuf> = registry.roots().into_iter().map(|(_, root)| root).collect();
    let mut drafts = blocking_result(move || store()?.list_of(&owner, &open)).await?;
    let mut held = documents_window.held_drafts(&id);
    held.extend(window_forms.held(&id));
    drafts.retain(|d| !held.contains(&d.key));
    Ok(drafts)
}

#[tauri::command]
pub async fn drafts_delete(
    webview: tauri::Webview,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    key: String,
) -> AppResult<()> {
    may_touch(webview.label(), &key, None)?;
    let scope = scope_of(&registry.root(&id)?);
    blocking_result(move || store()?.delete(&scope, &key)).await
}

/// The setting was turned off.
#[tauri::command]
pub async fn drafts_clear() -> AppResult<()> {
    blocking_result(|| store()?.clear()).await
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

    #[test]
    fn writes_private_files_in_private_folders_and_lists_them() {
        let t = tempfile::tempdir().unwrap();
        let s = Store::at(t.path().join("state/kodare/drafts"));
        s.write("p", &draft("file:project:src/a.md", "one"))
            .unwrap();
        s.write("p", &untitled("Untitled-1", "hello")).unwrap();
        assert_eq!(mode(&t.path().join("state/kodare")), 0o700);
        assert_eq!(mode(s.base()), 0o700);
        assert_eq!(mode(&s.base().join("p")), 0o700);
        for f in fs::read_dir(s.base().join("p")).unwrap().flatten() {
            assert_eq!(mode(&f.path()), 0o600);
        }
        let list = s.list("p").unwrap();
        assert_eq!(list.len(), 2);
        assert!(list.iter().all(|d| d.saved_ms > 0));
    }

    struct Moving {
        _dir: tempfile::TempDir,
        store: Store,
        a: Owner,
        b: Owner,
    }

    /// Two folders of one project, with drafts of the first.
    fn moving() -> Moving {
        let dir = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4();
        let folder = |name: &str| {
            let root = dir.path().join(name);
            fs::create_dir(&root).unwrap();
            Owner { id, root }
        };
        let (a, b) = (folder("a"), folder("b"));
        let store = Store::at(dir.path().join("drafts"));
        store.write_of(&a, &draft("k", "from a")).unwrap();
        store
            .write_of(&a, &untitled("Untitled-1", "fresh"))
            .unwrap();
        Moving {
            _dir: dir,
            store,
            a,
            b,
        }
    }

    fn texts(drafts: &[Draft]) -> Vec<&str> {
        let mut texts: Vec<&str> = drafts.iter().map(|d| d.text.as_str()).collect();
        texts.sort_unstable();
        texts
    }

    #[test]
    fn drafts_follow_a_project_whose_folder_was_moved() {
        let m = moving();
        fs::remove_dir(&m.a.root).unwrap();
        let list = m.store.list_of(&m.b, &[]).unwrap();
        assert_eq!(texts(&list), ["fresh", "from a"]);
    }

    #[test]
    fn drafts_follow_a_folder_that_left_a_link_behind() {
        let m = moving();
        let b = Owner {
            root: kodare_core::platform::os::canonicalize(&m.b.root).unwrap(),
            ..m.b.clone()
        };
        fs::remove_dir(&m.a.root).unwrap();
        kodare_core::platform::os::symlink(&b.root, &m.a.root).unwrap();
        assert_eq!(m.store.list_of(&b, &[]).unwrap().len(), 2);
    }

    #[test]
    fn a_copy_of_a_project_gets_none_of_the_originals_drafts() {
        let m = moving();
        assert!(m.store.list_of(&m.b, &[]).unwrap().is_empty());
        assert_eq!(m.store.list_of(&m.a, &[]).unwrap().len(), 2);
        // Nor does another project once the folder is gone.
        fs::remove_dir(&m.a.root).unwrap();
        let other = Owner {
            id: uuid::Uuid::new_v4(),
            ..m.b.clone()
        };
        assert!(m.store.list_of(&other, &[]).unwrap().is_empty());
        // Nor while the moved project is still open under its old path.
        let open = [m.a.root.clone(), m.b.root.clone()];
        assert!(m.store.list_of(&m.b, &open).unwrap().is_empty());
        assert_eq!(m.store.list_of(&m.b, &open[1..]).unwrap().len(), 2);
    }

    #[test]
    fn a_draft_the_new_folder_has_is_never_written_over() {
        let m = moving();
        m.store.write_of(&m.b, &draft("k", "from b")).unwrap();
        fs::remove_dir(&m.a.root).unwrap();
        let list = m.store.list_of(&m.b, &[]).unwrap();
        assert_eq!(texts(&list), ["fresh", "from b"]);
        // The other text stays on disk, and comes once this one is dealt with.
        m.store.delete(&scope_of(&m.b.root), "k").unwrap();
        let list = m.store.list_of(&m.b, &[]).unwrap();
        assert_eq!(texts(&list), ["fresh", "from a"]);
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
        // A link to another file is not read through.
        let secret = t.path().join("secret.json");
        fs::write(&secret, serde_json::to_vec(&draft("k", "stolen")).unwrap()).unwrap();
        #[cfg(unix)]
        kodare_core::platform::os::set_mode(&secret, 0o600).unwrap();
        let name = file_name("k");
        let at = s.base().join("p").join(&name);
        fs::remove_file(&at).unwrap();
        kodare_core::platform::os::symlink(&secret, &at).unwrap();
        assert!(s.list("p").unwrap().is_empty());
        // Replaces the link; its target is untouched.
        s.write("p", &draft("k", "mine")).unwrap();
        assert!(!fs::symlink_metadata(&at).unwrap().file_type().is_symlink());
        assert!(fs::read_to_string(&secret).unwrap().contains("stolen"));
        assert_eq!(s.list("p").unwrap()[0].text, "mine");
        // One readable by others is not offered; a folder open to others is refused.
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
    fn a_window_reaches_only_its_own_drafts() {
        let page = "window-0b7f3c1e-1111-4222-8333-444455556666";
        let (forms, file) = (format!("{page}-forms"), format!("{page}-file:project:a.md"));
        let own = [
            (MAIN_WINDOW, "file:project:a.md", DraftKind::File),
            (MAIN_WINDOW, &forms, DraftKind::Form),
            (DOCUMENTS_WINDOW, &file, DraftKind::File),
            (INBOX_WINDOW, &forms, DraftKind::Form),
            (TASKS_WINDOW, &forms, DraftKind::Form),
        ];
        for (window, key, kind) in own {
            assert!(may_touch(window, key, Some(kind)).is_ok(), "{window} {key}");
            assert!(may_touch(window, key, None).is_ok(), "{window} {key}");
        }
        for window in [INBOX_WINDOW, TASKS_WINDOW] {
            assert!(may_touch(window, &forms, Some(DraftKind::File)).is_err());
            assert!(may_touch(window, &forms, Some(DraftKind::Untitled)).is_err());
            assert!(may_touch(window, &file, None).is_err());
        }
        let others = [
            "forms",
            "file:project:a.md",
            "window-forms",
            "window-1-forms",
            "",
        ];
        let near = [
            page.to_owned(),
            format!("{page}forms"),
            format!("x{forms}"),
            "window-0b7f3c1e-1111-4222-8333-44445555666\u{e5}-forms".into(),
        ];
        for key in others.into_iter().chain(near.iter().map(String::as_str)) {
            for window in [DOCUMENTS_WINDOW, INBOX_WINDOW, TASKS_WINDOW] {
                assert!(may_touch(window, key, None).is_err(), "{window} {key}");
                assert!(may_touch(window, key, Some(DraftKind::Form)).is_err());
            }
        }
        assert!(may_touch("another", &forms, None).is_err());
    }

    #[test]
    fn drafts_are_kept_unless_the_global_settings_turn_them_off_or_cannot_be_read() {
        assert!(enabled(None));
        for (settings, kept) in [
            (None, true),
            (Some(r#"{ "documents": {} }"#), true),
            (Some(r#"{ "documents": { "keepDrafts": true } }"#), true),
            (Some(r#"{ "documents": { "keepDrafts": false } }"#), false),
            (Some(r#"{ "documents": { "keepDrafts": "no" } }"#), false),
            (Some(r#"{ "documents": false }"#), false),
            (Some(r#"{ "documents": { "keepDrafts": fal"#), false),
        ] {
            let t = tempfile::tempdir().unwrap();
            if let Some(text) = settings {
                fs::write(t.path().join("settings.json"), text).unwrap();
            }
            let store = Store::at(t.path().join("drafts"));
            let owner = Owner {
                id: uuid::Uuid::nil(),
                root: "/p".into(),
            };
            write_if_kept(Some(t.path()), &store, &owner, &draft("file:a", "x")).unwrap();
            let found = store.list(&scope_of(&owner.root)).unwrap().len();
            assert_eq!(found, usize::from(kept), "{settings:?}");
        }
    }

    #[test]
    fn over_the_limit_a_new_draft_is_refused_and_a_kept_one_still_written() {
        let t = tempfile::tempdir().unwrap();
        let s = Store::at(t.path().join("drafts"));
        s.write("p", &draft("file:0", "old")).unwrap();
        for i in 1..MAX_PER_SCOPE {
            let name = file_name(&format!("file:{i}"));
            fs::write(s.base().join("p").join(name), "").unwrap();
        }
        assert!(s.write("p", &draft("file:new", "x")).is_err());
        s.write("p", &draft("file:0", "new")).unwrap();
        assert_eq!(s.list("p").unwrap()[0].text, "new");
        s.write("other", &draft("file:new", "x")).unwrap();
    }
}
