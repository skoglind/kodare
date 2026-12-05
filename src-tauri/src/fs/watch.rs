//! Targeted, non-recursive watching (ADR-0005, T-M4-02, D-051; REQ-SYNC-01, REQ-EXP-03, REQ-PER-05).
//!
//! The frontend sends each project's complete watch set: the expanded Explorer directories and the open documents.
//! The backend watches those directories and each document's parent directory (an atomic rename-save replaces the
//! file, so the file itself cannot be watched) — for a document reached through a link, also the directory of the
//! link's target — plus the project's `.kodare/` (its `settings.json` and the shared `config.json`) and the global settings directory. Events are
//! collected for ~150 ms and sent over one `Channel` (`watch_listen`, no event permission) as root-relative wire paths
//! per project, named the way the frontend asked for them (a directory reached through an in-root link is reported
//! under the link's path).
//!
//! A project's AI workspace outside its root has a watch set of its own (`root: "aiWorkspace"`, D-114, T-M5-02): its
//! changes are reported with that root, relative to the AI workspace; it gets no `.kodare/` or Git watches.
//!
//! Only changes count (F-T-M4-02-01): reads, listings and opens are not reported — Kodare's own listings read the
//! settings files, which would otherwise loop. A watched directory that is deleted or moved away stops being watched
//! (its old path is not reported for its new location) and is watched again when it reappears (F-T-M4-02-02, -03).
//! Each open project's AI workspace `decisions/` folder is watched by the backend itself (T-DEC-06, REQ-DEC-10): a
//! permanent entry beside the frontend's sets, which a set update or a page reload never drops — the AI workspace
//! folder (for the `decisions` entry appearing, going or being replaced) and the folder itself, at its target when it
//! is a link inside the AI workspace. Its changes are reported like any other (under the project's root, or
//! `root: "aiWorkspace"` outside it) and handed to a backend hook ([`WatchCore::on_decisions`]). Where the folder is
//! is asked again when the project's or global settings change, events were lost, or the frontend asks for the AI
//! workspace's status ([`Watches::sync_decisions`]). Its `tasks/` folder (T-TASK-c) is watched the same way, beside
//! it: the same machinery keyed by the folder's name ([`WatchCore::hold_folder`], [`WatchCore::on_folder`]).
//!
//! A lost event queue, a watcher error or a storm of more than [`MAX_BATCH`] paths sets `rescan` instead
//! (F-T-M4-02-04, -10): the frontend then re-lists and re-checks everything it shows.
//!
//! Windows (TASK-000132): `ReadDirectoryChangesW` watches a folder through a handle, which follows the folder when it
//! is moved away, and says nothing of the move to that watch. Each watched folder's identity (volume and file ID) is
//! kept from when its watch began; an event from a folder that no longer has it at its path drops the watch (as a
//! deletion or move does on Linux) and is not reported, so nothing from the folder's new place outside the project
//! is. A folder's own "modified" event (its last-write time, which changes with its contents) is not a change of its
//! parent's listing and is not reported either: its contents are reported by its own watch.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::event::{AccessKind, AccessMode, ModifyKind, RenameMode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::ipc::Channel;

use crate::error::{AppError, AppResult};
use crate::fs::guard::{self, Access, RootKind};
use crate::fs::relpath;
use crate::project::registry::{Registry, KODARE_DIR};
use kodare_core::platform::os::Canonical;

/// How long events are collected before they are sent.
pub const DEBOUNCE: Duration = Duration::from_millis(150);
/// Paths in one batch above which the batch becomes a `rescan`.
pub const MAX_BATCH: usize = 2_000;

/// Changed paths of one project (root-relative wire paths: the entries themselves).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectChanges {
    pub id: String,
    /// The root the paths are relative to; absent for the project's own (T-M5-02).
    #[serde(skip_serializing_if = "RootKind::is_project")]
    pub root: RootKind,
    pub paths: Vec<String>,
}

/// One batch of changes.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchBatch {
    pub projects: Vec<ProjectChanges>,
    /// The global settings file changed.
    pub global_settings: bool,
    /// Events were lost (queue overflow, watcher error) or too many to list: re-list and re-check everything.
    pub rescan: bool,
}

/// One project's wish: directories to watch, each with the wire paths the frontend knows it by (more than one when
/// reached through links), and files reached through a link (the target → the wire paths of the link).
#[derive(Debug, Default, Clone)]
pub struct WatchSet {
    pub dirs: HashMap<PathBuf, Vec<String>>,
    pub link_targets: HashMap<PathBuf, Vec<String>>,
    /// Directories watched only for the Git source (`.git`, `.git/refs/heads`): there, only state entries count.
    /// One the frontend asked for too (an expanded `.git`) reports everything (F-M9-R-08).
    pub git_only: HashSet<PathBuf>,
}

type Sink = Box<dyn Fn(WatchBatch) + Send + Sync>;

struct ProjectWatch {
    root: PathBuf,
    set: WatchSet,
    /// The directories this project holds a count on (only those watched successfully, F-T-M4-02-06).
    held: HashSet<PathBuf>,
}

/// A watch set's key: the project and which of its roots.
type Key = (String, RootKind);

/// The AI workspace's decisions folder (REQ-DEC-01).
pub const DECISIONS_DIR: &str = "decisions";
/// The AI workspace's tasks folder (T-TASK-c, D-200).
pub const TASKS_DIR: &str = kodare_core::tasks::model::TASKS_DIR;

/// A backend-owned folder watch's key: the project and the folder's name in its AI workspace ([`DECISIONS_DIR`],
/// [`TASKS_DIR`]).
type FolderKey = (String, &'static str);

fn key(id: &str, folder: &'static str) -> FolderKey {
    (id.to_owned(), folder)
}

/// Where a project's decisions folder is looked for: in the AI workspace at `aiws` (relative, empty for the root
/// itself) under the guard root `root` of kind `kind` — the fields of [`crate::aiws::context::Base`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecisionsPlace {
    pub kind: RootKind,
    pub root: PathBuf,
    pub aiws: PathBuf,
}

impl From<&crate::aiws::context::Base> for DecisionsPlace {
    fn from(base: &crate::aiws::context::Base) -> Self {
        Self {
            kind: base.kind,
            root: base.root.clone(),
            aiws: base.rel.clone(),
        }
    }
}

/// What changed in a project's decisions folder, for the backend's own consumer ([`WatchCore::on_decisions`],
/// T-M6-06).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DecisionsChange {
    /// Entries of the folder that changed (wire-encoded names, sorted).
    pub names: Vec<String>,
    /// The folder itself appeared, went away, was replaced or moved to another AI workspace: list it again (entries
    /// written before its watch began are not reported one by one).
    pub folder: bool,
    /// Events were lost: list it again.
    pub rescan: bool,
}

