//! Web-process crashes, hangs and unclean exits (T-INV-16, STAB-03).
//!
//! - **The page stops**: WebKitGTK emits `web-process-terminated` on the window's WebKitWebView when its web process
//!   crashed or went over its memory limit. The event goes to the local log ([`crate::diagnostics`]); for the main
//!   window the terminals are ended (the new page cannot reach them, and their programs would run on unseen) and the
//!   page is reloaded, and the new page's `run_status` tells it what happened, so it shows a notice. The Decision Inbox
//!   window is logged and reloaded the same way, without a notice. A page that stops more than [`RELOAD_LIMIT`] times
//!   within [`RELOAD_WINDOW`] is not reloaded again (logged): a page that crashes while it loads would loop. A window
//!   whose close has finished is never reloaded.
//! - **The page hangs**: WebKitGTK ≥ 2.34 sets `is-web-process-responsive` to false while the web process does not
//!   answer. That and the recovery are logged; nothing is forced (a held close is handled by the heartbeat, J2).
//! - **The running marker**: `<state>/kodare/running.<D-Bus name>.json` (state: `$XDG_STATE_HOME` when absolute, else
//!   `$HOME/.local/state`; the folder 0700, the file 0600 through an exclusively created temporary file and a rename)
//!   is written at start and removed when the app exits (`RunEvent::Exit`, or the session end's watchdog exit). A
//!   marker left behind means the last run ended otherwise — a crash, a kill, a power loss — and the next start tells
//!   the page once (`run_status`): "Kodare did not close properly", with Copy diagnostics and the drafts. A marker whose
//!   process still runs this program is another instance's and is not reported. The D-Bus name ([`crate::cli::dbus_id`])
//!   keeps a development build's or an E2E run's marker apart from an installed Kodare's.
//! - **A session end that loses text** (logout, shutdown, SIGTERM; S-B5): nothing can be asked then, and without drafts
//!   (opt-in: D-144, DEC-000015) unsaved documents are lost. The page reports how many (`run_unsaved_lost`), and the
//!   exit leaves the marker with that count (`ended`) instead of removing it, so the next start says so.
//! - **The drafts offer** is made once (DEC-000015 `drafts_default`: off by default, offered once in the message after
//!   a crash): `run_drafts_offered` records it as the empty file `drafts-offered` beside the marker.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime, WebviewWindow};

use crate::error::{AppError, AppResult};

/// How many page ends within [`RELOAD_WINDOW`] are reloaded; the next one is not.
pub const RELOAD_LIMIT: usize = 3;
pub const RELOAD_WINDOW: Duration = Duration::from_secs(60);
/// The file that records that drafts were offered (DEC-000015).
pub const OFFERED_NAME: &str = "drafts-offered";
/// A marker is a few numbers; anything larger is not read.
const MARKER_MAX: u64 = 4096;

/// What the marker holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerFile {
    pub pid: u32,
    /// When the run started, milliseconds since the epoch.
    #[serde(default)]
    pub started_ms: u64,
    #[serde(default)]
    pub version: String,
    /// Written at a deliberate exit (a session end that lost unsaved documents), not at start.
    #[serde(default)]
    pub ended: bool,
    /// Unsaved documents lost at that session end.
    #[serde(default)]
    pub lost_unsaved: u32,
}

/// How the previous run ended, when the page should hear about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviousEnd {
    /// It never reached its exit: a crash, a kill, a power loss.
    Unclean,
    /// A logout, shutdown or signal closed it with unsaved documents that were not kept as drafts.
    SessionEnd,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousRun {
    pub end: PreviousEnd,
    /// When it started (milliseconds since the epoch; 0: not known).
    pub started_ms: u64,
    /// Its version (empty: not known).
    pub version: String,
    /// Unsaved documents lost at a session end (0 after an unclean end: not known).
    pub lost_unsaved: u32,
}

/// The main window's page stopped and was reloaded in this run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageEnd {
    /// WebKit's reason: `crashed`, `exceeded-memory-limit`, `terminated-by-api`, or `unknown`.
    pub reason: String,
    /// When, milliseconds since the epoch.
    pub at_ms: u64,
}

/// `run_status`: what the page is told once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStatus {
    pub previous: Option<PreviousRun>,
    pub page_end: Option<PageEnd>,
    /// Drafts were offered before (DEC-000015: once).
    pub drafts_offered: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The running marker of one instance name in Kodare's state folder.
