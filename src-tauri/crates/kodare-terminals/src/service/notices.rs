//! Which notices the service sends while no window is there: that Claude Code asks or waits, in the app's own words. A
//! question stops the work and is always told; the rest is told at the app's pace. A window sends its own, as it knows what has the focus.

use std::collections::HashMap;
use std::time::Instant;

use super::messages::Listed;
use crate::pty::followers::waits::{Waiting, Waits, GAP};
use crate::pty::manager::Foreground;

#[derive(Default)]
pub struct Notices {
    waits: HashMap<String, Waits>,
    /// The last of each project.
    sent: HashMap<uuid::Uuid, Instant>,
}

impl Notices {
    /// Also while a window is there (`away` false): what it has told is no news when it goes.
    pub fn due<'a>(
        &mut self,
        all: &'a [Listed],
        away: bool,
        wanted: impl Fn(Waiting) -> bool,
        now: Instant,
    ) -> Vec<(&'a Listed, Waiting)> {
        self.waits
            .retain(|id, _| all.iter().any(|t| t.session == *id));
        let mut due = Vec::new();
        for t in all {
            let runs = t.foreground == Foreground::Claude;
            let waits = self.waits.entry(t.session.clone()).or_default();
            let status = t.claude.as_ref().filter(|_| runs);
            // Without a window nothing starts again what the usage rules hold: it waits for the user.
            let Some(news) = waits.look(status, false, false) else {
                continue;
            };
            let last = self.sent.get(&t.project.uuid);
            let early = last.is_some_and(|at| now.saturating_duration_since(*at) < GAP);
            if away && (news == Waiting::Asking || !early) && wanted(news) {
                self.sent.insert(t.project.uuid, now);
                due.push((t, news));
            }
        }
        due
    }
}
