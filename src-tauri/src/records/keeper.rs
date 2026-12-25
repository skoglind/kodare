//! The worker of the decisions and the tasks state: one thread per open project derives the folder
//! after changes, runs the archive pass, keeps the latest derivation and sends an update when
//! anything changed.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime};

use super::{Locator, Place};
use crate::error::{AppError, AppResult};
use crate::files::watch::{FolderChange, FolderHook};

/// After the last reported change: one update for an agent writing several files.
const DEBOUNCE: Duration = Duration::from_millis(300);
/// After the first change of a burst, so a steady stream of writes still updates.
const MAX_DELAY: Duration = Duration::from_secs(1);
/// Added to `recheckAfterMs`, so the file is no longer young when it is read again.
const RECHECK_MARGIN: Duration = Duration::from_millis(50);
/// The longest wait before looking again for what is due by age: a setting may have changed.
const ARCHIVE_RECHECK: Duration = Duration::from_secs(6 * 3600);

pub struct Pass {
    /// By age.
    pub next_due: Option<Duration>,
    /// It moved something: derive again.
    pub changed: bool,
}

/// Written once the update is sent: an `fsync` can take many seconds on a busy disk.
pub type AfterSend = Box<dyn FnOnce() + Send>;

pub trait Kind: Send + Sync + 'static {
    /// Names the worker thread and its diagnostics.
    const NAME: &'static str;
    /// Compared whole to decide whether anything changed.
    type Derived: PartialEq + Send;
    type Summary: Clone + Send;
    type Update;
    type Archiver: Clone + Send + Sync;

    fn derive(&self, place: Place, now: SystemTime) -> (Self::Derived, Option<AfterSend>);
    /// None when there is nothing to archive from: the folder is unavailable.
    fn archive(
        &self,
        archiver: &Self::Archiver,
        derived: &Self::Derived,
        now: SystemTime,
    ) -> Option<Pass>;
    /// Milliseconds, when the derivation saw a file being written.
    fn recheck_after_ms(derived: &Self::Derived) -> Option<u64>;
    fn summarise(derived: &Self::Derived, revision: u64) -> Self::Summary;
    fn revision(summary: &Self::Summary) -> u64;
    fn update(id: &str, summary: Self::Summary) -> Self::Update;
}

#[derive(Default)]
struct Sched {
    /// Of the current burst.
    first: Option<Instant>,
    due: Option<Instant>,
    closed: bool,
}

pub struct Latest<K: Kind> {
    pub derived: K::Derived,
    pub summary: K::Summary,
}

pub struct Project<K: Kind> {
    id: String,
    pub locate: Mutex<Locator>,
    sched: Mutex<Sched>,
    wake: Condvar,
    pub latest: Mutex<Option<Latest<K>>>,
    /// One derivation at a time, so revisions come in order.
    deriving: Mutex<()>,
    /// None: nothing is archived.
    archiver: Mutex<Option<K::Archiver>>,
}

impl<K: Kind> Project<K> {
    /// [`DEBOUNCE`] after the last change, at most [`MAX_DELAY`] after the first.
    fn poke(&self) {
        let mut s = lock(&self.sched);
        let now = Instant::now();
        let first = *s.first.get_or_insert(now);
        s.due = Some((now + DEBOUNCE).min(first + MAX_DELAY));
        self.wake.notify_all();
    }

    /// At `at`, or earlier when already due earlier.
    fn schedule_at(&self, at: Instant) {
        let mut s = lock(&self.sched);
        if s.due.is_none_or(|d| at < d) {
            s.due = Some(at);
        }
        self.wake.notify_all();
    }

    fn close(&self) {
        lock(&self.sched).closed = true;
        self.wake.notify_all();
    }

    fn closed(&self) -> bool {
        lock(&self.sched).closed
    }

    /// False once the project closed.
    fn wait_due(&self) -> bool {
        let mut s = lock(&self.sched);
        loop {
            if s.closed {
                return false;
            }
            match s.due {
                None => s = self.wake.wait(s).unwrap_or_else(|e| e.into_inner()),
                Some(due) => {
                    let now = Instant::now();
                    if now >= due {
                        s.due = None;
                        s.first = None;
                        return true;
                    }
                    s = self
                        .wake
                        .wait_timeout(s, due - now)
                        .unwrap_or_else(|e| e.into_inner())
                        .0;
                }
            }
        }
    }
}

type Sink<U> = Box<dyn Fn(U) + Send + Sync>;

struct Shared<K: Kind> {
    projects: Mutex<HashMap<String, Arc<Project<K>>>>,
    kind: K,
    sink: Sink<K::Update>,
}

