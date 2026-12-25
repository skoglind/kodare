//! The state of an agent that says itself in the terminal what it does (`crate::pty::screen::Status`), in the words that the
//! hooks write.

use crate::claude_hooks::{ClaudeState, HookState, ASKED, DRAFT};
use crate::pty::hooks::ClaudeStatus;
use crate::pty::screen::Status;

/// A prompt has an event at once. With none so long after the first, the user has not let the hooks run.
const HOOKS_WITHIN_MS: i64 = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Said {
    status: Status,
    /// ms since the epoch.
    at: i64,
    prompts: u32,
    /// When the first of them began.
    begun: Option<i64>,
    /// It came to rest from work without a result.
    stopped: bool,
    /// The user may have begun a text that is not sent.
    draft: bool,
    /// Kodare is about to begin the next turn, which leaves that text.
    woken: bool,
}

impl Said {
    /// What holds from `at` on, when the terminal's program said `status` after `before`.
    pub fn next(before: Option<Said>, status: Option<Status>, at: i64) -> Option<Said> {
        let status = status?;
        let was = before.map(|b| b.status);
        if was == Some(status) {
            return before;
        }
        let prompts = before.map_or(0, |b| b.prompts);
        // A question before the first prompt is about the folder, not a turn.
        let in_a_turn = prompts > 0 && matches!(was, Some(Status::Working | Status::Blocked(_)));
        let begins = status == Status::Working && !in_a_turn;
        let prompts = prompts + u32::from(begins);
        Some(Said {
            status,
            at,
            prompts,
            begun: before.and_then(|b| b.begun).or(begins.then_some(at)),
            stopped: status == Status::Idle && in_a_turn,
            draft: match status {
                Status::Idle => true,
                _ if begins => before.is_some_and(|b| b.draft && b.woken),
                _ => before.is_some_and(|b| b.draft),
            },
            woken: !begins && before.is_some_and(|b| b.woken),
        })
    }

    /// Kodare gives it a line that begins a turn, beside what is in its prompt.
    pub fn woken(self) -> Said {
        Said {
            woken: true,
            ..self
        }
    }

    fn detail(self) -> Option<String> {
        (self.status == Status::Done && self.draft).then(|| DRAFT.to_owned())
    }

    /// What a hook would have said of a turn's end, and when; None once something follows.
    pub fn rested(self) -> Option<(HookState, &'static str, i64)> {
        let state = match self.status {
            Status::Idle if self.stopped => HookState::Interrupted,
            Status::Done | Status::Error => HookState::Idle,
            _ => return None,
        };
        Some((state, self.state().1, self.at))
    }

    fn state(self) -> (ClaudeState, &'static str) {
        match self.status {
            Status::Idle if self.stopped => (ClaudeState::Unknown, "Interrupt"),
            // Before its first turn, and once the user has begun to write after one.
            Status::Idle => (ClaudeState::Idle, "SessionStart"),
            Status::Done => (ClaudeState::Idle, "Stop"),
            Status::Error => (ClaudeState::Idle, "StopFailure"),
            Status::Working => (ClaudeState::Busy, "UserPromptSubmit"),
            Status::Blocked(_) => (ClaudeState::Asking, ASKED),
        }
    }
}

/// None: it has said nothing, as an older version does.
pub fn status(said: Option<Said>) -> ClaudeStatus {
    let known = said.map(Said::state);
    ClaudeStatus {
        state: known.map_or(ClaudeState::Unknown, |(state, _)| state),
        event: known.map(|(_, event)| event.to_owned()),
        detail: said.and_then(Said::detail),
        session_id: None,
        background_tasks: None,
        scheduled: false,
        prompts: said.map_or(0, |s| s.prompts),
        at: said.map(|s| s.at),
        usage: None,
        unhooked: false,
        started_at: None,
        interrupted: None,
    }
}

