//! Targeted, non-recursive watching: the folders the page shows, each open document's folder (a
//! rename-save replaces the file, so the file itself cannot be watched; for a link also its
//! target's folder), `.kodare/` and its `pictures/`, the global settings and, by the backend itself, the AI workspace's
//! `decisions/` and `tasks/`.
//! - Paths are reported as the page named them. Only changes count: Kodare's own listings read the
//!   settings files and would loop.
//! - Lost events, a watcher error or more than [`MAX_BATCH`] paths give `rescan`.
//! - Windows: `ReadDirectoryChangesW` follows a folder that is moved away and does not say so. Each
//!   watched folder's identity is kept, and events from one that no longer has it at its path are
//!   dropped: they are from outside the project.

use kodare_core::sync::lock;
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
use crate::pictures::PICTURES_DIR;
use crate::project::registry::{Registry, KODARE_DIR};
use crate::settings::{
    global_settings_path, PROJECT_SETTINGS_WIRE, SETTINGS_FILE, SHARED_CONFIG_FILE,
    SHARED_CONFIG_WIRE,
};
pub use kodare_core::decisions::gate::DECISIONS_DIR;
use kodare_core::gitdir;
use kodare_core::platform::os::Canonical;
pub use kodare_core::tasks::model::TASKS_DIR;

pub const DEBOUNCE: Duration = Duration::from_millis(150);
pub const MAX_BATCH: usize = 2_000;

/// Root-relative wire paths of the entries themselves.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectChanges {
    pub id: String,
    /// Left out of the message for the project's own root.
    #[serde(skip_serializing_if = "RootKind::is_project")]
    pub root: RootKind,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchBatch {
    pub projects: Vec<ProjectChanges>,
    pub global_settings: bool,
    /// List and check everything again.
    pub rescan: bool,
}

/// Folders to watch, each with the wire paths the page knows it by (several when reached through
/// links), and link targets with the wire paths of their links.
#[derive(Debug, Default, Clone)]
pub struct WatchSet {
    pub dirs: HashMap<PathBuf, Vec<String>>,
    pub link_targets: HashMap<PathBuf, Vec<String>>,
    /// Watched only for the Git source: only state entries count there. A folder the page asked for
    /// too (an expanded `.git`) reports everything.
    pub git_only: HashSet<PathBuf>,
}

type Sink = Box<dyn Fn(WatchBatch) + Send + Sync>;

struct ProjectWatch {
    root: PathBuf,
    set: WatchSet,
    /// The folders this project holds a count on; only those watched successfully.
    held: HashSet<PathBuf>,
}

/// The project and which of its roots.
type Key = (String, RootKind);

/// The project and the folder's name in its AI workspace.
type FolderKey = (String, &'static str);

fn key(id: &str, folder: &'static str) -> FolderKey {
    (id.to_owned(), folder)
}

/// The AI workspace at `aiws` (relative, empty for the root itself) under the guard root `root` of
/// kind `kind`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiwsPlace {
    pub kind: RootKind,
    pub root: PathBuf,
    pub aiws: PathBuf,
}

impl From<&crate::aiws::context::Base> for AiwsPlace {
    fn from(base: &crate::aiws::context::Base) -> Self {
        Self {
            kind: base.kind,
            root: base.root.clone(),
            aiws: base.rel.clone(),
        }
    }
}

/// For the backend's own consumer.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FolderChange {
    /// Wire-encoded names, sorted.
    pub names: Vec<String>,
    /// The folder itself appeared, went away, was replaced or moved: list it again, as entries
    /// written before its watch began are not reported one by one.
    pub folder: bool,
    /// Events were lost: list it again.
    pub rescan: bool,
}

/// None: the AI workspace cannot be read. Asked again when settings change, events were lost or the
/// folder's entry changed.
pub type AiwsResolver = Arc<dyn Fn() -> Option<AiwsPlace> + Send + Sync>;
/// Called on the watcher's thread after the batch was sent: keep it short.
pub type FolderHook = Arc<dyn Fn(&FolderChange) + Send + Sync>;

/// Where a `decisions` or `tasks` folder is now.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Located {
    kind: RootKind,
    parent: PathBuf,
    /// `<parent>/<name>`.
    entry: PathBuf,
    /// The entry's canonical target, when it is a folder inside the AI workspace.
    folder: Option<PathBuf>,
    /// As the page knows it: a link's own name.
    wire: String,
}