impl<K: Kind> Shared<K> {
    /// Returns the summary and when to derive again.
    fn run(&self, project: &Project<K>) -> (K::Summary, Option<Duration>) {
        let _one = lock(&project.deriving);
        let locate = Arc::clone(&lock(&project.locate));
        let (mut derived, mut after_send) = self.kind.derive(locate(), SystemTime::now());
        // What the archive pass moved leaves the folder before the update is sent.
        let mut archive_due = None;
        let archiver = lock(&project.archiver).clone();
        if let Some(pass) =
            archiver.and_then(|archiver| self.kind.archive(&archiver, &derived, SystemTime::now()))
        {
            archive_due = pass.next_due.map(|d| d.min(ARCHIVE_RECHECK));
            if pass.changed {
                if let Some(write) = after_send.take() {
                    // The next derivation reads what this one writes.
                    write();
                }
                (derived, after_send) = self.kind.derive(locate(), SystemTime::now());
            }
        }
        let recheck = K::recheck_after_ms(&derived).map(Duration::from_millis);
        let recheck = match (recheck, archive_due) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let (summary, changed) = {
            let mut latest = lock(&project.latest);
            match latest.as_ref() {
                Some(l) if l.derived == derived => (l.summary.clone(), false),
                previous => {
                    let revision = previous.map_or(1, |l| K::revision(&l.summary) + 1);
                    let summary = K::summarise(&derived, revision);
                    *latest = Some(Latest {
                        derived,
                        summary: summary.clone(),
                    });
                    (summary, true)
                }
            }
        };
        if changed && !project.closed() {
            (self.sink)(K::update(&project.id, summary.clone()));
        }
        if let Some(write) = after_send {
            write();
        }
        (summary, recheck)
    }

    fn work(&self, project: &Project<K>) {
        while project.wait_due() {
            let (_, recheck) = self.run(project);
            if let Some(after) = recheck {
                project.schedule_at(Instant::now() + after + RECHECK_MARGIN);
            }
        }
    }
}

/// Free of Tauri, so it is tested on its own.
pub struct Keeper<K: Kind> {
    shared: Arc<Shared<K>>,
}

impl<K: Kind> Keeper<K> {
    /// `sink` hears every update, on the workers' threads.
    pub fn new(kind: K, sink: impl Fn(K::Update) + Send + Sync + 'static) -> Self {
        Self {
            shared: Arc::new(Shared {
                projects: Mutex::new(HashMap::new()),
                kind,
                sink: Box::new(sink),
            }),
        }
    }

    pub fn kind(&self) -> &K {
        &self.shared.kind
    }

    /// Derived at once, in the background; an open project gets the new locator. Returns the hook
    /// for the watch.
    pub fn open(&self, id: &str, locate: Locator) -> FolderHook {
        let mut projects = lock(&self.shared.projects);
        let project = match projects.get(id) {
            Some(p) => {
                *lock(&p.locate) = locate;
                Arc::clone(p)
            }
            None => {
                let p = Arc::new(Project {
                    id: id.to_owned(),
                    locate: Mutex::new(locate),
                    sched: Mutex::new(Sched::default()),
                    wake: Condvar::new(),
                    latest: Mutex::new(None),
                    deriving: Mutex::new(()),
                    archiver: Mutex::new(None),
                });
                let (shared, worker) = (Arc::clone(&self.shared), Arc::clone(&p));
                let spawned = std::thread::Builder::new()
                    .name(format!("kodare-{}", K::NAME))
                    .spawn(move || shared.work(&worker));
                if let Err(e) = spawned {
                    // Without a worker the state is derived on request only.
                    crate::diag_warn!(K::NAME, "kodare: the {} worker did not start: {e}", K::NAME);
                }
                projects.insert(id.to_owned(), Arc::clone(&p));
                p
            }
        };
        drop(projects);
        project.schedule_at(Instant::now());
        let weak: Weak<Project<K>> = Arc::downgrade(&project);
        Arc::new(move |_change: &FolderChange| {
            // Every kind of change lists the whole folder again.
            if let Some(p) = weak.upgrade() {
                p.poke();
            }
        })
    }

    /// Derives again; nothing when the project is not open.
    pub fn set_archiver(&self, id: &str, archiver: K::Archiver) {
        if let Some(p) = self.project(id) {
            *lock(&p.archiver) = Some(archiver);
            p.schedule_at(Instant::now());
        }
    }

    pub fn close(&self, id: &str) {
        if let Some(p) = lock(&self.shared.projects).remove(id) {
            p.close();
        }
    }

    pub fn is_open(&self, id: &str) -> bool {
        lock(&self.shared.projects).contains_key(id)
    }

    /// Derives after the debounce.
    pub fn changed(&self, id: &str) {
        if let Some(p) = self.project(id) {
            p.poke();
        }
    }

    pub fn project(&self, id: &str) -> Option<Arc<Project<K>>> {
        lock(&self.shared.projects).get(id).cloned()
    }

    /// The latest derivation, or one made now. Blocks: call it off the async runtime.
    pub fn summary(&self, id: &str) -> AppResult<K::Summary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        if let Some(l) = lock(&project.latest).as_ref() {
            return Ok(l.summary.clone());
        }
        Ok(self.shared.run(&project).0)
    }

    /// Sends an update if anything changed. Blocks: call it off the async runtime.
    pub fn refresh_now(&self, id: &str) -> AppResult<K::Summary> {
        let project = self.project(id).ok_or(AppError::UnknownProject)?;
        let (summary, recheck) = self.shared.run(&project);
        if let Some(after) = recheck {
            project.schedule_at(Instant::now() + after + RECHECK_MARGIN);
        }
        Ok(summary)
    }
}

impl<K: Kind> Drop for Keeper<K> {
    fn drop(&mut self) {
        for (_, p) in lock(&self.shared.projects).drain() {
            p.close();
        }
    }
}