/// Both of one agent: `hooks` is what those it was started with say, None without them. They know its session and count the
/// prompts that ask for work; what it does it says best itself.
pub fn with_hooks(said: Option<Said>, hooks: Option<ClaudeStatus>, now: i64) -> ClaudeStatus {
    let says = status(said);
    let Some(hooks) = hooks else {
        return ClaudeStatus {
            unhooked: said.is_some(),
            ..says
        };
    };
    let heard = hooks.event.is_some();
    let begun = said.and_then(|s| s.begun);
    let silent = !heard && begun.is_some_and(|at| now - at >= HOOKS_WITHIN_MS);
    ClaudeStatus {
        unhooked: said.is_some() && (hooks.unhooked || silent),
        session_id: hooks.session_id,
        prompts: if heard { hooks.prompts } else { says.prompts },
        started_at: hooks.started_at,
        interrupted: hooks.interrupted,
        ..says
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pty::screen::Screen;

    /// Each report, and what holds after it.
    fn follow(steps: &[(&str, &str, &str, u32)]) {
        let mut screen = Screen::new(80, 24);
        let mut said = None;
        for (at, (report, state, event, prompts)) in steps.iter().enumerate() {
            let _ = screen.feed(format!("\x1b]7501;{report}\x1b\\").as_bytes());
            said = Said::next(said, screen.status(), at as i64);
            let now = serde_json::to_value(status(said)).unwrap();
            let event = Some(*event).filter(|e| !e.is_empty());
            assert_eq!(now["state"], *state, "{at} {report}");
            assert_eq!(now["event"].as_str(), event, "{at} {report}");
            assert_eq!(now["prompts"], *prompts, "{at} {report}");
        }
    }

    /// As Codex 0.180.0 wrote it.
    #[test]
    fn codex_works_asks_ends_and_is_stopped() {
        let asks = "state=blocked:app=codex:kind=permission";
        follow(&[
            (
                "state=blocked:app=codex:kind=permission:id=startup/hooks",
                "asking",
                "PermissionRequest",
                0,
            ),
            ("state=clear:id=startup/hooks", "unknown", "", 0),
            ("state=idle:app=codex", "idle", "SessionStart", 0),
            ("state=working:app=codex", "busy", "UserPromptSubmit", 1),
            ("state=done:app=codex", "idle", "Stop", 1),
            // The user began to write.
            ("state=idle:app=codex", "idle", "SessionStart", 1),
            ("state=working:app=codex", "busy", "UserPromptSubmit", 2),
            (asks, "asking", "PermissionRequest", 2),
            ("state=working:app=codex", "busy", "UserPromptSubmit", 2),
            // The user said no, or pressed Esc.
            ("state=idle:app=codex", "unknown", "Interrupt", 2),
            ("state=working:app=codex", "busy", "UserPromptSubmit", 3),
            ("state=error:app=codex", "idle", "StopFailure", 3),
            ("state=idle:app=codex", "idle", "SessionStart", 3),
        ]);
    }

    /// As Qwen Code 1.0.0-preview.2 wrote it.
    #[test]
    fn qwen_code_1_asks_about_the_folder_and_works_while_an_agent_of_its_does() {
        let works = |n| ("state=working:app=qwen", "busy", "UserPromptSubmit", n);
        let done = |n| ("state=done:app=qwen", "idle", "Stop", n);
        let still = |report, n| (report, "busy", "UserPromptSubmit", n);
        follow(&[
            (
                "state=blocked:kind=permission:app=qwen:msg=QXBwcm92YWwgcmVxdWlyZWQ=",
                "asking",
                "PermissionRequest",
                0,
            ),
            ("state=idle:app=qwen", "idle", "SessionStart", 0),
            works(1),
            done(1),
            works(2),
            ("state=idle:app=qwen", "unknown", "Interrupt", 2),
            works(3),
            (
                "state=blocked:kind=question:app=qwen:msg=QW5zd2VyIHJlcXVlc3RlZCBieSBhZ2VudA==",
                "asking",
                "PermissionRequest",
                3,
            ),
            works(3),
            done(3),
            works(4),
            still(
                "state=working:id=a-ageneral-purpose-e7f46d6917e9c:app=qwen:title=TG9vayBhcm91bmQ=",
                4,
            ),
            // Its own turn is over.
            still("state=done:app=qwen", 4),
            (
                "state=clear:id=a-ageneral-purpose-e7f46d6917e9c",
                "idle",
                "Stop",
                4,
            ),
            works(5),
            done(5),
            ("state=clear", "unknown", "", 0),
        ]);
    }
}