#[derive(Debug, Clone)]
pub struct Marker {
    dir: PathBuf,
    name: String,
}

impl Marker {
    /// For this user (`$XDG_STATE_HOME/kodare`, else `$HOME/.local/state/kodare`); none without either.
    pub fn system(instance: &str) -> Option<Self> {
        Self::from_env(
            std::env::var_os("XDG_STATE_HOME").map(PathBuf::from),
            std::env::var_os("HOME").map(PathBuf::from),
            instance,
        )
    }

    pub fn from_env(
        state_home: Option<PathBuf>,
        home: Option<PathBuf>,
        instance: &str,
    ) -> Option<Self> {
        let state = match state_home.filter(|p| p.is_absolute()) {
            Some(p) => p,
            None => home.filter(|p| p.is_absolute())?.join(".local/state"),
        };
        Some(Self::at(state.join("kodare"), instance))
    }

    /// The marker of `instance` in `dir` (only letters, digits, `.`, `_` and `-` of the name are kept).
    pub fn at(dir: PathBuf, instance: &str) -> Self {
        let safe: String = instance
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        Marker {
            dir,
            name: format!("running.{safe}.json"),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(&self.name)
    }

    /// `None`: no marker. `Some(None)`: a marker that cannot be read (a link, too large, not JSON) — still a sign
    /// that the run did not end cleanly.
    pub fn read(&self) -> Option<Option<MarkerFile>> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.path())
        {
            Err(e) if e.kind() == ErrorKind::NotFound => return None,
            Err(_) => return Some(None),
            Ok(f) => f,
        };
        let mut bytes = Vec::new();
        if file.take(MARKER_MAX + 1).read_to_end(&mut bytes).is_err()
            || bytes.len() as u64 > MARKER_MAX
        {
            return Some(None);
        }
        Some(serde_json::from_slice(&bytes).ok())
    }

    /// Writes `marker` (replacing the old one) through a temporary file, 0600 in a 0700 folder.
    pub fn write(&self, marker: &MarkerFile) -> io::Result<()> {
        private_dir(&self.dir)?;
        let bytes = serde_json::to_vec(marker).map_err(io::Error::other)?;
        let tmp = self.dir.join(format!(
            ".{}.{}.tmp",
            self.name,
            uuid::Uuid::new_v4().simple()
        ));
        let result = (|| {
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&tmp)?;
            f.set_permissions(fs::Permissions::from_mode(0o600))?;
            f.write_all(&bytes)?;
            drop(f);
            // A rename replaces whatever is at the name (a link included) without following it.
            fs::rename(&tmp, self.path())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }

    /// Removes the marker (none: nothing to do).
    pub fn remove(&self) -> io::Result<()> {
        match fs::remove_file(self.path()) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    /// Whether drafts were offered before.
    pub fn offered(&self) -> bool {
        fs::symlink_metadata(self.dir.join(OFFERED_NAME)).is_ok()
    }

    /// Records that drafts were offered.
    pub fn set_offered(&self) -> io::Result<()> {
        private_dir(&self.dir)?;
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(self.dir.join(OFFERED_NAME))
        {
            Err(e) if e.kind() != ErrorKind::AlreadyExists => Err(e),
            _ => Ok(()),
        }
    }
}

/// Creates `dir` (and its parents) 0700 when missing.
fn private_dir(dir: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(dir)
}

/// What the marker found at start says about the previous run. `own_pid` is this process; `running(pid)` whether
/// `pid` is a live process of this program (then the marker is another instance's).
pub fn judge(
    found: Option<Option<MarkerFile>>,
    own_pid: u32,
    running: impl Fn(u32) -> bool,
) -> Option<PreviousRun> {
    let marker = match found? {
        None => {
            return Some(PreviousRun {
                end: PreviousEnd::Unclean,
                started_ms: 0,
                version: String::new(),
                lost_unsaved: 0,
            })
        }
        Some(m) => m,
    };
    let end = if marker.ended {
        if marker.lost_unsaved == 0 {
            return None;
        }
        PreviousEnd::SessionEnd
    } else {
        // The same pid as this process (a reused pid): that run is certainly over.
        if marker.pid != own_pid && running(marker.pid) {
            return None;
        }
        PreviousEnd::Unclean
    };
    Some(PreviousRun {
        end,
        started_ms: marker.started_ms,
        version: marker.version,
        lost_unsaved: if end == PreviousEnd::SessionEnd {
            marker.lost_unsaved
        } else {
            0
        },
    })
}

/// The log line about the previous run.
pub fn describe_previous(p: &PreviousRun) -> String {
    let version = if p.version.is_empty() {
        "an unknown version".to_owned()
    } else {
        p.version.clone()
    };
    let started = if p.started_ms == 0 {
        "at an unknown time".to_owned()
    } else {
        format!(
            "at {}",
            crate::diagnostics::utc_stamp(UNIX_EPOCH + Duration::from_millis(p.started_ms))
        )
    };
    match p.end {
        PreviousEnd::Unclean => {
            format!("the previous run ({version}, started {started}) did not close properly")
        }
        PreviousEnd::SessionEnd => format!(
            "the previous run ({version}, started {started}) was closed by the session end with {} unsaved \
             documents that were not kept",
            p.lost_unsaved
        ),
    }
}

/// Whether `pid` is a live process running the same executable as this one.
pub fn same_program_running(pid: u32) -> bool {
    let Ok(own) = std::env::current_exe() else {
        return false;
    };
    crate::platform::process::exe(pid).is_some_and(|exe| exe == own)
}

/// How often a stopped page is reloaded: at most [`RELOAD_LIMIT`] times within [`RELOAD_WINDOW`].
#[derive(Debug, Default)]
pub struct ReloadGate {
    ends: VecDeque<Instant>,
}

impl ReloadGate {
    /// Records a page end at `now`; true when the page is to be reloaded.
    pub fn allow(&mut self, now: Instant) -> bool {
        while self
            .ends
            .front()
            .is_some_and(|&t| now.saturating_duration_since(t) >= RELOAD_WINDOW)
        {
            self.ends.pop_front();
        }
        self.ends.push_back(now);
        self.ends.len() <= RELOAD_LIMIT
    }
}

/// The run's state: its marker, what the page has not been told yet, and the unsaved documents a session end lost.
#[derive(Default)]
pub struct RunState {
    marker: Mutex<Option<Marker>>,
    /// The marker as written at start (the base of the one a session end leaves).
    started: Mutex<Option<MarkerFile>>,
    previous: Mutex<Option<PreviousRun>>,
    page_end: Mutex<Option<PageEnd>>,
    lost_unsaved: AtomicU32,
}

impl RunState {
    /// At start (from `setup`): reads the previous run's marker and writes this run's. Failures are logged; Kodare
    /// runs without the marker then.
    pub fn start(&self, marker: Option<Marker>) -> Option<PreviousRun> {
        self.start_with(
            marker,
            std::process::id(),
            now_ms(),
            crate::KODARE_VERSION,
            same_program_running,
        )
    }

    pub fn start_with(
        &self,
        marker: Option<Marker>,
        pid: u32,
        started_ms: u64,
        version: &str,
        running: impl Fn(u32) -> bool,
    ) -> Option<PreviousRun> {
        let marker = marker?;
        let previous = judge(marker.read(), pid, running);
        let own = MarkerFile {
            pid,
            started_ms,
            version: version.to_owned(),
            ended: false,
            lost_unsaved: 0,
        };
        if let Err(e) = marker.write(&own) {
            crate::diag_warn!("crash", 
                "kodare: cannot write the running marker {}; an unclean exit will not be noticed: {e}",
                marker.path().display()
            );
        }
        *self.started.lock().unwrap_or_else(|e| e.into_inner()) = Some(own);
        *self.marker.lock().unwrap_or_else(|e| e.into_inner()) = Some(marker);
        *self.previous.lock().unwrap_or_else(|e| e.into_inner()) = previous.clone();
        previous
    }

    /// What the page is told: the previous run and a page end of this run, each only once.
    pub fn take_status(&self) -> RunStatus {
        RunStatus {
            previous: self
                .previous
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take(),
            page_end: self
                .page_end
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take(),
            drafts_offered: self
                .marker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .is_some_and(Marker::offered),
        }
    }

    /// The main window's page stopped and is being reloaded.
    pub fn page_ended(&self, reason: &str) {
        *self.page_end.lock().unwrap_or_else(|e| e.into_inner()) = Some(PageEnd {
            reason: reason.to_owned(),
            at_ms: now_ms(),
        });
    }

    /// The session ends and `count` unsaved documents are not kept (the page's report).
    pub fn note_lost(&self, count: u32) {
        self.lost_unsaved.store(count, Ordering::SeqCst);
    }

    pub fn drafts_offered(&self) -> AppResult<()> {
        let marker = self.marker.lock().unwrap_or_else(|e| e.into_inner());
        let Some(marker) = marker.as_ref() else {
            return Ok(());
        };
        marker
            .set_offered()
            .map_err(|e| AppError::Io(format!("could not record the drafts offer: {e}")))
    }

    /// The app exits: the marker goes — or stays with the count of unsaved documents a session end lost.
    pub fn at_exit(&self) {
        let Some(marker) = self
            .marker
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        else {
            return;
        };
        let lost = self.lost_unsaved.load(Ordering::SeqCst);
        let result = match self
            .started
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            Some(started) if lost > 0 => marker.write(&MarkerFile {
                ended: true,
                lost_unsaved: lost,
                ..started
            }),
            _ => marker.remove(),
        };
        if let Err(e) = result {
            crate::diag_warn!(
                "crash",
                "kodare: cannot update the running marker {}: {e}",
                marker.path().display()
            );
        }
    }
}