/// The backend's own watch on a folder: its AI workspace and the folder itself, independent of the
/// page's sets.
struct FolderWatch {
    resolve: AiwsResolver,
    located: Option<Located>,
    held: Vec<PathBuf>,
}

#[derive(Default)]
struct Inner {
    projects: HashMap<Key, ProjectWatch>,
    /// The backend's own watches, on the decisions and the tasks folder.
    folders: HashMap<FolderKey, FolderWatch>,
    folder_hooks: HashMap<FolderKey, FolderHook>,
    /// How many watch sets use a folder: nested projects may share one.
    counts: HashMap<PathBuf, usize>,
    /// Counted folders whose watch the kernel dropped (deleted, moved away), watched again when
    /// they reappear.
    dead: HashSet<PathBuf>,
    /// Windows: each watched folder's identity when its watch began.
    #[cfg(windows)]
    ids: HashMap<PathBuf, (u64, u64)>,
    global_dir: Option<PathBuf>,
    /// The target of a global settings file that is a link (a dotfiles repository): its folder is
    /// watched too.
    global_target: Option<PathBuf>,
}

pub struct WatchCore {
    inner: Arc<Mutex<Inner>>,
    watcher: Arc<Mutex<RecommendedWatcher>>,
}

enum Signal {
    Event(notify::Event),
    Lost,
}