/// Answers where a project's decisions folder is now (None: its AI workspace cannot be read). Called again when the
/// project's or the global settings change, events were lost, or the folder's entry changed.
pub type DecisionsResolver = Arc<dyn Fn() -> Option<DecisionsPlace> + Send + Sync>;
/// Hears a project's decisions changes; called on the watcher's thread after the batch was sent (keep it short).
pub type DecisionsHook = Arc<dyn Fn(&DecisionsChange) + Send + Sync>;

/// A located decisions folder.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Located {
    kind: RootKind,
    /// The AI workspace folder (canonical): watched for the `decisions` entry itself.
    parent: PathBuf,
    /// `<parent>/decisions`.
    entry: PathBuf,
    /// The folder watched: the entry's canonical target when it is a folder inside the AI workspace.
    folder: Option<PathBuf>,
    /// The folder's wire path under the root (the name the frontend knows, a link's own name).
    wire: String,
}

/// The backend's own watch on a project's decisions folder (T-DEC-06): the AI workspace folder and the decisions
/// folder, at most two directories, independent of the frontend's sets.
struct DecisionsWatch {
    resolve: DecisionsResolver,
    located: Option<Located>,
    /// The directories counted for it.
    held: Vec<PathBuf>,
}

#[derive(Default)]
struct Inner {
    projects: HashMap<Key, ProjectWatch>,
    /// Per project id and folder, the backend-owned decisions (T-DEC-06) and tasks (T-TASK-c) watches.
    decisions: HashMap<FolderKey, DecisionsWatch>,
    decision_hooks: HashMap<FolderKey, DecisionsHook>,
    /// Directories → how many watch sets use them (nested projects may share one).
    counts: HashMap<PathBuf, usize>,
    /// Counted directories whose watch the kernel dropped (deleted, moved away), watched again when they reappear.
    dead: HashSet<PathBuf>,
    /// Windows: each watched directory's identity when its watch began (see the module's description).
    #[cfg(windows)]
    ids: HashMap<PathBuf, (u64, u64)>,
    global_dir: Option<PathBuf>,
    /// The global settings file's target when it is a link (a dotfiles repository): its folder is watched too, and
    /// changes to it count as global settings changes (F-T-M4-05-02).
    global_target: Option<PathBuf>,
}

/// The watching core, without Tauri (tested on its own).
pub struct WatchCore {
    inner: Arc<Mutex<Inner>>,
    watcher: Arc<Mutex<RecommendedWatcher>>,
}

enum Signal {
    Event(notify::Event),
    Lost,
}