/// Writes `message` to stderr and the local log (best effort).
fn log(message: &str) {
    // Logged as `webview` below: stderr only here (not `diag_warn!`, which would log it twice).
    eprintln!("kodare: {message}");
    if let Some(log) = crate::diagnostics::log() {
        let _ = log.append("webview", message);
    }
}

/// The window's name in the log.
fn window_name(label: &str) -> &'static str {
    if label == crate::window::MAIN_WINDOW {
        "the main window"
    } else if label == crate::tasks_window::TASKS_WINDOW {
        "the Tasks window"
    } else if label == crate::documents_window::DOCUMENTS_WINDOW {
        "the Documents window"
    } else {
        "the Decision Inbox window"
    }
}

/// Watches `window`'s web process: a crash reloads the page (with the limits above), a hang is logged. Without the
/// WebKit view (or a WebKitGTK too old for a signal) it is logged once and nothing is watched
/// ([`crate::platform::webview::watch_web_process`]).
pub fn watch_page<R: Runtime>(window: &WebviewWindow<R>) {
    let name = window_name(window.label());
    let gate = RefCell::new(ReloadGate::default());
    let target = window.clone();
    let terminated = move |reason: &str| {
        let reload = gate.borrow_mut().allow(Instant::now());
        page_stopped(&target, reason, reload);
    };
    let since: Cell<Option<Instant>> = Cell::new(None);
    let responsive = move |responsive: bool| {
        if !responsive {
            since.set(Some(Instant::now()));
            log(&format!("{name}'s page is not responding"));
        } else if let Some(t) = since.take() {
            log(&format!(
                "{name}'s page responds again after {} s",
                t.elapsed().as_secs()
            ));
        }
    };
    let unwatchable = move || {
        log(&format!(
            "cannot watch {name}'s web process; a crash of its page will not reload it"
        ))
    };
    let result =
        crate::platform::webview::watch_web_process(window, terminated, responsive, unwatchable);
    if let Err(e) = result {
        log(&format!("cannot watch {name}'s web process: {e}"));
    }
}

