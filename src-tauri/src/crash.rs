//! Web-process crashes, hangs and unclean exits.
//! - A page that stopped is reloaded, but at most [`RELOAD_LIMIT`] times within [`RELOAD_WINDOW`]: then the user is asked,
//!   as one that crashes while it loads would loop. The terminals go on, and the new page takes
//!   them over.
//! - A hang is only logged.
//! - The running marker, `<state>/kodare/running.<D-Bus name>.json`, is removed at a clean exit.
//!   One left behind means a crash, a kill or a power loss, or, with a count, a session end that
//!   lost unsaved documents: the next start tells the page once.

use kodare_core::sync::lock;
use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kodare_core::files::{self, Links};
use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};

/// The next one within [`RELOAD_WINDOW`] is not reloaded.
pub const RELOAD_LIMIT: usize = 3;
pub const RELOAD_WINDOW: Duration = Duration::from_secs(60);
/// A marker is a few numbers; anything larger is not read.
const MARKER_MAX: u64 = 4096;

/// What the marker holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkerFile {
    pub pid: u32,
    /// Milliseconds since the epoch.
    #[serde(default)]
    pub started_ms: u64,
    #[serde(default)]
    pub version: String,
    /// Written at a session end that lost unsaved documents, not at start.
    #[serde(default)]
    pub ended: bool,
    /// At that session end.
    #[serde(default)]
    pub lost_unsaved: u32,
}

/// Only the ends the page should hear about.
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
    /// Milliseconds since the epoch; 0: not known.
    pub started_ms: u64,
    /// Empty: not known.
    pub version: String,
    /// At a session end; 0 after an unclean end: not known.
    pub lost_unsaved: u32,
}

/// The main window's page stopped and was reloaded in this run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageEnd {
    /// WebKit's: `crashed`, `exceeded-memory-limit`, `terminated-by-api`, or `unknown`.
    pub reason: String,
}

/// What the page is told once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStatus {
    pub previous: Option<PreviousRun>,
    pub page_end: Option<PageEnd>,
}

fn now_ms() -> u64 {
    kodare_core::time::now_ms().unsigned_abs()
}

/// Of one instance name, in Kodare's state folder.
#[derive(Debug, Clone)]
pub struct Marker {
    dir: PathBuf,
    name: String,
}

impl Marker {
    /// `$XDG_STATE_HOME/kodare`, else `$HOME/.local/state/kodare`; None without either.
    pub fn system(instance: &str) -> Option<Self> {
        Some(Self::at(crate::xdg::state_dir()?, instance))
    }