impl WatchCore {
    /// Starts the watcher; batches go to `sink` from a background thread.
    pub fn new(sink: impl Fn(WatchBatch) + Send + Sync + 'static) -> notify::Result<Self> {
        let inner = Arc::new(Mutex::new(Inner::default()));
        let (tx, rx) = mpsc::channel::<Signal>();
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let _ = tx.send(match event {
                Ok(e) => Signal::Event(e),
                Err(_) => Signal::Lost,
            });
        })?;
        let watcher = Arc::new(Mutex::new(watcher));
        // The collector holds the watcher weakly: the watcher's callback holds the channel's sender, so a strong
        // reference here would keep both alive forever and leak the inotify instance when this core is dropped
        // (T-INV-87). Dropping the core drops the watcher, the sender, and so ends the thread.
        let (collector, rewatch) = (Arc::clone(&inner), Arc::downgrade(&watcher));
        let sink: Sink = Box::new(sink);
        std::thread::Builder::new()
            .name("kodare-watch".into())
            .spawn(move || collect(&collector, &rewatch, &rx, &sink))
            .map_err(notify::Error::io)?;
        Ok(Self { inner, watcher })
    }

    /// Replaces project `id`'s watch set (absolute canonical directories inside `root`); `.kodare/` is added. Returns
    /// how many directories could not be watched (an inotify limit, a directory gone meanwhile).
    pub fn set(&self, id: &str, root: &Path, set: WatchSet) -> usize {
        self.set_root(id, RootKind::Project, root, set)
    }

    /// Replaces the watch set of project `id`'s root `kind` (canonical `root`). Only the project's own root gets its
    /// `.kodare/` and Git watches added.
    pub fn set_root(&self, id: &str, kind: RootKind, root: &Path, set: WatchSet) -> usize {
        self.set_root_if(id, kind, root, set, || true).unwrap_or(0)
    }

    /// [`WatchCore::set_root`] when `current()` (asked under the core's own lock, right before the set is applied)
    /// still says yes; `None` (nothing changed) otherwise. `Watches` passes its "still the newest call of an open
    /// project" check here, so that check and the inotify calls are atomic without its app-wide generations lock
    /// being held across them (F-M9-Q-02). `current` must not take a lock that is held while calling into the core.
    pub fn set_root_if(
        &self,
        id: &str,
        kind: RootKind,
        root: &Path,
        mut set: WatchSet,
        current: impl FnOnce() -> bool,
    ) -> Option<usize> {
        if kind.is_project() {
            let kodare = root.join(KODARE_DIR);
            // Not through a link (F-T-M4-02-12): the registry refuses a linked `.kodare` too.
            if std::fs::symlink_metadata(&kodare).is_ok_and(|m| m.is_dir()) {
                set.dirs
                    .entry(kodare)
                    .or_insert_with(|| vec![KODARE_DIR.to_owned()]);
            }
            // The Git source's triggers (REQ-GIT-04, T-M9-03, T-M9-08): the repository's git directory (HEAD, index,
            // packed-refs, operation markers) and the folders of its branch and remote refs, wherever the
            // repository is (the root, a folder above it, a worktree's or submodule's `.git` file). Only state
            // entries count there.
            for (path, wire) in git_watch_dirs(root) {
                if !set.dirs.contains_key(&path) {
                    set.git_only.insert(path.clone());
                    set.dirs.insert(path, vec![wire]);
                }
            }
        }
        let key: Key = (id.to_owned(), kind);
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !current() {
            return None;
        }
        let mut watcher = self.watcher.lock().unwrap_or_else(|e| e.into_inner());
        let old = inner
            .projects
            .remove(&key)
            .map(|p| p.held)
            .unwrap_or_default();
        let wanted: HashSet<PathBuf> = set.dirs.keys().cloned().collect();
        let mut held = HashSet::new();
        let mut failed = 0;
        for dir in &wanted {
            let ok = if old.contains(dir) {
                // Still held: renew it if the kernel dropped it (a recreated directory, F-T-M4-02-02).
                if inner.dead.contains(dir) && start_watch(&mut inner, &mut watcher, dir) {
                    inner.dead.remove(dir);
                }
                true
            } else {
                add(&mut inner, &mut watcher, dir)
            };
            if ok {
                held.insert(dir.clone());
            } else {
                failed += 1;
            }
        }
        for dir in old.difference(&wanted) {
            remove(&mut inner, &mut watcher, dir);
        }
        inner.projects.insert(
            key,
            ProjectWatch {
                root: root.to_owned(),
                set,
                held,
            },
        );
        Some(failed)
    }

    /// Stops watching for project `id` (both its roots, its decisions and its tasks folder).
    pub fn remove(&self, id: &str) {
        self.remove_root(id, RootKind::Project);
        self.remove_root(id, RootKind::AiWorkspace);
        self.remove_root(id, RootKind::Prompts);
        self.release_folder(id, DECISIONS_DIR);
        self.release_folder(id, TASKS_DIR);
    }

    /// Holds project `id`'s decisions watch (T-DEC-06): [`WatchCore::hold_folder`] for [`DECISIONS_DIR`].
    pub fn hold_decisions(&self, id: &str, resolve: DecisionsResolver) {
        self.hold_folder(id, DECISIONS_DIR, resolve);
    }

    /// Holds project `id`'s watch on the folder `folder` of its AI workspace (`decisions`, T-DEC-06; `tasks`,
    /// T-TASK-c): `resolve` says where the AI workspace is now and is asked again whenever that may have changed (the
    /// project's or global settings, lost events, the folder's own entry). A frontend set never touches it;
    /// [`WatchCore::clear`] neither. Replaces an earlier resolver and places the watch now.
    pub fn hold_folder(&self, id: &str, folder: &'static str, resolve: DecisionsResolver) {
        self.hold_folder_if(id, folder, resolve, || true);
    }

    /// [`WatchCore::hold_folder`] when `open()` (asked under the core's own lock) still says yes: a project closed
    /// meanwhile is not watched again, because its close releases the folder under the same lock afterwards
    /// (F-M9-Q-02). The same rule as [`WatchCore::set_root_if`] for `open`.
    pub fn hold_folder_if(
        &self,
        id: &str,
        folder: &'static str,
        resolve: DecisionsResolver,
        open: impl FnOnce() -> bool,
    ) {
        let k = key(id, folder);
        {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !open() {
                return;
            }
            match inner.decisions.get_mut(&k) {
                Some(d) => d.resolve = Arc::clone(&resolve),
                None => {
                    inner.decisions.insert(
                        k.clone(),
                        DecisionsWatch {
                            resolve: Arc::clone(&resolve),
                            located: None,
                            held: Vec::new(),
                        },
                    );
                }
            }
        }
        refresh_folder(&self.inner, &self.watcher, &k);
    }

    /// Asks project `id`'s decisions resolver again and moves the watch if the folder moved.
    pub fn refresh_decisions(&self, id: &str) {
        self.refresh_folder(id, DECISIONS_DIR);
    }

    /// Asks the resolver of project `id`'s watch on `folder` again and moves the watch if the folder moved.
    pub fn refresh_folder(&self, id: &str, folder: &'static str) {
        refresh_folder(&self.inner, &self.watcher, &key(id, folder));
    }

    /// Ends project `id`'s decisions watch and forgets its hook.
    pub fn release_decisions(&self, id: &str) {
        self.release_folder(id, DECISIONS_DIR);
    }

    /// Ends project `id`'s watch on `folder` and forgets its hook.
    pub fn release_folder(&self, id: &str, folder: &'static str) {
        let k = key(id, folder);
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.decision_hooks.remove(&k);
        if let Some(d) = inner.decisions.remove(&k) {
            let mut watcher = self.watcher.lock().unwrap_or_else(|e| e.into_inner());
            for dir in &d.held {
                remove(&mut inner, &mut watcher, dir);
            }
        }
    }

    /// Calls `hook` with each change in project `id`'s decisions folder (T-M6-06 re-derives from it without a round
    /// trip through the frontend). Replaces an earlier hook; ends with [`WatchCore::release_decisions`].
    pub fn on_decisions(&self, id: &str, hook: DecisionsHook) {
        self.on_folder(id, DECISIONS_DIR, hook);
    }

    /// Calls `hook` with each change in project `id`'s folder `folder` (the tasks state, T-TASK-c, as the decisions
    /// state). Replaces an earlier hook; ends with [`WatchCore::release_folder`].
    pub fn on_folder(&self, id: &str, folder: &'static str, hook: DecisionsHook) {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .decision_hooks
            .insert(key(id, folder), hook);
    }

    /// The decisions folder watched for project `id` now (its canonical target), if any.
    pub fn decisions_folder(&self, id: &str) -> Option<PathBuf> {
        self.folder_watched(id, DECISIONS_DIR)
    }

    /// The folder `folder` watched for project `id` now (its canonical target), if any.
    pub fn folder_watched(&self, id: &str, folder: &'static str) -> Option<PathBuf> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let d = inner.decisions.get(&key(id, folder))?;
        d.located
            .as_ref()?
            .folder
            .clone()
            .filter(|f| d.held.contains(f) && !inner.dead.contains(f))
    }

    /// Stops watching project `id`'s root `kind`.
    pub fn remove_root(&self, id: &str, kind: RootKind) {
        self.remove_root_if(id, kind, || true);
    }

    /// [`WatchCore::remove_root`] when `current()` (asked under the core's own lock) still says yes; the same rule as
    /// [`WatchCore::set_root_if`].
    pub fn remove_root_if(&self, id: &str, kind: RootKind, current: impl FnOnce() -> bool) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !current() {
            return;
        }
        if let Some(project) = inner.projects.remove(&(id.to_owned(), kind)) {
            let mut watcher = self.watcher.lock().unwrap_or_else(|e| e.into_inner());
            for dir in &project.held {
                remove(&mut inner, &mut watcher, dir);
            }
        }
    }

    /// Stops every project's watches (a reloading page sends its sets again); the global watch stays.
    pub fn clear(&self) {
        let keys: Vec<Key> = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .projects
            .keys()
            .cloned()
            .collect();
        for (id, kind) in keys {
            self.remove_root(&id, kind);
        }
    }

    /// Watches the global settings directory once it exists (canonical, so a project showing the same directory
    /// shares the watch, F-T-M4-02-08); called again until it succeeds.
    pub fn watch_global(&self, dir: &Path) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.global_dir.is_some() {
            return;
        }
        let Ok(dir) = dir.canonical() else {
            return;
        };
        let mut watcher = self.watcher.lock().unwrap_or_else(|e| e.into_inner());
        if add(&mut inner, &mut watcher, &dir) {
            inner.global_dir = Some(dir);
        }
        follow_global_target(&mut inner, &mut watcher);
    }

    /// The directories watched now (for tests).
    pub fn watched(&self) -> BTreeSet<PathBuf> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner
            .counts
            .keys()
            .filter(|d| !inner.dead.contains(*d))
            .cloned()
            .collect()
    }
}

