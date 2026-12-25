//! When it is news that a project's Claude Code waits for the user: once for each question and each ended turn. What is
//! marked in the window, and until it is seen, is the window's.

use kodare_core::settings::NotifyWaiting;

use crate::agent::AgentId;
use crate::claude_hooks::{ClaudeState, Last};
use crate::pty::hooks::ClaudeStatus;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Waiting {
    Asking,
    Waiting,
}

/// The idle of a session that has only just started is no news. `goes_on`: the usage rules stopped it, and it goes on
/// without the user.
pub fn waiting(s: &ClaudeStatus, goes_on: bool) -> Option<Waiting> {
    match (s.state, s.last()) {
        (ClaudeState::Asking, _) => Some(Waiting::Asking),
        (ClaudeState::Idle, _) if goes_on => None,
        (ClaudeState::Idle, None | Some(Last::Started)) => None,
        (ClaudeState::Idle, _) => Some(Waiting::Waiting),
        _ => None,
    }
}

/// The user's choice.
pub fn is_wanted(notify: NotifyWaiting, what: Waiting) -> bool {
    match notify {
        NotifyWaiting::Off => false,
        NotifyWaiting::Questions => what == Waiting::Asking,
        NotifyWaiting::All => true,
    }
}

/// Between two notices of one project.
pub const GAP: std::time::Duration = std::time::Duration::from_secs(30);

/// For a notice's body: hidden characters and line breaks dropped, `&`, `<` and `>` escaped, at most `max` characters.
pub fn plain(text: &str, max: usize) -> String {
    let shown = kodare_core::text::without_hidden(text);
    let kept = shown.chars().filter(|c| !c.is_control()).take(max);
    kept.collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// The notice's summary and body.
pub fn notice(waiting: Waiting, agent: AgentId, project: &str) -> (String, String) {
    let name = plain(project, 80);
    let (summary, what) = match waiting {
        Waiting::Asking => (
            "is asking you",
            "It needs an answer in its terminal before it can go on.",
        ),
        Waiting::Waiting => (
            "is waiting for you",
            "It finished and waits for your next prompt.",
        ),
    };
    let summary = format!("{} {summary}", agent.name());
    (summary, format!("in {name}\n{what}"))
}

/// One project's.
#[derive(Default)]
pub struct Waits {
    /// And when the hooks say it began.
    now: Option<(Waiting, i64)>,
    /// The user has not been told of it.
    untold: bool,
}

impl Waits {
    /// `pausing`: what it does is the idle pause's, and no news but its questions.
    pub fn look(
        &mut self,
        status: Option<&ClaudeStatus>,
        pausing: bool,
        goes_on: bool,
    ) -> Option<Waiting> {
        let next = status.and_then(|s| waiting(s, goes_on));
        let asks = |w: Option<Waiting>| w == Some(Waiting::Asking);
        if pausing && !asks(next) && !asks(self.now.map(|(w, _)| w)) {
            return None;
        }
        let (Some(next), Some(s)) = (next, status) else {
            self.now = None;
            return None;
        };
        let at = s.at.unwrap_or(0);
        let news = match self.now {
            // A notification only reminds of the question that is open.
            Some((was, since)) if was == next => {
                next == Waiting::Asking && s.last() != Some(Last::Reminded) && at > since
            }
            _ => true,
        };
        if news {
            self.now = Some((next, at));
            self.untold = true;
        }
        news.then_some(next)
    }

    /// What still waits, until [`Self::told`].
    pub fn untold(&self) -> Option<Waiting> {
        self.now.filter(|_| self.untold).map(|(what, _)| what)
    }

    pub fn told(&mut self) {
        self.untold = false;
    }
}
