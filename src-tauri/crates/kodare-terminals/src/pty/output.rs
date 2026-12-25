//! A terminal's output between its PTY and the page. The model of the screen (`screen`) gets every piece too: a page that
//! comes later is given the screen as it is and then exactly what follows, and a program goes on when no page reads.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use kodare_core::sync::lock;
use kodare_core::time::now_ms;

use super::claude_input::follow::{self, Event, Followed, Queue};
use super::claude_input::state::State;
use super::hooks::ClaudeStatus;
use super::manager::Foreground;
use super::screen::Screen;
use super::session::{ExitInfo, SessionEvent};
use crate::agent::said::Said;
use crate::agent::AgentId;

/// Output given to the page and not yet acknowledged (written by xterm) above which the next piece waits: the reader
/// then stops reading and the program blocks, as with any terminal that cannot keep up.
pub const FLOW_HIGH_WATER: u64 = 4 * 1024 * 1024;
/// A page that acknowledges nothing for so long while a piece waits is left behind: the program goes on without it, and
/// it gets the screen once it has written what it was given.
#[cfg(not(test))]
const PATIENCE: Duration = Duration::from_secs(5);
#[cfg(test)]
const PATIENCE: Duration = Duration::from_millis(200);
/// It has then: it acknowledges 128 KiB at a time.
const WRITTEN: u64 = 256 * 1024;
/// Between two looks at whether it has.
pub(super) const LOOK_AGAIN: Duration = Duration::from_millis(250);

/// Where a page takes a session's events.
pub type Sink = Box<dyn Fn(SessionEvent) + Send>;

pub struct Output {
    inner: Mutex<Inner>,
    flow: Mutex<Flow>,
    changed: Condvar,
    exited: Condvar,
    /// A size the model does not have yet. Apart, as wrapping the scrollback anew is not for the main thread.
    size: Mutex<Option<(u16, u16)>>,
    /// Whether the page acknowledges.
    paced: bool,
    /// What [`Inner::followed`] has not seen yet.
    waiting: Queue,
}

struct Inner {
    /// None in tests without it, and after it failed.
    screen: Option<Screen>,
    page: Option<Sink>,
    behind: bool,
    exit: Option<ExitInfo>,
    /// For an agent's terminal.
    followed: Option<Followed>,
    /// Of the program in it, by the screen's model.
    said: Option<Said>,
}

#[derive(Default)]
struct Flow {
    unacknowledged: u64,
    closed: bool,
}

impl Inner {
    /// None without a model. One that panics is dropped, and the terminal goes on without it.
    fn on_screen<R>(&mut self, f: impl FnOnce(&mut Screen) -> R) -> Option<R> {
        let mut screen = self.screen.take()?;
        match catch_unwind(AssertUnwindSafe(|| f(&mut screen))) {
            Ok(result) => {
                self.screen = Some(screen);
                Some(result)
            }
            Err(_) => {
                crate::diag_warn!(
                    "terminal",
                    "kodare: the model of a terminal's screen failed; its text is not shown again after a reload"
                );
                None
            }
        }
    }
}

impl Output {
    pub fn new(page: Sink, columns: u16, rows: u16) -> Self {
        Self::with(page, Some(Screen::new(columns, rows)), true)
    }

    /// Everything to `page` at once, and no model.
    pub fn plain(page: Sink) -> Self {
        Self::with(page, None, false)
    }

    fn with(page: Sink, screen: Option<Screen>, paced: bool) -> Self {
        Output {
            inner: Mutex::new(Inner {
                screen,
                page: Some(page),
                behind: false,
                exit: None,
                followed: None,
                said: None,
            }),
            flow: Mutex::default(),
            changed: Condvar::new(),
            exited: Condvar::new(),
            size: Mutex::default(),
            paced,
            waiting: Queue::default(),
        }
    }

    /// Follows what is typed to the agent in it.
    pub fn with_agent(self, agent: AgentId) -> Self {
        lock(&self.inner).followed = Some(Followed::new(agent, follow::clock().now));
        self
    }

    /// In the order of the calls; never waits for the screen.
    pub fn note(&self, event: Event) {
        self.waiting.push(event);
    }

    /// What the page is told, too.
    pub fn status(&self, foreground: Foreground, claude: Option<ClaudeStatus>) {
        let mut inner = lock(&self.inner);
        self.catch_up(&mut inner);
        if let Some(followed) = &mut inner.followed {
            followed.status(foreground, claude);
        }
    }

    /// What is known of the Claude Code in it, with all that came until now, and the screen. When that failed, nothing is:
    /// no line may go in.
    pub fn with_state<R>(&self, f: impl FnOnce(&mut State, Option<&str>) -> R) -> R {
        let mut inner = lock(&self.inner);
        self.catch_up(&mut inner);
        let screen = self.text(&mut inner);
        match &mut inner.followed {
            Some(followed) => f(followed.state(), screen.as_deref()),
            None => f(
                &mut State::new(AgentId::Unknown, follow::clock().now, true),
                None,
            ),
        }
    }