/// Starts watching `dir`; false when it cannot be watched. Windows: its identity is taken first and kept (see the
/// module's description) — before the watch, so a folder replaced in between is found out, never taken for the one
/// watched.
fn start_watch(inner: &mut Inner, watcher: &mut RecommendedWatcher, dir: &Path) -> bool {
    #[cfg(windows)]
    let id = kodare_core::platform::os::identity(dir);
    if watcher.watch(dir, RecursiveMode::NonRecursive).is_err() {
        return false;
    }
    #[cfg(windows)]
    match id {
        Some(id) => {
            inner.ids.insert(dir.to_owned(), id);
        }
        None => {
            inner.ids.remove(dir);
        }
    }
    #[cfg(not(windows))]
    let _ = inner;
    true
}

fn add(inner: &mut Inner, watcher: &mut RecommendedWatcher, dir: &Path) -> bool {
    match inner.counts.get_mut(dir) {
        Some(count) => {
            *count += 1;
            true
        }
        None => {
            if !start_watch(inner, watcher, dir) {
                return false;
            }
            inner.counts.insert(dir.to_owned(), 1);
            true
        }
    }
}

fn remove(inner: &mut Inner, watcher: &mut RecommendedWatcher, dir: &Path) {
    if let Some(count) = inner.counts.get_mut(dir) {
        *count -= 1;
        if *count == 0 {
            inner.counts.remove(dir);
            #[cfg(windows)]
            inner.ids.remove(dir);
            if !inner.dead.remove(dir) {
                let _ = watcher.unwatch(dir);
            }
        }
    }
}

/// Where the decisions folder of `place` is: the AI workspace folder must resolve inside the root and be a folder; the
/// `decisions` entry is watched at its target when that is a folder inside the AI workspace (a link out of it is not
/// followed, REQ-AIW-10).
fn locate(place: &DecisionsPlace, name: &'static str) -> Option<Located> {
    let parent = guard::resolve_in_root(&place.root, &place.aiws)
        .ok()
        .filter(|p| p.is_dir())?;
    let rel = place.aiws.join(name);
    let folder = guard::resolve_in_root(&place.root, &rel)
        .ok()
        .filter(|t| t.is_dir() && t.starts_with(&parent) && *t != parent);
    Some(Located {
        kind: place.kind,
        entry: parent.join(name),
        parent,
        folder,
        wire: relpath::encode(&rel),
    })
}

/// Counts `dir` like [`add`], and watches it again when the kernel had dropped it and it is back.
fn add_live(inner: &mut Inner, watcher: &mut RecommendedWatcher, dir: &Path) -> bool {
    if !add(inner, watcher, dir) {
        return false;
    }
    if inner.dead.contains(dir) && dir.is_dir() && start_watch(inner, watcher, dir) {
        inner.dead.remove(dir);
    }
    true
}

/// Asks project `id`'s decisions resolver (outside the lock: it reads settings) and moves its watch: the new folders
/// are counted before the old ones are released, so a folder in both keeps its watch.
fn refresh_folder(inner: &Mutex<Inner>, watcher: &Mutex<RecommendedWatcher>, id: &FolderKey) {
    let resolve = {
        let inner = inner.lock().unwrap_or_else(|e| e.into_inner());
        match inner.decisions.get(id) {
            Some(d) => Arc::clone(&d.resolve),
            None => return,
        }
    };
    let located = resolve().as_ref().and_then(|p| locate(p, id.1));
    let mut inner = inner.lock().unwrap_or_else(|e| e.into_inner());
    // Released or given another resolver meanwhile: that call places it.
    if !inner
        .decisions
        .get(id)
        .is_some_and(|d| Arc::ptr_eq(&d.resolve, &resolve))
    {
        return;
    }
    let mut watcher = watcher.lock().unwrap_or_else(|e| e.into_inner());
    let wanted: Vec<PathBuf> = located
        .iter()
        .flat_map(|l| std::iter::once(l.parent.clone()).chain(l.folder.clone()))
        .collect();
    let mut held = Vec::new();
    for dir in wanted {
        if add_live(&mut inner, &mut watcher, &dir) {
            held.push(dir);
        }
    }
    let Some(d) = inner.decisions.get_mut(id) else {
        return;
    };
    let moved = d.located != located;
    let old = std::mem::replace(&mut d.held, held);
    d.located = located;
    for dir in &old {
        remove(&mut inner, &mut watcher, dir);
    }
    // The folder appeared, went away or moved (also with the AI workspace setting, or the AI workspace becoming
    // unreadable): the consumer lists it again (T-M6-06). Called outside the locks.
    let hook = moved
        .then(|| inner.decision_hooks.get(id).cloned())
        .flatten();
    drop(watcher);
    drop(inner);
    if let Some(hook) = hook {
        hook(&DecisionsChange {
            folder: true,
            ..DecisionsChange::default()
        });
    }
}

/// Watches the folder of the global settings file's link target, following the link when it changes (F-T-M4-05-02).
fn follow_global_target(inner: &mut Inner, watcher: &mut RecommendedWatcher) {
    let Some(dir) = inner.global_dir.clone() else {
        return;
    };
    let file = dir.join("settings.json");
    let target = kodare_core::platform::os::canonicalize(&file)
        .ok()
        .filter(|t| *t != file);
    if target == inner.global_target {
        return;
    }
    if let Some(parent) = inner.global_target.take().as_deref().and_then(Path::parent) {
        remove(inner, watcher, parent);
    }
    if let Some(t) = target {
        if t.parent().is_some_and(|parent| add(inner, watcher, parent)) {
            inner.global_target = Some(t);
        }
    }
}

/// Whether an event is a change (reads, opens and closes without writing are not, F-T-M4-02-01).
fn is_change(kind: &EventKind) -> bool {
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) => true,
        EventKind::Modify(ModifyKind::Metadata(_)) => false,
        EventKind::Modify(_) => true,
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => true,
        _ => false,
    }
}

/// Collects events for [`DEBOUNCE`] after the first one of a batch, then hands the batch to `sink`.
fn collect(
    inner: &Mutex<Inner>,
    watcher: &std::sync::Weak<Mutex<RecommendedWatcher>>,
    rx: &mpsc::Receiver<Signal>,
    sink: &Sink,
) {
    while let Ok(first) = rx.recv() {
        let Some(watcher) = watcher.upgrade() else {
            return;
        };
        let watcher: &Mutex<RecommendedWatcher> = &watcher;
        let mut signals = vec![first];
        let deadline = std::time::Instant::now() + DEBOUNCE;
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(s) => signals.push(s),
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
        let (batch, effects) = {
            let mut inner = inner.lock().unwrap_or_else(|e| e.into_inner());
            follow_watched_dirs(&mut inner, watcher, &signals);
            let (batch, effects) = batch_of(&inner, &signals);
            if batch.global_settings {
                follow_global_target(
                    &mut inner,
                    &mut watcher.lock().unwrap_or_else(|e| e.into_inner()),
                );
            }
            (batch, effects)
        };
        // Before anyone hears of the change: a folder that appeared is watched from here on.
        for id in &effects.refresh {
            refresh_folder(inner, watcher, id);
        }
        if !batch.projects.is_empty() || batch.global_settings || batch.rescan {
            sink(batch);
        }
        let hooks: Vec<(DecisionsHook, DecisionsChange)> = {
            let inner = inner.lock().unwrap_or_else(|e| e.into_inner());
            effects
                .changes
                .into_iter()
                .filter_map(|(id, change)| {
                    inner
                        .decision_hooks
                        .get(&id)
                        .map(|h| (Arc::clone(h), change))
                })
                .collect()
        };
        for (hook, change) in hooks {
            hook(&change);
        }
    }
}