/// `window`'s web process ended (`reason`, WebKit's): logged; reloaded when `reload` (the gate allowed it) and the
/// window is not closing. The main window's terminals are ended first, and its new page is told.
fn page_stopped<R: Runtime>(window: &WebviewWindow<R>, reason: &str, reload: bool) {
    let name = window_name(window.label());
    let main = window.label() == crate::window::MAIN_WINDOW;
    if main
        && window
            .state::<crate::window::CloseCoordinator>()
            .is_finished()
    {
        log(&format!(
            "{name}'s web process ended ({reason}) while closing"
        ));
        return;
    }
    if !reload {
        log(&format!(
            "{name}'s web process ended ({reason}) again: more than {RELOAD_LIMIT} times within {} s; not reloading \
             its page",
            RELOAD_WINDOW.as_secs()
        ));
        return;
    }
    log(&format!(
        "{name}'s web process ended ({reason}); reloading its page"
    ));
    let window = window.clone();
    if main {
        window.state::<RunState>().page_ended(reason);
    }
    // Off the main thread: ending the terminals waits for them (`kill_all`), and the reload is queued after it.
    let _ = std::thread::Builder::new()
        .name("kodare-page-reload".into())
        .spawn(move || {
            if main {
                window.state::<crate::pty::manager::PtyManager>().kill_all();
            }
            if let Err(e) = window.reload() {
                log(&format!("could not reload {name}'s page: {e}"));
            }
        });
}

/// What the page is told once: how the previous run ended, whether its page stopped in this run, and whether drafts
/// were offered before.
#[tauri::command]
pub fn run_status(state: tauri::State<'_, RunState>) -> RunStatus {
    state.take_status()
}