    /// What the program in it says it does; `runs`: whether the one that said it still does.
    pub fn said(&self, runs: bool) -> Option<Said> {
        let mut inner = lock(&self.inner);
        if !runs && inner.said.take().is_some() {
            inner.on_screen(Screen::forget_status);
        }
        inner.said
    }

    /// Kodare is about to wake the agent in it. [`Said::woken`]
    pub fn woken(&self) {
        let mut inner = lock(&self.inner);
        inner.said = inner.said.map(Said::woken);
    }

    pub fn marks_pastes(&self) -> bool {
        lock(&self.inner).on_screen(|screen| screen.marks_pastes()) == Some(true)
    }

    fn text(&self, inner: &mut Inner) -> Option<String> {
        inner.on_screen(|screen| {
            self.fit(screen);
            screen.text()
        })
    }

    /// Following that panics ends here, and the terminal goes on without it: no line of Kodare's goes in any more.
    fn catch_up(&self, inner: &mut Inner) {
        let Some(mut followed) = inner.followed.take() else {
            self.waiting.clear();
            return;
        };
        let caught = catch_unwind(AssertUnwindSafe(|| {
            followed.catch_up(&self.waiting, || self.text(inner))
        }));
        if caught.is_ok() {
            inner.followed = Some(followed);
        } else {
            crate::diag_warn!(
                "terminal",
                "kodare: following what is typed to the agent failed; Kodare gives it no more lines"
            );
        }
    }

    /// The next piece of the program's output; waits while the page has too much to write. Returns the answers to the
    /// program's questions, when no page gets the piece and gives them.
    pub(super) fn deliver(&self, piece: Vec<u8>) -> Vec<u8> {
        let (behind, may_leave) = {
            let inner = lock(&self.inner);
            (inner.behind, inner.screen.is_some())
        };
        let left = !behind && !self.wait_for_room(may_leave);
        let mut inner = lock(&self.inner);
        // Another page may have come meanwhile.
        if left && self.unacknowledged() > FLOW_HIGH_WATER {
            inner.behind = true;
        }
        self.look_at(&mut inner);
        self.catch_up(&mut inner);
        if let Some(followed) = &mut inner.followed {
            followed.output(follow::clock().now);
        }
        let page = inner.page.as_ref().filter(|_| !inner.behind);
        // Before the model, which is not to delay it.
        if let Some(page) = page {
            self.sent(piece.len());
            page(SessionEvent::Output(piece.clone()));
        }
        let answered = page.is_some();
        let answers = inner.on_screen(|screen| {
            self.fit(screen);
            let answers = screen.feed(&piece);
            (answers, screen.status())
        });
        let (answers, status) = answers.unzip();
        inner.said = Said::next(inner.said, status.flatten(), now_ms());
        answers.filter(|_| !answered).unwrap_or_default()
    }

    /// The last event.
    pub(super) fn exit(&self, info: ExitInfo) {
        let mut inner = lock(&self.inner);
        if inner.behind {
            self.show(&mut inner);
        }
        inner.exit = Some(info.clone());
        if let Some(page) = &inner.page {
            page(SessionEvent::Exit(info));
        }
        self.exited.notify_all();
    }

    /// Waits until the page was told the exit, at most until `end`.
    pub(super) fn wait_for_exit(&self, end: Instant) {
        let left = end.saturating_duration_since(Instant::now());
        let inner = lock(&self.inner);
        drop(
            self.exited
                .wait_timeout_while(inner, left, |i| i.exit.is_none()),
        );
    }

    /// Another page takes the terminal over: it gets the screen, what follows, and the exit, also one that was.
    pub fn attach(&self, page: Sink) {
        let mut inner = lock(&self.inner);
        lock(&self.flow).unacknowledged = 0;
        // The next piece may wait for the page before it.
        self.changed.notify_all();
        inner.page = Some(page);
        self.show(&mut inner);
        if let (Some(page), Some(info)) = (&inner.page, &inner.exit) {
            page(SessionEvent::Exit(info.clone()));
        }
    }

    /// The page is gone.
    pub fn detach(&self) {
        let page = {
            let mut inner = lock(&self.inner);
            inner.behind = false;
            lock(&self.flow).unacknowledged = 0;
            self.changed.notify_all();
            inner.page.take()
        };
        drop(page);
    }

    /// Whether the page is to be looked at again ([`LOOK_AGAIN`]).
    pub(super) fn is_behind(&self) -> bool {
        lock(&self.inner).behind
    }

    pub(super) fn look(&self) {
        self.look_at(&mut lock(&self.inner));
    }

    fn look_at(&self, inner: &mut Inner) {
        if inner.behind && self.unacknowledged() <= WRITTEN {
            self.show(inner);
        }
    }