impl WatchCore {
    /// Batches go to `sink` from a background thread.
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
        // Held weakly: the watcher's callback holds the channel's sender, so a strong reference
        // here would keep both alive forever and leak the inotify instance.
        let (collector, rewatch) = (Arc::clone(&inner), Arc::downgrade(&watcher));
        let sink: Sink = Box::new(sink);
        std::thread::Builder::new()
            .name("kodare-watch".into())
            .spawn(move || collect(&collector, &rewatch, &rx, &sink))
            .map_err(notify::Error::io)?;
        Ok(Self { inner, watcher })
    }

    /// Absolute canonical folders inside `root`. Returns how many could not be watched (an inotify
    /// limit, a folder gone meanwhile).
    pub fn set(&self, id: &str, root: &Path, set: WatchSet) -> usize {
        self.set_root(id, RootKind::Project, root, set)
    }

    /// `root` is canonical. Only the project's own root gets its `.kodare/` and Git watches.
    pub fn set_root(&self, id: &str, kind: RootKind, root: &Path, set: WatchSet) -> usize {
        self.set_root_if(id, kind, root, set, || true).unwrap_or(0)
    }

    /// `None`, and nothing changed, when `current()` says no. It is asked under the core's own lock
    /// right before the set is applied, so check and inotify calls are atomic without the caller's
    /// lock being held across them. `current` must not take a lock that is held while calling into
    /// the core.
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
            // Not through a link: the registry refuses a linked `.kodare` too.
            if std::fs::symlink_metadata(&kodare).is_ok_and(|m| m.is_dir()) {
                let pictures = kodare.join(PICTURES_DIR);
                if std::fs::symlink_metadata(&pictures).is_ok_and(|m| m.is_dir()) {
                    set.dirs
                        .entry(pictures)
                        .or_insert_with(|| vec![format!("{KODARE_DIR}/{PICTURES_DIR}")]);
                }
                set.dirs
                    .entry(kodare)
                    .or_insert_with(|| vec![KODARE_DIR.to_owned()]);
            }
            // The repository may be above the root, or named by a worktree's or submodule's `.git`
            // file.
            for (path, wire) in git_watch_dirs(root) {
                if !set.dirs.contains_key(&path) {
                    set.git_only.insert(path.clone());
                    set.dirs.insert(path, vec![wire]);
                }
            }
        }
        let key: Key = (id.to_owned(), kind);
        let mut inner = lock(&self.inner);
        if !current() {
            return None;
        }
        let mut watcher = lock(&self.watcher);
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
                // Renews a watch the kernel dropped (a recreated folder).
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

    /// Both its roots, its decisions and its tasks folder.
    pub fn remove(&self, id: &str) {
        self.remove_root(id, RootKind::Project);
        self.remove_root(id, RootKind::AiWorkspace);
        self.release_folder(id, DECISIONS_DIR);
        self.release_folder(id, TASKS_DIR);
    }

    /// The backend's own watch on `folder` of the AI workspace. `resolve` says where that is and is
    /// asked again whenever it may have changed. Neither a set of the page nor [`WatchCore::clear`]
    /// touches it. Replaces an earlier resolver.
    ///
    /// Only when `open()`, asked as in [`WatchCore::set_root_if`], says yes: a project closed
    /// meanwhile is not watched again, as its close releases the folder under the same lock
    /// afterwards.
    pub fn hold_folder(
        &self,
        id: &str,
        folder: &'static str,
        resolve: AiwsResolver,
        open: impl FnOnce() -> bool,
    ) {
        let k = key(id, folder);
        {
            let mut inner = lock(&self.inner);
            if !open() {
                return;
            }
            match inner.folders.get_mut(&k) {
                Some(d) => d.resolve = Arc::clone(&resolve),
                None => {
                    inner.folders.insert(
                        k.clone(),
                        FolderWatch {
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

    /// Forgets its hook too.
    pub fn release_folder(&self, id: &str, folder: &'static str) {
        let k = key(id, folder);
        let mut inner = lock(&self.inner);
        inner.folder_hooks.remove(&k);
        if let Some(d) = inner.folders.remove(&k) {
            let mut watcher = lock(&self.watcher);
            for dir in &d.held {
                remove(&mut inner, &mut watcher, dir);
            }
        }
    }

    /// Replaces an earlier hook; ends with [`WatchCore::release_folder`].
    pub fn on_folder(&self, id: &str, folder: &'static str, hook: FolderHook) {
        lock(&self.inner).folder_hooks.insert(key(id, folder), hook);
    }

    /// For the tests: its canonical target.
    pub fn folder_watched(&self, id: &str, folder: &'static str) -> Option<PathBuf> {
        let inner = lock(&self.inner);
        let d = inner.folders.get(&key(id, folder))?;
        d.located
            .as_ref()?
            .folder
            .clone()
            .filter(|f| d.held.contains(f) && !inner.dead.contains(f))
    }

    pub fn remove_root(&self, id: &str, kind: RootKind) {
        self.remove_root_if(id, kind, || true);
    }

    /// `current` as in [`WatchCore::set_root_if`].
    pub fn remove_root_if(&self, id: &str, kind: RootKind, current: impl FnOnce() -> bool) {
        let mut inner = lock(&self.inner);
        if !current() {
            return;
        }
        if let Some(project) = inner.projects.remove(&(id.to_owned(), kind)) {
            let mut watcher = lock(&self.watcher);
            for dir in &project.held {
                remove(&mut inner, &mut watcher, dir);
            }
        }
    }

    /// For a reloading page, which sends its sets again; the global watch stays.
    pub fn clear(&self) {
        let keys: Vec<Key> = lock(&self.inner).projects.keys().cloned().collect();
        for (id, kind) in keys {
            self.remove_root(&id, kind);
        }
    }

    /// Canonical, so a project showing the same folder shares the watch. Called again until the
    /// folder exists.
    pub fn watch_global(&self, dir: &Path) {
        let mut inner = lock(&self.inner);
        if inner.global_dir.is_some() {
            return;
        }
        let Ok(dir) = dir.canonical() else {
            return;
        };
        let mut watcher = lock(&self.watcher);
        if add(&mut inner, &mut watcher, &dir) {
            inner.global_dir = Some(dir);
        }
        follow_global_target(&mut inner, &mut watcher);
    }

    pub fn watched(&self) -> BTreeSet<PathBuf> {
        let inner = lock(&self.inner);
        inner
            .counts
            .keys()
            .filter(|d| !inner.dead.contains(*d))
            .cloned()
            .collect()
    }
}

/// False when it cannot be watched. On Windows the identity is taken before the watch begins, so a
/// folder replaced in between is found out.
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

/// The AI workspace folder must resolve inside the root. The entry is watched at its target when
/// that is a folder inside the AI workspace; a link out of it is not followed.
fn locate(place: &AiwsPlace, name: &'static str) -> Option<Located> {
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

/// Like [`add`], and watches a folder again that the kernel had dropped and that is back.
fn add_live(inner: &mut Inner, watcher: &mut RecommendedWatcher, dir: &Path) -> bool {
    if !add(inner, watcher, dir) {
        return false;
    }
    if inner.dead.contains(dir) && dir.is_dir() && start_watch(inner, watcher, dir) {
        inner.dead.remove(dir);
    }
    true
}

/// Moves the watch if the folder moved. Asks the resolver outside the lock, as it reads settings. The new folders are counted before the
/// old ones are released, so a folder in both keeps its watch.
fn refresh_folder(inner: &Mutex<Inner>, watcher: &Mutex<RecommendedWatcher>, id: &FolderKey) {
    let resolve = {
        let inner = lock(inner);
        match inner.folders.get(id) {
            Some(d) => Arc::clone(&d.resolve),
            None => return,
        }
    };
    let located = resolve().as_ref().and_then(|p| locate(p, id.1));
    let mut inner = lock(inner);
    // Released or given another resolver meanwhile: that call places it.
    if !inner
        .folders
        .get(id)
        .is_some_and(|d| Arc::ptr_eq(&d.resolve, &resolve))
    {
        return;
    }
    let mut watcher = lock(watcher);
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
    let Some(d) = inner.folders.get_mut(id) else {
        return;
    };
    let moved = d.located != located;
    let old = std::mem::replace(&mut d.held, held);
    d.located = located;
    for dir in &old {
        remove(&mut inner, &mut watcher, dir);
    }
    // The consumer lists it again. Called outside the locks.
    let hook = moved.then(|| inner.folder_hooks.get(id).cloned()).flatten();
    drop(watcher);
    drop(inner);
    if let Some(hook) = hook {
        hook(&FolderChange {
            folder: true,
            ..FolderChange::default()
        });
    }
}

/// Of the link's target; follows the link when it changes.
fn follow_global_target(inner: &mut Inner, watcher: &mut RecommendedWatcher) {
    let Some(dir) = inner.global_dir.clone() else {
        return;
    };
    let file = global_settings_path(&dir);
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

/// Reads, opens and closes without writing are not changes.
fn is_change(kind: &EventKind) -> bool {
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) => true,
        EventKind::Modify(ModifyKind::Metadata(_)) => false,
        EventKind::Modify(_) => true,
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => true,
        _ => false,
    }
}

/// [`DEBOUNCE`] runs from the first event of a batch.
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
            let mut inner = lock(inner);
            follow_watched_dirs(&mut inner, watcher, &signals);
            let (batch, effects) = batch_of(&inner, &signals);
            if batch.global_settings {
                follow_global_target(&mut inner, &mut lock(watcher));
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
        let hooks: Vec<(FolderHook, FolderChange)> = {
            let inner = lock(inner);
            effects
                .changes
                .into_iter()
                .filter_map(|(id, change)| {
                    inner.folder_hooks.get(&id).map(|h| (Arc::clone(h), change))
                })
                .collect()
        };
        for (hook, change) in hooks {
            hook(&change);
        }
    }
}

/// What a batch means for the backend's own watches.
#[derive(Default)]
struct FolderEffects {
    changes: HashMap<FolderKey, FolderChange>,
    refresh: BTreeSet<FolderKey>,
}

/// Wire paths go to `per_project`, changes to `effects`.
fn folders_of<'a>(
    inner: &'a Inner,
    path: &Path,
    per_project: &mut HashMap<(&'a str, RootKind), BTreeSet<String>>,
    effects: &mut FolderEffects,
) {
    for (id, d) in &inner.folders {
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

/// A watched folder that went away is dropped, as its watch would follow it elsewhere; one that
/// came back is watched again.
fn follow_watched_dirs(inner: &mut Inner, watcher: &Mutex<RecommendedWatcher>, signals: &[Signal]) {
    let mut watcher = lock(watcher);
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
    // Windows: a folder that is no longer the one at its path was moved away or replaced;
    // `batch_of` leaves out its events.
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

/// Windows: an event from a watched folder that was moved away, or a folder's own modification (its
/// write time changes with its contents, which its own watch reports).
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

fn batch_of(inner: &Inner, signals: &[Signal]) -> (WatchBatch, FolderEffects) {
    let mut per_project: HashMap<(&str, RootKind), BTreeSet<String>> = HashMap::new();
    let mut effects = FolderEffects::default();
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
                    && path.file_name() == Some(SETTINGS_FILE.as_ref())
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
            folders_of(inner, path, &mut per_project, &mut effects);
        }
    }
    let total: usize = per_project.values().map(BTreeSet::len).sum();
    if total > MAX_BATCH {
        rescan = true;
    }
    // The AI workspace setting may have changed, and a lost event may have been the entry's.
    for ((id, kind), paths) in &per_project {
        if kind.is_project()
            && paths
                .iter()
                .any(|p| p == PROJECT_SETTINGS_WIRE || p == SHARED_CONFIG_WIRE)
        {
            effects
                .refresh
                .extend(inner.folders.keys().filter(|k| k.0 == *id).cloned());
        }
    }
    if rescan || global_settings {
        effects.refresh.extend(inner.folders.keys().cloned());
    }
    if rescan {
        for id in inner.folders.keys() {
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

/// The wire paths under which `path` concerns `project`: only for folders this project watches
/// (nested projects get no noise from each other), under each name the page uses for the folder,
/// and for a linked document's target the document's own path.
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
            // Possibly outside the root: reported under its `.git/…` name, state only.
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
        // The watched folder itself was deleted or moved away.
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

/// What reflects the repository's state; everything else in `.git` (objects, logs, lock files,
/// `FETCH_HEAD`) is noise.
const GIT_STATE: &[&str] = &[
    "HEAD",
    "index",
    // The remotes.
    "config",
    "packed-refs",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply",
];
const GIT_DIR: &str = ".git";
const WORKTREES: &str = "worktrees";
/// Of one worktree record: its branch, where it is, its lock.
const WORKTREE_STATE: &[&str] = &["HEAD", "locked", "gitdir"];
/// Per repository.
const MAX_WORKTREE_DIRS: usize = 64;

/// `rel`: `.git/…`; refs at any depth.
fn git_state(rel: &Path) -> bool {
    let rest: Vec<_> = rel.components().skip(1).map(|c| c.as_os_str()).collect();
    match rest.as_slice() {
        // `git worktree add/remove/lock/prune`, or a linked worktree's branch.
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

/// Per repository: nested branch names and remotes.
const MAX_REF_DIRS: usize = 256;

fn real_dir(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
}

/// Owned by the user Kodare runs as: a `.git` another local user placed above the project
/// (`/tmp/.git`, `C:\.git`, as in CVE-2022-24765) is not used.
fn own_dir(p: &Path) -> bool {
    real_dir(p) && kodare_core::platform::os::owned_by_me(p)
}

/// Per ref folder.
const MAX_REF_ENTRIES: usize = 2_000;

/// The folders to watch for the Git source, with their `.git/…` names: the Git folder (for a
/// worktree also the common one) and the ref folders. The repository is the first `.git` from
/// `root` upwards: a real folder, or a file naming a folder that holds a `HEAD`. No links are
/// followed into ref folders.
pub fn git_watch_dirs(root: &Path) -> Vec<(PathBuf, String)> {
    let Some(git_dir) = find_git_dir(root) else {
        return Vec::new();
    };
    let common = kodare_core::platform::os::canonicalize(gitdir::common_dir(&git_dir))
        .ok()
        .filter(|c| own_dir(c) && c.join("refs").is_dir())
        .unwrap_or_else(|| git_dir.clone());
    let mut out = vec![(git_dir.clone(), GIT_DIR.to_owned())];
    if common != git_dir {
        out.push((common.clone(), GIT_DIR.to_owned()));
    }
    // No links are followed. A project that is itself a linked worktree has its record watched as
    // its Git folder already: the first entry wins.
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

/// At most 64 levels up.
fn find_git_dir(root: &Path) -> Option<PathBuf> {
    let mut dir = Some(root);
    for _ in 0..64 {
        let d = dir?;
        let dot = d.join(GIT_DIR);
        match std::fs::symlink_metadata(&dot) {
            Ok(m) if m.is_dir() => return own_dir(&dot).then_some(dot),
            Ok(m) if m.is_file() => {
                let git_dir = kodare_core::platform::os::canonicalize(gitdir::git_dir(d)?).ok()?;
                return (own_dir(&git_dir) && git_dir.join("HEAD").is_file()).then_some(git_dir);
            }
            _ => {}
        }
        dir = d.parent();
    }
    None
}

/// Kodare's own records and temporary files in `.kodare/`, and `prompts/`. Reported are the folder
/// itself (it comes and goes in the root's list), `settings.json`, `config.json`, Markdown, and the folders of an AI workspace there (names
/// without a dot) with everything in them.
fn ignored(rel: &Path) -> bool {
    let mut parts = rel.components();
    match parts.next() {
        Some(first) if first.as_os_str() == KODARE_DIR => {
            let Some(second) = parts.next() else {
                return false;
            };
            let name = second.as_os_str();
            if parts.next().is_some() {
                name == crate::managed::init_prompt::PROMPTS_DIR
            } else {
                let folder = !crate::os_bytes::bytes(name).contains(&b'.')
                    && name != crate::aiws::lock::LOCK_FILE
                    && name != crate::managed::init_prompt::PROMPTS_DIR;
                !(folder
                    || name == SETTINGS_FILE
                    || name == SHARED_CONFIG_FILE
                    || Path::new(name).extension().is_some_and(|e| e == "md"))
            }
        }
        None => true,
        _ => false,
    }
}

/// Resolves wire paths through the guard; those that do not resolve are skipped.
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
        // Its events name this file.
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

/// The core and the page's channel.
pub struct Watches {
    /// Or why it did not start.
    core: Result<Arc<WatchCore>, String>,
    channel: Arc<Mutex<Option<Channel<WatchBatch>>>>,
    side: Arc<Mutex<Option<Channel<WatchBatch>>>>,
    /// The newest `watch_set` call per project and root: an older one finishing later is dropped.
    /// Numbered from one counter for the app's life, so a call from before a project was closed
    /// never matches the reopened project's newest.
    generations: Arc<Mutex<HashMap<Key, u64>>>,
    next_generation: std::sync::atomic::AtomicU64,
    /// Told before the page when the global settings file changed or events were lost.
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
                if let Some(hook) = lock(&hook).as_ref() {
                    hook();
                }
            }
            if let Some(channel) = lock(&sending_side).as_ref() {
                let _ = channel.send(batch.clone());
            }
            if let Some(channel) = lock(&sending).as_ref() {
                let _ = channel.send(batch);
            }
        })
        .map(Arc::new)
        .map_err(|e| e.to_string());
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
    pub fn on_global_settings(&self, hook: impl Fn() + Send + Sync + 'static) {
        *lock(&self.global_hook) = Some(Box::new(hook));
    }

    /// The Documents window's receiver of the same batches; the main window's sets include its
    /// documents. A later call replaces it.
    pub fn listen_side(&self, channel: Channel<WatchBatch>) {
        *lock(&self.side) = Some(channel);
    }

    /// Its page is (re)loading, or the window closed.
    pub fn side_gone(&self) {
        *lock(&self.side) = None;
    }

    /// The page sends its watch sets again.
    pub fn page_loading(&self) {
        *lock(&self.channel) = None;
        lock(&self.generations).clear();
        if let Ok(core) = &self.core {
            core.clear();
        }
    }

    /// The generations go before the watches: a `watch_set` finishing later checks its generation
    /// under the core's lock right before applying, so it either sees it gone or is applied before
    /// `core.remove`. No new one can come in between: session ids are never reused and the registry
    /// has let the project go.
    pub fn remove_project(&self, id: &str) {
        lock(&self.generations).retain(|(project, _), _| project != id);
        if let Ok(core) = &self.core {
            core.remove(id);
        }
    }

    /// Places or moves the backend's own watches where the AI workspace is now. Called when the
    /// project opens and whenever the AI workspace may have changed. The registry is asked under
    /// the core's lock right before the watch is held, so a project closed meanwhile is not watched
    /// again.
    pub fn sync_decisions(&self, registry: &Registry, id: &str) {
        let Ok(core) = &self.core else {
            return;
        };
        let (Ok(root), Ok(project_id)) = (registry.root(id), registry.project_id(id)) else {
            return;
        };
        let resolve: AiwsResolver = Arc::new(move || {
            crate::aiws::context(&root, &project_id)
                .base
                .as_ref()
                .map(AiwsPlace::from)
        });
        let open = || registry.root(id).is_ok();
        core.hold_folder(id, DECISIONS_DIR, Arc::clone(&resolve), open);
        // On the same AI workspace.
        core.hold_folder(id, TASKS_DIR, resolve, open);
    }

    pub fn on_decisions(&self, id: &str, hook: FolderHook) {
        if let Ok(core) = &self.core {
            core.on_folder(id, DECISIONS_DIR, hook);
        }
    }

    pub fn on_tasks(&self, id: &str, hook: FolderHook) {
        if let Ok(core) = &self.core {
            core.on_folder(id, TASKS_DIR, hook);
        }
    }

    /// It may be created after start-up.
    pub fn watch_global(&self) {
        if let (Ok(core), Some(dir)) = (&self.core, crate::paths::config_dir()) {
            core.watch_global(&dir);
        }
    }
}

#[tauri::command]
pub fn watch_listen(watches: tauri::State<'_, Watches>, on_change: Channel<WatchBatch>) {
    *lock(&watches.channel) = Some(on_change);
    watches.watch_global();
}

/// Replaces the watch set of project `id`'s root: folders `dirs` and the parent folders of `files`.
/// Resolves to how many folders could not be watched; `Unavailable` when watching cannot work at
/// all. An AI workspace that cannot be used now is refused and its watches end.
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
    let core = watches
        .core
        .as_ref()
        .map_err(|why| AppError::Unavailable(format!("file watching could not start: {why}")))?;
    let generation = watches
        .next_generation
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    {
        // Asked again under the lock `remove_project` takes: a close before this point is seen
        // here, one after it removes this generation. Held only for the map, never across inotify
        // calls, so no async worker waits here for another set.
        let mut generations = lock(&watches.generations);
        if registry.root(&id).is_err() {
            return Ok(0);
        }
        generations.insert((id.clone(), kind), generation);
    }
    // Up to 10 000 inotify calls: off the async runtime. The set is dropped when a newer call came
    // in or the project closed, checked under the core's lock right before it is applied.
    let core = Arc::clone(core);
    let generations = Arc::clone(&watches.generations);
    let project_key = id.clone();
    let unwatched = crate::proc::blocking(move || {
        let key: Key = (id.clone(), kind);
        let current = || lock(&generations).get(&key) == Some(&generation);
        let selected = crate::aiws::select_root(&project, kind, Access::Read, || {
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
    .await??;
    let Some(unwatched) = unwatched else {
        return Ok(0);
    };
    watches.watch_global();
    // The page sends this set again when the AI workspace changed: the backend's own watches
    // follow.
    if kind == RootKind::AiWorkspace {
        watches.sync_decisions(&registry, &project_key);
    }
    Ok(unwatched)
}

#[cfg(all(test, unix))]
mod commondir_tests {
    use super::*;
    use std::sync::mpsc;

    /// A repository at `top` whose `.git/commondir` is `plant(path)`, and a second real Git folder
    /// `shared`.
    fn watched(plant: impl FnOnce(&Path, &Path)) -> Option<Vec<(PathBuf, String)>> {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().canonical().unwrap();
        let git = top.join(".git");
        std::fs::create_dir_all(git.join("refs")).unwrap();
        std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let shared = top.join("shared");
        std::fs::create_dir_all(shared.join("refs")).unwrap();
        plant(&git.join("commondir"), &shared);
        let (tx, rx) = mpsc::channel();
        let root = top.clone();
        std::thread::spawn(move || {
            let _ = tx.send(git_watch_dirs(&root));
        });
        let out = rx.recv_timeout(Duration::from_secs(5)).ok();
        if out.is_none() {
            // Release a reader blocked on the FIFO, so that the thread ends.
            let _ = std::fs::OpenOptions::new()
                .write(true)
                .open(git.join("commondir"));
        }
        out
    }

    #[test]
    fn only_a_small_regular_commondir_names_a_folder_to_watch() {
        type Plant = fn(&Path, &Path);
        let cases: [(&str, usize, Plant); 4] = [
            ("a small file", 2, |p, shared| {
                std::fs::write(p, shared.to_str().unwrap()).unwrap()
            }),
            ("a pipe, which would block", 1, |p, _| {
                kodare_testkit::fifo(p)
            }),
            ("a link", 1, |p, shared| {
                let real = shared.join("real-commondir");
                std::fs::write(&real, shared.to_str().unwrap()).unwrap();
                std::os::unix::fs::symlink(real, p).unwrap();
            }),
            ("too large", 1, |p, shared| {
                let mut text = shared.to_str().unwrap().to_owned();
                text.push_str(&" ".repeat(8192));
                std::fs::write(p, text).unwrap();
            }),
        ];
        for (what, folders, plant) in cases {
            let out = watched(plant).unwrap_or_else(|| panic!("{what}: blocked"));
            let git = out.iter().filter(|(_, w)| w == GIT_DIR).count();
            assert_eq!(git, folders, "{what}");
        }
    }
}