/// The session ends with `count` unsaved documents that are not kept as drafts: the next start says so.
#[tauri::command]
pub fn run_unsaved_lost(state: tauri::State<'_, RunState>, count: u32) {
    state.note_lost(count);
}

/// Drafts were offered (DEC-000015: once).
#[tauri::command]
pub fn run_drafts_offered(state: tauri::State<'_, RunState>) -> AppResult<()> {
    state.drafts_offered()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    fn marker(pid: u32) -> MarkerFile {
        MarkerFile {
            pid,
            started_ms: 1_764_158_700_000,
            version: "26.4.1".into(),
            ended: false,
            lost_unsaved: 0,
        }
    }

    #[test]
    fn locates_the_marker_like_the_xdg_spec() {
        let m = Marker::from_env(
            Some("/s".into()),
            Some("/home/u".into()),
            "app.kodare.Kodare",
        )
        .unwrap();
        assert_eq!(
            m.path(),
            PathBuf::from("/s/kodare/running.app.kodare.Kodare.json")
        );
        let m = Marker::from_env(Some("rel".into()), Some("/home/u".into()), "x.y").unwrap();
        assert_eq!(
            m.path(),
            PathBuf::from("/home/u/.local/state/kodare/running.x.y.json")
        );
        assert!(Marker::from_env(None, None, "x.y").is_none());
        // Never a path from the instance name.
        let m = Marker::at("/s".into(), "../a/b");
        assert_eq!(m.path(), PathBuf::from("/s/running..._a_b.json"));
    }

    #[test]
    fn no_marker_is_a_clean_previous_run() {
        assert_eq!(judge(None, 10, |_| false), None);
    }

    #[test]
    fn a_marker_of_a_dead_process_is_an_unclean_end() {
        let got = judge(Some(Some(marker(42))), 10, |_| false).unwrap();
        assert_eq!(got.end, PreviousEnd::Unclean);
        assert_eq!(got.started_ms, 1_764_158_700_000);
        assert_eq!(got.version, "26.4.1");
        assert_eq!(got.lost_unsaved, 0);
    }

    #[test]
    fn a_marker_of_a_running_instance_is_not_reported_but_a_reused_pid_is() {
        assert_eq!(judge(Some(Some(marker(42))), 10, |pid| pid == 42), None);
        // This process has the old pid: the old run is over whatever `running` says.
        let got = judge(Some(Some(marker(10))), 10, |_| true).unwrap();
        assert_eq!(got.end, PreviousEnd::Unclean);
    }

    #[test]
    fn an_unreadable_marker_is_an_unclean_end_with_nothing_known() {
        let got = judge(Some(None), 10, |_| false).unwrap();
        assert_eq!(got.end, PreviousEnd::Unclean);
        assert_eq!((got.started_ms, got.version.as_str()), (0, ""));
    }

    #[test]
    fn a_session_end_marker_reports_the_lost_documents() {
        let ended = MarkerFile {
            ended: true,
            lost_unsaved: 2,
            ..marker(42)
        };
        // Its process may still be shutting down: an ended marker is reported either way.
        let got = judge(Some(Some(ended.clone())), 10, |_| true).unwrap();
        assert_eq!(got.end, PreviousEnd::SessionEnd);
        assert_eq!(got.lost_unsaved, 2);
        let nothing_lost = MarkerFile {
            lost_unsaved: 0,
            ..ended
        };
        assert_eq!(judge(Some(Some(nothing_lost)), 10, |_| false), None);
    }

    #[test]
    fn start_reads_the_old_marker_writes_its_own_and_a_clean_exit_removes_it() {
        let dir = tempfile::tempdir().unwrap();
        let state_dir = dir.path().join("state/kodare");
        let m = Marker::at(state_dir.clone(), "app.kodare.test");

        // First run: nothing before; its marker is written private.
        let run = RunState::default();
        assert_eq!(
            run.start_with(Some(m.clone()), 100, 5, "1.0", |_| false),
            None
        );
        assert_eq!(
            m.read(),
            Some(Some(MarkerFile {
                pid: 100,
                started_ms: 5,
                version: "1.0".into(),
                ended: false,
                lost_unsaved: 0
            }))
        );
        assert_eq!(fs::metadata(m.path()).unwrap().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(&state_dir).unwrap().mode() & 0o777, 0o700);
        // It crashes (no at_exit). The next run hears of it once.
        let next = RunState::default();
        let previous = next
            .start_with(Some(m.clone()), 200, 6, "1.1", |_| false)
            .unwrap();
        assert_eq!(previous.end, PreviousEnd::Unclean);
        assert_eq!(previous.version, "1.0");
        assert_eq!(next.take_status().previous, Some(previous));
        assert_eq!(next.take_status().previous, None);
        // A clean exit removes the marker: the run after that hears nothing.
        next.at_exit();
        assert_eq!(m.read(), None);
        let third = RunState::default();
        assert_eq!(
            third.start_with(Some(m.clone()), 300, 7, "1.1", |_| false),
            None
        );
        // No temporary files are left beside it.
        let names: Vec<_> = fs::read_dir(&state_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, vec!["running.app.kodare.test.json".to_owned()]);
    }

    #[test]
    fn a_session_end_that_lost_documents_leaves_the_marker_with_the_count() {
        let dir = tempfile::tempdir().unwrap();
        let m = Marker::at(dir.path().to_path_buf(), "i.d");
        let run = RunState::default();
        run.start_with(Some(m.clone()), 100, 5, "1.0", |_| false);
        run.note_lost(3);
        run.at_exit();
        let left = m.read().unwrap().unwrap();
        assert!(left.ended);
        assert_eq!((left.pid, left.lost_unsaved), (100, 3));
        let next = RunState::default();
        let previous = next.start_with(Some(m), 200, 6, "1.0", |_| true).unwrap();
        assert_eq!(previous.end, PreviousEnd::SessionEnd);
        assert_eq!(previous.lost_unsaved, 3);
    }

    #[test]
    fn a_marker_through_a_link_or_of_garbage_is_unreadable_but_present() {
        let dir = tempfile::tempdir().unwrap();
        let m = Marker::at(dir.path().to_path_buf(), "i.d");
        fs::write(dir.path().join("elsewhere"), b"{}").unwrap();
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), m.path()).unwrap();
        assert_eq!(m.read(), Some(None));
        fs::remove_file(m.path()).unwrap();
        fs::write(m.path(), b"not json").unwrap();
        assert_eq!(m.read(), Some(None));
        fs::write(m.path(), vec![b' '; MARKER_MAX as usize + 10]).unwrap();
        assert_eq!(m.read(), Some(None));
        // Writing replaces the link or file, never writing through it.
        fs::remove_file(m.path()).unwrap();
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), m.path()).unwrap();
        m.write(&marker(1)).unwrap();
        assert_eq!(fs::read(dir.path().join("elsewhere")).unwrap(), b"{}");
        assert_eq!(m.read(), Some(Some(marker(1))));
    }

    #[test]
    fn the_drafts_offer_is_recorded_once() {
        let dir = tempfile::tempdir().unwrap();
        let m = Marker::at(dir.path().join("kodare"), "i.d");
        let run = RunState::default();
        run.start_with(Some(m.clone()), 1, 1, "1", |_| false);
        assert!(!run.take_status().drafts_offered);
        run.drafts_offered().unwrap();
        run.drafts_offered().unwrap();
        assert!(run.take_status().drafts_offered);
        assert!(m.offered());
        // Without a marker (no state folder) nothing is recorded and nothing fails.
        let none = RunState::default();
        assert_eq!(none.start(None), None);
        none.drafts_offered().unwrap();
        assert!(!none.take_status().drafts_offered);
        none.at_exit();
    }

    #[test]
    fn a_page_end_is_told_once() {
        let run = RunState::default();
        run.page_ended("crashed");
        let end = run.take_status().page_end.unwrap();
        assert_eq!(end.reason, "crashed");
        assert!(end.at_ms > 0);
        assert_eq!(run.take_status().page_end, None);
    }

    #[test]
    fn the_reload_gate_stops_a_crash_loop_and_forgets_old_ends() {
        let mut gate = ReloadGate::default();
        let t0 = Instant::now();
        for i in 0..RELOAD_LIMIT as u64 {
            assert!(gate.allow(t0 + Duration::from_secs(i)));
        }
        assert!(!gate.allow(t0 + Duration::from_secs(10)));
        // A minute after the first ones, a page end is reloaded again.
        assert!(gate.allow(t0 + RELOAD_WINDOW + Duration::from_secs(11)));
    }

    #[test]
    fn this_process_is_running_this_program() {
        assert!(same_program_running(std::process::id()));
        assert!(!same_program_running(u32::MAX));
    }
}