/// What a batch means for the decisions watches.
#[derive(Default)]
struct DecisionsEffects {
    changes: HashMap<FolderKey, DecisionsChange>,
    /// Watched folders located again (its entry changed, settings changed, events were lost).
    refresh: BTreeSet<FolderKey>,
}

/// The decisions folders' share of one event path: their wire paths in `per_project`, their changes in `effects`.
fn decisions_of<'a>(
    inner: &'a Inner,
    path: &Path,
    per_project: &mut HashMap<(&'a str, RootKind), BTreeSet<String>>,
    effects: &mut DecisionsEffects,
) {
    for (id, d) in &inner.decisions {
        let Some(l) = &d.located else {
            continue;
        };
        let wire = if l.folder.is_some() && path.parent() == l.folder.as_deref() {
            let Some(name) = path.file_name() else {
                continue;
            };
            let name = relpath::encode(Path::new(name));
            let wire = join_wire(&l.wire, &name);
            effects
                .changes
                .entry(id.clone())
                .or_default()
                .names
                .push(name);
            wire
        } else if path == l.entry || Some(path) == l.folder.as_deref() {
            effects.changes.entry(id.clone()).or_default().folder = true;
            effects.refresh.insert(id.clone());
            l.wire.clone()
        } else {
            continue;
        };
        per_project.entry((&id.0, l.kind)).or_default().insert(wire);
    }
}

/// A watched directory that went away is no longer watched (its watch would follow it elsewhere); one that came back
/// is watched again (F-T-M4-02-02, -03).
fn follow_watched_dirs(inner: &mut Inner, watcher: &Mutex<RecommendedWatcher>, signals: &[Signal]) {
    let mut watcher = watcher.lock().unwrap_or_else(|e| e.into_inner());
    for signal in signals {
        let Signal::Event(event) = signal else {
            continue;
        };
        let gone = matches!(
            event.kind,
            EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(RenameMode::From))
        );
        let came = matches!(
            event.kind,
            EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To))
        );
        let both = matches!(
            event.kind,
            EventKind::Modify(ModifyKind::Name(RenameMode::Both))
        );
        for (i, path) in event.paths.iter().enumerate() {
            if !inner.counts.contains_key(path) {
                continue;
            }
            let leaving = gone || (both && i == 0);
            let arriving = came || (both && i == 1);
            if leaving && !inner.dead.contains(path) {
                let _ = watcher.unwatch(path);
                inner.dead.insert(path.clone());
            } else if arriving
                && inner.dead.contains(path)
                && path.is_dir()
                && start_watch(inner, &mut watcher, path)
            {
                inner.dead.remove(path);
            }
        }
    }
    // Windows: a watched folder that is no longer the one at its path was moved away (or replaced); its watch
    // followed it, so it is dropped, and the batch leaves out its events (`batch_of`).
    #[cfg(windows)]
    {
        let dirs: BTreeSet<&Path> = signals
            .iter()
            .filter_map(|s| match s {
                Signal::Event(e) => Some(e),
                Signal::Lost => None,
            })
            .flat_map(|e| e.paths.iter().filter_map(|p| p.parent()))
            .filter(|d| inner.counts.contains_key(*d) && !inner.dead.contains(*d))
            .collect();
        let moved: Vec<PathBuf> = dirs
            .into_iter()
            .filter(|d| kodare_core::platform::os::identity(d).as_ref() != inner.ids.get(*d))
            .map(Path::to_path_buf)
            .collect();
        for dir in moved {
            let _ = watcher.unwatch(&dir);
            inner.ids.remove(&dir);
            inner.dead.insert(dir);
        }
    }
}

/// Windows: an event path that is not reported (see the module's description) — from a watched folder that was moved
/// away, or a folder's own modification.
#[cfg(windows)]
fn windows_noise(inner: &Inner, kind: &EventKind, path: &Path) -> bool {
    if path.parent().is_some_and(|d| inner.dead.contains(d)) {
        return true;
    }
    matches!(
        kind,
        EventKind::Modify(ModifyKind::Any | ModifyKind::Data(_))
    ) && std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

fn batch_of(inner: &Inner, signals: &[Signal]) -> (WatchBatch, DecisionsEffects) {
    let mut per_project: HashMap<(&str, RootKind), BTreeSet<String>> = HashMap::new();
    let mut effects = DecisionsEffects::default();
    let mut global_settings = false;
    let mut rescan = false;
    for signal in signals {
        let event = match signal {
            Signal::Lost => {
                rescan = true;
                continue;
            }
            Signal::Event(e) => e,
        };
        if event.need_rescan() {
            rescan = true;
            continue;
        }
        if !is_change(&event.kind) {
            continue;
        }
        for path in &event.paths {
            #[cfg(windows)]
            if windows_noise(inner, &event.kind, path) {
                continue;
            }
            if let Some(dir) = &inner.global_dir {
                if path.parent() == Some(dir.as_path())
                    && path.file_name() == Some("settings.json".as_ref())
                {
                    global_settings = true;
                }
            }
            if inner.global_target.as_deref() == Some(path.as_path()) {
                global_settings = true;
            }
            for ((id, kind), project) in &inner.projects {
                for wire in reported_as(project, path) {
                    per_project.entry((id, *kind)).or_default().insert(wire);
                }
            }
            decisions_of(inner, path, &mut per_project, &mut effects);
        }
    }
    let total: usize = per_project.values().map(BTreeSet::len).sum();
    if total > MAX_BATCH {
        rescan = true;
    }
    // Where a decisions folder is may have changed with the settings (the AI workspace setting, D-136), and a lost
    // event may have been its entry's.
    for ((id, kind), paths) in &per_project {
        if kind.is_project()
            && paths
                .iter()
                .any(|p| p == ".kodare/settings.json" || p == ".kodare/config.json")
        {
            effects
                .refresh
                .extend(inner.decisions.keys().filter(|k| k.0 == *id).cloned());
        }
    }
    if rescan || global_settings {
        effects.refresh.extend(inner.decisions.keys().cloned());
    }
    if rescan {
        for id in inner.decisions.keys() {
            effects.changes.entry(id.clone()).or_default().rescan = true;
        }
    }
    for change in effects.changes.values_mut() {
        change.names.sort();
        change.names.dedup();
    }
    let mut projects: Vec<ProjectChanges> = if rescan {
        Vec::new()
    } else {
        per_project
            .into_iter()
            .map(|((id, root), paths)| ProjectChanges {
                id: id.to_owned(),
                root,
                paths: paths.into_iter().collect(),
            })
            .collect()
    };
    projects.sort_by(|a, b| (&a.id, !a.root.is_project()).cmp(&(&b.id, !b.root.is_project())));
    (
        WatchBatch {
            projects,
            global_settings,
            rescan,
        },
        effects,
    )
}

/// The wire paths under which `path` (an event's absolute path) concerns `project`: only for directories this project
/// watches (nested projects get no noise from each other, F-T-M4-02-11), under each name the frontend uses for the
/// directory (links, F-T-M4-02-05), and for a linked document's target, the document's own path.
fn reported_as(project: &ProjectWatch, path: &Path) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(links) = project.set.link_targets.get(path) {
        out.extend(links.iter().cloned());
    }
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return out;
    };
    if project.held.contains(parent) {
        if project.set.git_only.contains(parent) {
            // A folder watched for Git (possibly outside the root): reported under its `.git/…` name, state only.
            for wire_dir in &project.set.dirs[parent] {
                let wire = join_wire(wire_dir, &relpath::encode(Path::new(name)));
                if git_state(Path::new(&wire)) {
                    out.push(wire);
                }
            }
        } else if let Ok(rel) = path.strip_prefix(&project.root) {
            if !ignored(rel) {
                for wire_dir in &project.set.dirs[parent] {
                    out.push(join_wire(wire_dir, &relpath::encode(Path::new(name))));
                }
            }
        }
    } else if project.held.contains(path) {
        // The watched directory itself (deleted, moved away).
        out.extend(
            project.set.dirs[path]
                .iter()
                .filter(|w| !w.is_empty())
                .cloned(),
        );
    }
    out
}