    /// Gives the page the screen as it is.
    fn show(&self, inner: &mut Inner) {
        inner.behind = false;
        if inner.page.is_none() {
            return;
        }
        let shown = inner.on_screen(|screen| {
            self.fit(screen);
            (screen.size(), screen.snapshot())
        });
        // Without the model at least nothing of the page's before.
        let ((columns, rows), bytes) = shown.unwrap_or_else(|| ((0, 0), b"\x1bc".to_vec()));
        self.sent(bytes.len());
        if let Some(page) = &inner.page {
            page(SessionEvent::Screen {
                columns,
                rows,
                bytes,
            });
        }
    }

    /// The user cleared the terminal: what is gone from the page does not come back with the model.
    pub fn clear(&self) {
        lock(&self.inner).on_screen(|screen| {
            self.fit(screen);
            screen.clear();
        });
    }

    /// The size the terminal gets now.
    pub(super) fn resized(&self, columns: u16, rows: u16) {
        *lock(&self.size) = Some((columns, rows));
    }

    fn fit(&self, screen: &mut Screen) {
        // Not held while the scrollback is wrapped anew: the main thread sets it.
        let size = lock(&self.size).take();
        if let Some((columns, rows)) = size {
            screen.resize(columns, rows);
        }
    }

    /// False: the page acknowledged nothing for [`PATIENCE`], and it `may_leave` it behind.
    fn wait_for_room(&self, may_leave: bool) -> bool {
        let mut flow = lock(&self.flow);
        let mut since = Instant::now();
        while flow.unacknowledged > FLOW_HIGH_WATER && !flow.closed {
            let before = flow.unacknowledged;
            let left = PATIENCE.saturating_sub(since.elapsed());
            if left.is_zero() && may_leave {
                return false;
            }
            flow = self
                .changed
                .wait_timeout(flow, left.max(LOOK_AGAIN))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
            if flow.unacknowledged != before {
                since = Instant::now();
            }
        }
        true
    }

    fn sent(&self, bytes: usize) {
        if self.paced {
            lock(&self.flow).unacknowledged += bytes as u64;
        }
    }

    /// The page has written `bytes` more.
    pub fn ack(&self, bytes: u64) {
        let mut flow = lock(&self.flow);
        flow.unacknowledged = flow.unacknowledged.saturating_sub(bytes);
        self.changed.notify_all();
    }

    /// Nothing waits any more: the shell has exited or is killed.
    pub(super) fn close(&self) {
        lock(&self.flow).closed = true;
        self.changed.notify_all();
    }

    /// Bytes given to the page and not acknowledged.
    pub fn unacknowledged(&self) -> u64 {
        lock(&self.flow).unacknowledged
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_key_is_judged_by_the_screen_it_met() {
        let terminal = Output::new(Box::new(|_| ()), 40, 6).with_agent(AgentId::Claude);
        terminal.status(Foreground::Claude, None);
        terminal.deliver("Run it?\r\n❯ 1. Yes\r\n  2. No".into());
        terminal.note(Event::Keys("y".into()));
        // The answer takes the question away; the key never reached the prompt behind it.
        terminal.deliver("\x1b[2J\x1b[H> ".into());
        let (draft, screen) = terminal.with_state(|state, screen| {
            let draft = state.draft(follow::clock().now, screen);
            (draft, screen.map(str::to_owned))
        });
        assert_eq!(screen.as_deref(), Some(">\n\n\n\n\n"));
        assert_eq!(draft, super::super::claude_input::state::Draft::None);
    }

    type Got = Arc<Mutex<Vec<SessionEvent>>>;

    fn page() -> (Got, Sink) {
        let got = Got::default();
        let events = got.clone();
        (got, Box::new(move |e| events.lock().unwrap().push(e)))
    }

    fn take(got: &Got) -> Vec<SessionEvent> {
        std::mem::take(&mut got.lock().unwrap())
    }

    #[test]
    fn a_program_waits_for_its_page_but_not_for_none_and_not_for_ever() {
        const MORE: usize = 5 * 1024 * 1024;
        let piece = |text: &str| SessionEvent::Output(text.into());
        let (got, sink) = page();
        let out = Arc::new(Output::new(sink, 80, 24));
        out.sent(MORE);
        // It acknowledges in time.
        let acks = out.clone();
        let late = std::thread::spawn(move || {
            std::thread::sleep(PATIENCE / 10);
            acks.ack(2 * 1024 * 1024);
        });
        out.deliver(b"one".to_vec());
        late.join().unwrap();
        assert_eq!(take(&got), [piece("one")]);
        // It does not: the program goes on, and the page gets what it missed when it has written the rest.
        out.sent(MORE);
        out.deliver(b"missed".to_vec());
        assert!(out.is_behind() && take(&got).is_empty());
        out.look();
        assert!(out.is_behind());
        out.ack(out.unacknowledged() - 1000);
        out.look();
        assert!(!out.is_behind());
        assert!(matches!(take(&got)[..], [SessionEvent::Screen { .. }]));
        // Without a page nothing waits.
        out.sent(MORE);
        out.detach();
        out.deliver(b"on".to_vec());
        assert_eq!(out.unacknowledged(), 0);
    }
}