    pub fn at(dir: PathBuf, instance: &str) -> Self {
        let safe = crate::platform::handover::safe_name(instance);
        Marker {
            dir,
            name: format!("running.{safe}.json"),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(&self.name)
    }

    /// `None`: no marker. `Some(None)`: one that cannot be read (a link, too large, not JSON),
    /// still a sign of an unclean end.
    pub fn read(&self) -> Option<Option<MarkerFile>> {
        match files::read(&self.path(), Links::Refuse, MARKER_MAX) {
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            read => Some(read.ok().and_then(|b| serde_json::from_slice(&b).ok())),
        }
    }

    /// 0600, through a temporary file. A state folder open to others is used as it is, unlike the
    /// drafts' and backups': the marker holds no user text, and refusing it would silently end
    /// crash detection.
    pub fn write(&self, marker: &MarkerFile) -> io::Result<()> {
        files::create_private_dir(&self.dir)?;
        let bytes = serde_json::to_vec(marker).map_err(io::Error::other)?;
        kodare_core::persist::atomic_write_owner_only(&self.path(), &bytes)
            .map_err(|e| io::Error::other(e.to_string()))
    }

    pub fn remove(&self) -> io::Result<()> {
        match fs::remove_file(self.path()) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

/// `running(pid)`: whether it is a live process of this program; the marker is then another
/// instance's.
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
        // A reused pid: that run is certainly over.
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

/// For the log.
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
            kodare_core::time::rfc3339_ms(i64::try_from(p.started_ms).unwrap_or(0))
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

/// At most [`RELOAD_LIMIT`] times within [`RELOAD_WINDOW`].
#[derive(Debug, Default)]
pub struct ReloadGate {
    ends: VecDeque<Instant>,
}

impl ReloadGate {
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

/// The marker, what the page has not been told yet, and the unsaved documents a session end lost.
#[derive(Default)]
pub struct RunState {
    marker: Mutex<Option<Marker>>,
    /// As written at start: the base of the one a session end leaves.
    started: Mutex<Option<MarkerFile>>,
    previous: Mutex<Option<PreviousRun>>,
    page_end: Mutex<Option<PageEnd>>,
    lost_unsaved: AtomicU32,
}

impl RunState {
    /// From `setup`: reads the previous run's marker and writes this run's. A failure is logged;
    /// Kodare then runs without one.
    pub fn start(&self, marker: Option<Marker>) -> Option<PreviousRun> {
        self.start_with(
            marker,
            std::process::id(),
            now_ms(),
            crate::KODARE_VERSION,
            crate::platform::process_tree::same_program_running,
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
        *lock(&self.started) = Some(own);
        *lock(&self.marker) = Some(marker);
        *lock(&self.previous) = previous.clone();
        previous
    }

    /// Each only once.
    pub fn take_status(&self) -> RunStatus {
        RunStatus {
            previous: lock(&self.previous).take(),
            page_end: lock(&self.page_end).take(),
        }
    }

    /// The main window's, which is being reloaded.
    fn page_ended(&self, reason: &str) {
        *lock(&self.page_end) = Some(PageEnd {
            reason: reason.to_owned(),
        });
    }

    /// Unsaved documents the ending session does not keep; each window adds its own.
    pub fn note_lost(&self, count: u32) {
        self.lost_unsaved.fetch_add(count, Ordering::SeqCst);
    }

    /// Removes the marker, or leaves it with the count a session end lost.
    pub fn at_exit(&self) {
        let Some(marker) = lock(&self.marker).clone() else {
            return;
        };
        let lost = self.lost_unsaved.load(Ordering::SeqCst);
        let result = match lock(&self.started).clone() {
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

/// To stderr and the local log.
fn log(message: &str) {
    // Not `diag_warn!`, which would log it twice.
    eprintln!("kodare: {message}");
    if let Some(log) = crate::diagnostics::log() {
        let _ = log.append("webview", message);
    }
}

fn window_name(label: &str) -> &'static str {
    crate::side_window::of(label).map_or("the main window", |w| w.name)
}

/// A crash reloads the page, a hang is logged. Without the WebKit view, or on a WebKitGTK too old
/// for a signal, that is logged once and nothing is watched.
pub fn watch_page(window: &WebviewWindow) {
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

/// `reload`: the gate allowed it; never done while the window is closing.
fn page_stopped(window: &WebviewWindow, reason: &str, reload: bool) {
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
    // Before the reload, and also without one: its text is gone, so it is offered at once, and
    // neither closing the window nor closing Kodare waits for an answer.
    let gone = window.state::<crate::listeners::PageGone>();
    gone.tell(window.app_handle(), window.label());
    if !reload {
        log(&format!(
            "{name}'s web process ended ({reason}) again: more than {RELOAD_LIMIT} times within {} s; not reloading \
             its page",
            RELOAD_WINDOW.as_secs()
        ));
        ask_to_reload(window, reason);
        return;
    }
    reload_page(window, reason);
}

/// The window is blank and cannot say so itself.
fn ask_to_reload(window: &WebviewWindow, reason: &str) {
    let main = window.label() == crate::window::MAIN_WINDOW;
    let (title, text, buttons) = stopped_question(window_name(window.label()), main);
    let reason = reason.to_owned();
    let (app, window) = (window.app_handle().clone(), window.clone());
    crate::window::ask_natively(&app, title, text, buttons, move |close| match close {
        Some(true) => {
            if let Err(e) = window.close() {
                log(&format!("could not close the window: {e}"));
            }
        }
        Some(false) => reload_page(&window, &reason),
        None => {}
    });
}

/// Title, text and buttons. A question that is only closed tries again, never closes Kodare.
fn stopped_question(name: &str, main: bool) -> (&'static str, String, [&'static str; 2]) {
    let shows = format!(
        "T{} has stopped {} times within a minute and is blank now.",
        &name[1..],
        RELOAD_LIMIT + 1
    );
    if main {
        (
            "Kodare has stopped several times",
            format!("{shows}\n\nWhat runs in the terminals goes on, and is shown again if you try again."),
            ["Close Kodare", "Try again"],
        )
    } else {
        (
            "A window has stopped several times",
            format!("{shows}\n\nThe rest of Kodare goes on."),
            ["Close the window", "Try again"],
        )
    }
}

fn reload_page(window: &WebviewWindow, reason: &str) {
    let name = window_name(window.label());
    log(&format!(
        "{name}'s web process ended ({reason}); reloading its page"
    ));
    let window = window.clone();
    if window.label() == crate::window::MAIN_WINDOW {
        window.state::<RunState>().page_ended(reason);
    }
    // Not from inside WebKit's signal.
    let _ = std::thread::Builder::new()
        .name("kodare-page-reload".into())
        .spawn(move || {
            if let Err(e) = window.reload() {
                log(&format!("could not reload {name}'s page: {e}"));
            }
        });
}

/// Each only once.
#[tauri::command]
pub fn run_status(state: tauri::State<'_, RunState>) -> RunStatus {
    state.take_status()
}

#[tauri::command]
pub fn run_unsaved_lost(state: tauri::State<'_, RunState>, count: u32) {
    state.note_lost(count);
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn the_marker_tells_how_the_run_before_ended() {
        let ended = |lost_unsaved| MarkerFile {
            ended: true,
            lost_unsaved,
            ..marker(42)
        };
        let gone = |_| false;
        let runs = |_| true;
        type Running = fn(u32) -> bool;
        // This process is 10. What is told: the end, documents lost, and since when.
        let known = 1_764_158_700_000;
        let told = |end, lost, at| Some((end, lost, at));
        let cases: [(&str, Option<Option<MarkerFile>>, Running, _); 7] = [
            ("no marker", None, gone, None),
            (
                "its process is gone",
                Some(Some(marker(42))),
                gone,
                told(PreviousEnd::Unclean, 0, known),
            ),
            ("it runs still", Some(Some(marker(42))), runs, None),
            (
                "its number is now this process's",
                Some(Some(marker(10))),
                runs,
                told(PreviousEnd::Unclean, 0, known),
            ),
            (
                "it cannot be read",
                Some(None),
                gone,
                told(PreviousEnd::Unclean, 0, 0),
            ),
            (
                "the session ended, and it is still on its way out",
                Some(Some(ended(2))),
                runs,
                told(PreviousEnd::SessionEnd, 2, known),
            ),
            (
                "the session ended, nothing lost",
                Some(Some(ended(0))),
                gone,
                None,
            ),
        ];
        for (why, marker, running, told) in cases {
            let got = judge(marker, 10, running);
            let got = got.map(|p| (p.end, p.lost_unsaved, p.started_ms));
            assert_eq!(got, told, "{why}");
        }
    }

    #[test]
    fn start_reads_the_old_marker_writes_its_own_and_a_clean_exit_removes_it() {
        let dir = tempfile::tempdir().unwrap();
        let state_dir = dir.path().join("state/kodare");
        let m = Marker::at(state_dir.clone(), "app.kodare.test");

        // First run: nothing before.
        let run = RunState::default();
        assert_eq!(
            run.start_with(Some(m.clone()), 100, 5, "1.0", |_| false),
            None
        );
        // It crashes (no at_exit). The next run hears of it once.
        let next = RunState::default();
        let previous = next
            .start_with(Some(m.clone()), 200, 6, "1.1", |_| false)
            .unwrap();
        assert_eq!(previous.end, PreviousEnd::Unclean);
        assert_eq!(previous.version, "1.0");
        assert_eq!(next.take_status().previous, Some(previous));
        assert_eq!(next.take_status().previous, None);
        // After a clean exit the next run hears nothing.
        next.at_exit();
        assert_eq!(m.read(), None);
        let third = RunState::default();
        assert_eq!(
            third.start_with(Some(m.clone()), 300, 7, "1.1", |_| false),
            None
        );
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
        kodare_core::platform::os::symlink(dir.path().join("elsewhere"), m.path()).unwrap();
        assert_eq!(m.read(), Some(None));
        fs::remove_file(m.path()).unwrap();
        fs::write(m.path(), b"not json").unwrap();
        assert_eq!(m.read(), Some(None));
        fs::write(m.path(), vec![b' '; MARKER_MAX as usize + 10]).unwrap();
        assert_eq!(m.read(), Some(None));
        // Replaces the link, never writes through it.
        fs::remove_file(m.path()).unwrap();
        kodare_core::platform::os::symlink(dir.path().join("elsewhere"), m.path()).unwrap();
        m.write(&marker(1)).unwrap();
        assert_eq!(fs::read(dir.path().join("elsewhere")).unwrap(), b"{}");
        assert_eq!(m.read(), Some(Some(marker(1))));
    }

    #[test]
    fn the_reload_gate_stops_a_crash_loop_and_forgets_old_ends() {
        let mut gate = ReloadGate::default();
        let t0 = Instant::now();
        for i in 0..RELOAD_LIMIT as u64 {
            assert!(gate.allow(t0 + Duration::from_secs(i)));
        }
        assert!(!gate.allow(t0 + Duration::from_secs(10)));
        // Outside the window: reloaded again.
        assert!(gate.allow(t0 + RELOAD_WINDOW + Duration::from_secs(11)));
    }
}