fn join_wire(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_owned()
    } else {
        format!("{dir}/{name}")
    }
}

/// The entries of `.git` that reflect the repository's state (REQ-GIT-04); everything else there (objects, logs,
/// lock files, `FETCH_HEAD`) is noise.
const GIT_STATE: &[&str] = &[
    "HEAD",
    "index",
    "packed-refs",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply",
];
const GIT_DIR: &str = ".git";
/// The common git directory's folder of worktree records (T-UX-02).
const WORKTREES: &str = "worktrees";
/// The entries of one worktree record that change what the Files tab shows: its branch, its lock, where it is.
const WORKTREE_STATE: &[&str] = &["HEAD", "locked", "gitdir"];
/// Most worktree records watched per repository.
const MAX_WORKTREE_DIRS: usize = 64;

/// Whether `rel` (`.git/…`) reflects the repository's state: HEAD, the index, a branch or remote ref (any depth),
/// an operation marker.
fn git_state(rel: &Path) -> bool {
    let rest: Vec<_> = rel.components().skip(1).map(|c| c.as_os_str()).collect();
    match rest.as_slice() {
        // The worktree records (T-UX-02): `git worktree add/remove/lock/prune`, a linked worktree's branch.
        [w] if *w == WORKTREES => true,
        [w, _] if *w == WORKTREES => true,
        [w, _, name] if *w == WORKTREES => WORKTREE_STATE
            .iter()
            .any(|s| *name == std::ffi::OsStr::new(s)),
        [name] => GIT_STATE.iter().any(|s| *name == std::ffi::OsStr::new(s)),
        [refs, kind, .., last] if rest.len() >= 3 => {
            *refs == "refs"
                && (*kind == "heads" || *kind == "remotes")
                && !last.to_string_lossy().ends_with(".lock")
        }
        _ => false,
    }
}

/// Most ref folders watched per repository (nested branch names, remotes).
const MAX_REF_DIRS: usize = 256;

/// A real folder (not a link).
fn real_dir(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
}

/// A real folder owned by the user Kodare runs as: a `.git` another local user placed above the project (`/tmp/.git`,
/// as in CVE-2022-24765) is not used (F-M10-S-03).
#[cfg(unix)]
fn own_dir(p: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir() && m.uid() == uid)
}

/// [`own_dir`] on Windows (TASK-000132), where CVE-2022-24765's `C:\.git` is the classic case: owned by this user's
/// SID (or the Administrators group while Kodare runs elevated), as Git's own check.
#[cfg(windows)]
fn own_dir(p: &Path) -> bool {
    real_dir(p) && kodare_core::platform::os::owned_by_me(p)
}

/// Entries read per ref folder at most.
const MAX_REF_ENTRIES: usize = 2_000;

/// The folders to watch for the Git source of a project at `root`, with their `.git/…` names: the git directory
/// (and, for a worktree, the common one) and every folder under `refs/heads` and `refs/remotes` (at most
/// [`MAX_REF_DIRS`]). The repository is the first `.git` found from `root` upwards: a real folder, or a file
/// `gitdir: <path>` (worktree, submodule) naming a folder that holds a `HEAD`. No links are followed into ref folders
/// (F-M9-S-04); a git directory outside the root is watched only for state entries.
pub fn git_watch_dirs(root: &Path) -> Vec<(PathBuf, String)> {
    let Some(git_dir) = find_git_dir(root) else {
        return Vec::new();
    };
    let common = std::fs::read_to_string(git_dir.join("commondir"))
        .ok()
        .and_then(|c| kodare_core::platform::os::canonicalize(git_dir.join(c.trim())).ok())
        .filter(|c| own_dir(c) && c.join("refs").is_dir())
        .unwrap_or_else(|| git_dir.clone());
    let mut out = vec![(git_dir.clone(), GIT_DIR.to_owned())];
    if common != git_dir {
        out.push((common.clone(), GIT_DIR.to_owned()));
    }
    // The worktree records (T-UX-02): the folder (a worktree added or removed) and each record (its branch, its
    // lock), at most [`MAX_WORKTREE_DIRS`]; no links are followed. A project that is itself a linked worktree has its
    // record watched as its git directory already (the first entry wins).
    let records = common.join(WORKTREES);
    if real_dir(&records) {
        if let Ok(entries) = std::fs::read_dir(&records) {
            for e in entries.flatten().take(MAX_WORKTREE_DIRS) {
                let p = e.path();
                if real_dir(&p) {
                    let name = relpath::encode(Path::new(&e.file_name()));
                    out.push((p, format!(".git/{WORKTREES}/{name}")));
                }
            }
        }
        out.push((records, format!(".git/{WORKTREES}")));
    }
    let mut budget = MAX_REF_DIRS;
    for kind in ["heads", "remotes"] {
        let top = common.join("refs").join(kind);
        if !real_dir(&common.join("refs")) || !real_dir(&top) {
            continue;
        }
        let mut stack = vec![(top, format!(".git/refs/{kind}"))];
        while let Some((dir, wire)) = stack.pop() {
            if budget == 0 {
                break;
            }
            budget -= 1;
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for e in entries.flatten().take(MAX_REF_ENTRIES) {
                    let p = e.path();
                    if real_dir(&p) {
                        let name = relpath::encode(Path::new(&e.file_name()));
                        stack.push((p, format!("{wire}/{name}")));
                    }
                }
            }
            out.push((dir, wire));
        }
    }
    out
}

