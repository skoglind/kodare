//! What reaches the terminal in one queue, so that its order holds and a key waits for nothing: each event is met with the
//! screen as it was then, right before the next output changes it.

use std::sync::Mutex;
use std::time::Instant;

use kodare_core::sync::lock;
use kodare_core::time::now_ms;

use super::rules;
use super::state::{Clock, State};
use crate::agent::AgentId;
use crate::pty::hooks::ClaudeStatus;
use crate::pty::manager::Foreground;

pub enum Event {
    /// The user's, or the terminal's own reports.
    Keys(String),
    /// Kodare's own text, or its Enter.
    Own(String),
    /// Another page has the terminal: it did not see what was typed before.
    Loaded,
}

#[derive(Default)]
pub struct Queue(Mutex<Vec<(Event, Clock)>>);

impl Queue {
    pub fn push(&self, event: Event) {
        lock(&self.0).push((event, clock()));
    }

    pub fn clear(&self) {
        lock(&self.0).clear();
    }

    pub fn is_empty(&self) -> bool {
        lock(&self.0).is_empty()
    }
}

pub fn clock() -> Clock {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    let since = START.get_or_init(Instant::now).elapsed().as_millis();
    Clock {
        now: i64::try_from(since).unwrap_or(i64::MAX),
        wall: now_ms(),
    }
}

pub struct Followed {
    state: State,
    /// A long paste comes in pieces.
    in_paste: bool,
}

impl Followed {
    pub fn new(agent: AgentId, now: i64) -> Self {
        Self::of(State::new(agent, now, false))
    }

    fn of(state: State) -> Self {
        Self {
            state,
            in_paste: false,
        }
    }

    /// What waits, by the `screen` it met; asked for only when something waits.
    pub fn catch_up(&mut self, queue: &Queue, screen: impl FnOnce() -> Option<String>) {
        let waiting = std::mem::take(&mut *lock(&queue.0));
        if waiting.is_empty() {
            return;
        }
        let screen = screen();
        for (event, at) in waiting {
            self.take(event, at, screen.as_deref());
        }
    }

    pub fn state(&mut self) -> &mut State {
        &mut self.state
    }

    pub fn output(&mut self, now: i64) {
        self.state.output(now);
    }

    pub fn status(&mut self, foreground: Foreground, claude: Option<ClaudeStatus>) {
        self.state.status(foreground, claude);
    }

    fn take(&mut self, event: Event, at: Clock, screen: Option<&str>) {
        match event {
            Event::Keys(data) => self.keys(data, at, screen),
            Event::Own(data) => self.state.wrote(&data),
            Event::Loaded => *self = Self::of(State::new(self.state.agent(), at.now, true)),
        }
    }

    fn keys(&mut self, data: String, at: Clock, screen: Option<&str>) {
        let data = if self.in_paste {
            format!("{}{data}", rules::PASTE_START)
        } else {
            data
        };
        self.in_paste = rules::ends_in_paste(&data);
        self.state.input(&data, at, screen);
    }
}