/// The git directory of the repository `root` is in (see [`git_watch_dirs`]); at most 64 levels up.
fn find_git_dir(root: &Path) -> Option<PathBuf> {
    let mut dir = Some(root);
    for _ in 0..64 {
        let d = dir?;
        let dot = d.join(GIT_DIR);
        match std::fs::symlink_metadata(&dot) {
            Ok(m) if m.is_dir() => return own_dir(&dot).then_some(dot),
            Ok(m) if m.is_file() && m.len() <= 4096 => {
                let text = std::fs::read_to_string(&dot).ok()?;
                let target = text.lines().next()?.strip_prefix("gitdir:")?.trim();
                let git_dir = kodare_core::platform::os::canonicalize(d.join(target)).ok()?;
                return (own_dir(&git_dir) && git_dir.join("HEAD").is_file()).then_some(git_dir);
            }
            _ => {}
        }
        dir = d.parent();
    }
    None
}

/// Kodare's own files under `.kodare/`: its records directly in it (`project.json`, `activity.jsonl`, `lock`, the
/// temporary files of atomic writes …) and the init prompts (`prompts/`). Reported: `settings.json`, the shared
/// `config.json` (D-147), Markdown (`KODARE.md`), and the Kodare layout's AI workspace folders (TASK-000078:
/// `decisions/`, `tasks/`, `worklog/` … — names without a dot) with everything in them.
fn ignored(rel: &Path) -> bool {
    let mut parts = rel.components();
    match parts.next() {
        Some(first) if first.as_os_str() == KODARE_DIR => {
            let Some(second) = parts.next() else {
                return true;
            };
            let name = second.as_os_str();
            if parts.next().is_some() {
                name == crate::managed::init_prompt::PROMPTS_DIR
            } else {
                let folder = !name.as_encoded_bytes().contains(&b'.')
                    && name != crate::aiws::lock::LOCK_FILE
                    && name != crate::managed::init_prompt::PROMPTS_DIR;
                !(folder
                    || name == "settings.json"
                    || name == "config.json"
                    || Path::new(name).extension().is_some_and(|e| e == "md"))
            }
        }
        None => true,
        _ => false,
    }
}

/// Resolves a project's requested watch set (wire paths) through the guard: directories as given, each file's
/// directory, and for a file that is a link inside the root, its target's directory. Paths that do not resolve are
/// skipped.
pub fn resolve_watch_set(root: &Path, dirs: &[String], files: &[String]) -> WatchSet {
    let mut set = WatchSet::default();
    let add_dir = |set: &mut WatchSet, abs: PathBuf, wire: String| {
        let names = set.dirs.entry(abs).or_default();
        if !names.contains(&wire) {
            names.push(wire);
        }
    };
    let parent_of = |wire: &str| {
        wire.rsplit_once('/')
            .map_or(String::new(), |(p, _)| p.to_owned())
    };
    for wire in dirs
        .iter()
        .cloned()
        .chain(files.iter().map(|f| parent_of(f)))
    {
        let Ok(rel) = relpath::decode(&wire) else {
            continue;
        };
        if let Ok(abs) = guard::resolve_in_root(root, &rel) {
            if abs.is_dir() {
                add_dir(&mut set, abs, wire);
            }
        }
    }
    for wire in files {
        let Ok(rel) = relpath::decode(wire) else {
            continue;
        };
        let Ok(target) = guard::resolve_in_root(root, &rel) else {
            continue;
        };
        if target == root.join(&rel) {
            continue;
        }
        // Reached through a link: its target's directory is watched too, and its events name this file.
        if let Some(target_dir) = target.parent() {
            if target_dir.starts_with(root) && target_dir.is_dir() {
                let wire_dir = target_dir
                    .strip_prefix(root)
                    .map(relpath::encode)
                    .unwrap_or_default();
                add_dir(&mut set, target_dir.to_owned(), wire_dir);
            }
        }
        set.link_targets
            .entry(target)
            .or_default()
            .push(wire.clone());
    }
    set
}

/// The watching state of the app: the core and the frontend's channel.
pub struct Watches {
    core: Option<Arc<WatchCore>>,
    channel: Arc<Mutex<Option<Channel<WatchBatch>>>>,
    /// The Documents window's receiver (TASK-000090): the same batches, for its open documents. The main window's
    /// watch sets include those documents' files.
    side: Arc<Mutex<Option<Channel<WatchBatch>>>>,
    /// The newest `watch_set` call per project and root: an older one finishing later is dropped (F-T-M4-02-09).
    /// Numbered from one counter for the app's life, so a call from before a project was closed and opened again
    /// never matches the reopened project's newest call.
    generations: Arc<Mutex<HashMap<Key, u64>>>,
    next_generation: std::sync::atomic::AtomicU64,
    /// Told when the global settings file changed (or events were lost), before the page: the backend's own readers
    /// of a global key (T-THEME-c: `appearance.theme`).
    global_hook: GlobalHook,
}

type GlobalHook = Arc<Mutex<Option<Box<dyn Fn() + Send + Sync>>>>;

impl Default for Watches {
    fn default() -> Self {
        let channel: Arc<Mutex<Option<Channel<WatchBatch>>>> = Arc::new(Mutex::new(None));
        let sending = Arc::clone(&channel);
        let side: Arc<Mutex<Option<Channel<WatchBatch>>>> = Arc::new(Mutex::new(None));
        let sending_side = Arc::clone(&side);
        let global_hook: GlobalHook = Arc::new(Mutex::new(None));
        let hook = Arc::clone(&global_hook);
        let core = WatchCore::new(move |batch| {
            if batch.global_settings || batch.rescan {
                if let Some(hook) = hook.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                    hook();
                }
            }
            if let Some(channel) = sending_side
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
            {
                let _ = channel.send(batch.clone());
            }
            if let Some(channel) = sending.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                let _ = channel.send(batch);
            }
        })
        .ok()
        .map(Arc::new);
        let watches = Self {
            core,
            channel,
            side,
            generations: Arc::new(Mutex::new(HashMap::new())),
            next_generation: std::sync::atomic::AtomicU64::new(1),
            global_hook,
        };
        watches.watch_global();
        watches
    }
}

impl Watches {
    /// Calls `hook` whenever the global settings file changed (or events were lost); replaces an earlier one.
    pub fn on_global_settings(&self, hook: impl Fn() + Send + Sync + 'static) {
        *self.global_hook.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(hook));
    }

    /// The Documents window's receiver of the same batches (TASK-000090); a later call replaces it.
    pub fn listen_side(&self, channel: Channel<WatchBatch>) {
        *self.side.lock().unwrap_or_else(|e| e.into_inner()) = Some(channel);
    }

    /// The Documents window's page is (re)loading or it closed.
    pub fn side_gone(&self) {
        *self.side.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// A (re)loading page has no listener, and sends its watch sets again.
    pub fn page_loading(&self) {
        *self.channel.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.generations
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        if let Some(core) = &self.core {
            core.clear();
        }
    }

    /// A closed project's watches end. Its generations go first, then its watches: a `watch_set` finishing later
    /// checks its generation under the core's lock right before applying (F-M9-Q-02), so it either sees the
    /// generation gone or is applied before `core.remove` removes it. The generations lock is not held across the
    /// inotify calls: session ids are never reused, and the registry has already let the project go, so no new
    /// generation for `id` can come in between.
    pub fn remove_project(&self, id: &str) {
        self.generations
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|(project, _), _| project != id);
        if let Some(core) = &self.core {
            core.remove(id);
        }
    }

    /// Places (or moves) open project `id`'s backend-owned decisions watch (T-DEC-06), and its tasks watch (T-TASK-c),
    /// on its AI workspace as the
    /// resolver sees it now (readable: `ok` or `notWritable`; none otherwise). Called when the project opens and
    /// whenever the frontend asks for the AI workspace's status or changes it; the watcher itself asks again on
    /// settings changes. The registry is asked under the core's lock right before the watch is held, so a project
    /// closed meanwhile is not watched again (its close releases the folders after the registry let it go).
    pub fn sync_decisions(&self, registry: &Registry, id: &str) {
        let Some(core) = &self.core else {
            return;
        };
        let (Ok(root), Ok(project_id)) = (registry.root(id), registry.project_id(id)) else {
            return;
        };
        let resolve: DecisionsResolver = Arc::new(move || {
            crate::aiws::context(&root, &project_id)
                .base
                .as_ref()
                .map(DecisionsPlace::from)
        });
        let open = || registry.root(id).is_ok();
        core.hold_folder_if(id, DECISIONS_DIR, Arc::clone(&resolve), open);
        // The tasks folder beside it (T-TASK-c), on the same AI workspace.
        core.hold_folder_if(id, TASKS_DIR, resolve, open);
    }

    /// See [`WatchCore::on_decisions`].
    pub fn on_decisions(&self, id: &str, hook: DecisionsHook) {
        if let Some(core) = &self.core {
            core.on_decisions(id, hook);
        }
    }

    /// Project `id`'s tasks folder changes go to `hook` (T-TASK-c; see [`WatchCore::on_folder`]).
    pub fn on_tasks(&self, id: &str, hook: DecisionsHook) {
        if let Some(core) = &self.core {
            core.on_folder(id, TASKS_DIR, hook);
        }
    }

    /// The global settings directory, once it exists (it may be created after start-up).
    pub fn watch_global(&self) {
        if let (Some(core), Some(dir)) = (&self.core, crate::paths::config_dir()) {
            core.watch_global(&dir);
        }
    }
}

/// Registers the frontend's receiver for file changes.
#[tauri::command]
pub fn watch_listen(watches: tauri::State<'_, Watches>, on_change: Channel<WatchBatch>) {
    *watches.channel.lock().unwrap_or_else(|e| e.into_inner()) = Some(on_change);
    watches.watch_global();
}

/// Replaces project `id`'s watch set: directories `dirs` and the parent directories of `files` (relative wire paths;
/// each through the guard — paths that no longer resolve are skipped). Resolves to how many directories could not be
/// watched (an inotify limit, F-T-M4-02-07); `Unavailable` when watching cannot work at all. With
/// `root: "aiWorkspace"` the paths are relative to the AI workspace outside the project and form a set of their own
/// (D-114, T-M5-02); an AI workspace that cannot be used now (T-M5-01 state) is refused and its watches end.
#[tauri::command]
pub async fn watch_set(
    registry: tauri::State<'_, Registry>,
    watches: tauri::State<'_, Watches>,
    id: String,
    dirs: Vec<String>,
    files: Vec<String>,
    root: Option<RootKind>,
) -> AppResult<u32> {
    let kind = root.unwrap_or_default();
    let project = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    if dirs.len() + files.len() > 10_000 {
        return Err(AppError::Invalid("too many paths to watch".into()));
    }
    let Some(core) = &watches.core else {
        return Err(AppError::Unavailable(
            "file watching could not start (the system's inotify instances may be used up)".into(),
        ));
    };
    let generation = watches
        .next_generation
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    {
        // The registry is asked again under the lock `remove_project` takes: a `project_close` that released the
        // project before this point is seen here; one after it removes this generation (F-M9-Q-01). Held only for
        // the map, never across inotify calls (F-M9-Q-02), so an async worker does not wait here for another set.
        let mut generations = watches
            .generations
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if registry.root(&id).is_err() {
            return Ok(0);
        }
        generations.insert((id.clone(), kind), generation);
    }
    // Resolving the paths and the inotify calls (up to 10 000 watches) run off the async runtime (F-M4-Q-09). The set
    // is dropped when a newer call came in meanwhile, or the project closed (F-T-M4-02-09): checked under the core's
    // own lock right before it is applied (F-M9-Q-02), with the generations lock taken only for that look-up.
    // `remove_project` drops the generation before it removes the watches (`project_close` calls it after the
    // registry let the project go), so a closed project's set is refused before or removed after.
    let core = Arc::clone(core);
    let generations = Arc::clone(&watches.generations);
    let project_key = id.clone();
    let unwatched = tauri::async_runtime::spawn_blocking(move || {
        let key: Key = (id.clone(), kind);
        let current = || {
            generations
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&key)
                == Some(&generation)
        };
        let selected = guard::select_root(&project, kind, Access::Read, || {
            crate::aiws::resolve_for(&project, &project_id)
        });
        let root = match selected {
            Ok(root) => root,
            Err(e) => {
                core.remove_root_if(&id, kind, current);
                return Err(e);
            }
        };
        let set = resolve_watch_set(&root, &dirs, &files);
        Ok(core
            .set_root_if(&id, kind, &root, set, current)
            .map(|n| n as u32))
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))??;
    let Some(unwatched) = unwatched else {
        return Ok(0);
    };
    watches.watch_global();
    // The frontend sends its AI workspace set again when the AI workspace changed (D-136): the decisions watch follows.
    if kind == RootKind::AiWorkspace {
        watches.sync_decisions(&registry, &project_key);
    }
    Ok(unwatched)
}
