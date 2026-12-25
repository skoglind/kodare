//! What is known of an agent's terminal: its output, the program in the foreground, the hooks' last report and
//! what the user typed. From that and the screen it says whether a line may be typed now. Uncertain counts as unsent.

use super::rules::{self, Input, Submitted};
use crate::agent::prompt::{prompt, Prompt};
use crate::agent::AgentId;
use crate::claude_hooks::ClaudeState;
use crate::pty::hooks::ClaudeStatus;
use crate::pty::manager::Foreground;

/// So long after a key its echo may be on its way.
pub const TYPE_QUIET_MS: i64 = 1000;

/// In ms: `now` for how long ago, `wall` for what is compared with the hooks' times.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Clock {
    pub now: i64,
    pub wall: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Blocked {
    /// Claude Code is not in the foreground.
    Stopped,
    Question,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Draft {
    None,
    /// The prompt is seen empty, but what was typed may not be drawn yet.
    Unsure,
    Unsent,
}

/// Whether a line may be typed now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Judgement {
    pub blocked: Option<Blocked>,
    pub draft: Draft,
}

/// For the page: what it shows, and what the pause of an idle project goes by.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Typed {
    /// The prompt may hold text that was not sent.
    pub unsent: bool,
    /// [`State::answered`]
    pub answered: bool,
    /// [`State::last_input`]
    pub last_input: Option<i64>,
}

/// An Enter waiting for the hooks to confirm it, and the count of inputs then.
struct Waiting {
    submitted: Submitted,
    inputs: u64,
}

pub struct State {
    agent: AgentId,
    foreground: Option<Foreground>,
    hook: Option<ClaudeStatus>,
    last_output: i64,
    /// The prompt may hold text that was not sent.
    dirty: bool,
    /// The first character of the draft: it may make it a command.
    lead: Option<char>,
    waiting: Option<Waiting>,
    inputs: u64,
    input: Option<Clock>,
    /// The terminal is gone.
    ended: bool,
    /// Another line is on its way in one write.
    pub(super) sending: bool,
    /// When Kodare last gave a slash command: what it opens is not drawn at once.
    pub(super) command: Option<i64>,
}

/// `screen` is None everywhere when it cannot be read.
impl State {
    /// `ran_before`: nobody saw what was typed there until now.
    pub fn new(agent: AgentId, now: i64, ran_before: bool) -> Self {
        Self {
            agent,
            foreground: None,
            hook: None,
            last_output: now,
            // A prompt that cannot be read could never be seen to be empty again.
            dirty: ran_before && prompt(agent).is_some(),
            lead: None,
            waiting: None,
            inputs: 0,
            input: None,
            ended: false,
            sending: false,
            command: None,
        }
    }

    pub fn agent(&self) -> AgentId {
        self.agent
    }

    /// None: Kodare never types to it, and what the user typed says nothing of its prompt.
    pub(super) fn prompt(&self) -> Option<&'static Prompt> {
        prompt(self.agent)
    }

    pub fn output(&mut self, now: i64) {
        self.last_output = now;
    }

    pub fn status(&mut self, foreground: Foreground, hook: Option<ClaudeStatus>) {
        self.foreground = Some(foreground);
        self.hook = hook;
        let confirmed = self.waiting.as_ref().is_some_and(|w| {
            w.inputs == self.inputs && rules::submit_confirmed(w.submitted, self.hook.as_ref())
        });
        if confirmed {
            self.dirty = false;
            self.waiting = None;
        }
    }

    /// Everything on its way to the terminal: keys, pastes, and the terminal's own reports.
    pub fn input(&mut self, data: &str, clock: Clock, screen: Option<&str>) {
        let kind = rules::classify_input(self.prompt(), data);
        if kind == Input::None {
            return;
        }
        self.inputs += 1;
        self.input = Some(clock);
        let Some(prompt) = self.prompt() else {
            return;
        };
        let asks = self.verdict() == Some(ClaudeState::Asking);
        // These keys answer the question on the screen and never reach the prompt behind it. A screen that cannot be
        // read is no question here: this only lets keys leave the prompt's state alone, so it must not guess.
        if kind == Input::Draft && (asks || screen.is_some_and(prompt.asks)) {
            return;
        }
        let waited = self.waiting.take().is_some();
        let typed = rules::typed_text(data);
        if !self.dirty || waited {
            self.lead = typed.chars().next();
        }
        if kind == Input::Draft {
            self.dirty = true;
            return;
        }
        // This Enter answered a question: the draft is still in the prompt.
        if self.on_screen(screen) {
            return;
        }
        let sends_text = (self.dirty && !waited) || typed != prompt.send;
        // `\` + Enter, a history search and an accepted completion leave the text in the prompt, so an Enter counts only
        // once the hooks confirm it. Commands and shell mode fire no UserPromptSubmit: theirs counts at once.
        let command = self.lead.is_some_and(|c| prompt.commands.contains(&c));
        let confirmable = rules::hooks_live(self.hook.as_ref()) && !command;
        self.dirty = sends_text && confirmable;
        if self.dirty {
            let idle = self.verdict() == Some(ClaudeState::Idle);
            self.waiting = Some(Waiting {
                submitted: Submitted {
                    at: clock.wall,
                    idle,
                },
                inputs: self.inputs,
            });
        }
    }

    /// Kodare's own text is in the prompt until its Enter: nothing else goes in after it. A whole line leaves nothing.
    pub fn wrote(&mut self, data: &str) {
        let Some(prompt) = self.prompt() else {
            return;
        };
        if data == prompt.send {
            self.dirty = false;
        } else if !data.ends_with(prompt.send) {
            self.dirty = true;
        }
    }

    /// For the log: nothing of what was typed.
    pub fn describe(&self, now: i64) -> String {
        let hooks = self.hook.as_ref().map_or("no hooks".to_owned(), |h| {
            let event = h.event.as_deref().unwrap_or("no event");
            format!("hooks {:?} by {event}, unhooked {}", h.state, h.unhooked).to_lowercase()
        });
        let key = self
            .input
            .map_or("none".to_owned(), |k| format!("{} ms ago", now - k.now));
        format!(
            "{:?}; {hooks}; dirty {}, Enter waits {}; last key {key}, last output {} ms ago",
            self.foreground,
            self.dirty,
            self.waiting.is_some(),
            now - self.last_output,
        )
    }

    pub fn judge(&mut self, now: i64, screen: Option<&str>) -> Judgement {
        Judgement {
            blocked: self.blocked(screen),
            draft: self.draft(now, screen),
        }
    }

    pub(super) fn blocked(&self, screen: Option<&str>) -> Option<Blocked> {
        if self.ended || self.foreground != Some(Foreground::Claude) {
            return Some(Blocked::Stopped);
        }
        // Of an agent whose questions Kodare cannot see, its hooks alone tell.
        let seen = self.prompt().is_some() && self.on_screen(screen);
        let asks = self.verdict() == Some(ClaudeState::Asking) || seen;
        asks.then_some(Blocked::Question)
    }

    /// A prompt seen empty makes it clean, but not right after a key, nor before a busy Claude Code drew anything.
    pub(crate) fn draft(&mut self, now: i64, screen: Option<&str>) -> Draft {
        let holds_text =
            |p: &Prompt| p.always_seen && screen.is_some_and(|s| !(p.asks)(s) && !(p.is_empty)(s));
        self.dirty |= self.prompt().is_some_and(holds_text);
        if !self.dirty {
            return Draft::None;
        }
        let empty = |p: &Prompt| screen.is_some_and(p.is_empty);
        if !self.prompt().is_some_and(empty) {
            return Draft::Unsent;
        }
        let busy = self.verdict() == Some(ClaudeState::Busy);
        let may_come = self.input.is_some_and(|key| {
            now - key.now < TYPE_QUIET_MS || (busy && self.last_output <= key.now)
        });
        if may_come {
            return Draft::Unsure;
        }
        self.dirty = false;
        self.waiting = None;
        Draft::None
    }

    pub fn typed(&mut self, now: i64, screen: Option<&str>) -> Typed {
        let runs = !self.ended && self.foreground == Some(Foreground::Claude);
        Typed {
            unsent: runs && self.draft(now, screen) != Draft::None,
            answered: self.answered(screen),
            last_input: self.last_input(),
        }
    }

    /// Whether the user typed since the question the hooks speak of was put, and none is on the screen.
    pub fn answered(&self, screen: Option<&str>) -> bool {
        let put = self.hook.as_ref().and_then(|h| h.at);
        let typed = self.last_input();
        put.zip(typed).is_some_and(|(put, typed)| typed >= put) && !self.on_screen(screen)
    }

    /// Whether the agent's question is there; true when that cannot be seen.
    fn on_screen(&self, screen: Option<&str>) -> bool {
        let asks = |p: &Prompt| screen.is_none_or(p.asks);
        self.prompt().is_none_or(asks)
    }

    /// In ms since the epoch; None when Claude Code does not run or nothing was typed.
    pub fn last_input(&self) -> Option<i64> {
        let runs = self.foreground == Some(Foreground::Claude);
        self.input.filter(|_| runs).map(|key| key.wall)
    }

    pub fn end(&mut self) {
        self.ended = true;
    }

    pub fn ended(&self) -> bool {
        self.ended
    }

    /// Counts what the user typed, so that typing meanwhile is noticed.
    pub fn inputs(&self) -> u64 {
        self.inputs
    }

    pub fn hooks_live(&self) -> bool {
        rules::hooks_live(self.hook.as_ref())
    }

    /// Whether its hooks have named no session yet.
    pub(super) fn has_no_session(&self) -> bool {
        self.hooks_live() && self.hook.as_ref().is_some_and(|h| h.session_id.is_none())
    }

    pub fn quiet(&self, now: i64) -> bool {
        self.quiet_ms(now) >= TYPE_QUIET_MS
    }

    pub fn quiet_ms(&self, now: i64) -> i64 {
        now - self.last_output
    }

    /// Nothing that the user's last key or Kodare's last command opens can still be on its way to the screen.
    pub fn settled(&self, now: i64) -> bool {
        let last = self.input.map(|key| key.now).max(self.command);
        last.is_none_or(|t| now - t >= TYPE_QUIET_MS)
    }

    pub(super) fn prompt_is_clean(&mut self) {
        self.dirty = false;
    }

    /// What the hooks say about typing now; None without usable hook data.
    pub fn verdict(&self) -> Option<ClaudeState> {
        let state = self.hook.as_ref()?.state;
        matches!(
            state,
            ClaudeState::Idle | ClaudeState::Busy | ClaudeState::Asking
        )
        .then_some(state)
    }
}

#[cfg(test)]
mod tests {
    use super::super::table;
    use super::*;
    use serde_json::{json, Value};

    const CASES: &str = include_str!("steps.json");

    /// The hooks' clock is another one than the terminal's, here by so much.
    const APART: i64 = 1_000_000;

    fn run(case: &Value) -> Vec<String> {
        let mut wrong = Vec::new();
        let mut now = 1000;
        let mut screen = Some("> ".to_owned());
        let mut state = State::new(
            table::agent(&case["agent"]),
            now - APART,
            case["ranBefore"] == true,
        );
        for (n, step) in case["steps"].as_array().unwrap().iter().enumerate() {
            now = step.get("at").and_then(Value::as_i64).unwrap_or(now);
            let clock = Clock {
                now: now - APART,
                wall: now,
            };
            if let Some((foreground, hooks)) = table::seen(step) {
                state.status(foreground, hooks);
            }
            if let Some(data) = step.get("input") {
                state.input(data.as_str().unwrap(), clock, screen.as_deref());
            }
            if step.get("output").is_some() {
                state.output(clock.now);
            }
            if let Some(shown) = step.get("screen") {
                screen = shown.as_str().map(str::to_owned);
            }
            let Some(expected) = step.get("expect") else {
                continue;
            };
            let Judgement { blocked, draft } = state.judge(clock.now, screen.as_deref());
            let said = json!({
                "blocked": blocked.map(|b| match b {
                    Blocked::Stopped => "stopped",
                    Blocked::Question => "question",
                }),
                "draft": match draft {
                    Draft::None => "none",
                    Draft::Unsure => "unsure",
                    Draft::Unsent => "unsent",
                },
                "answered": state.answered(screen.as_deref()),
                "lastInput": state.last_input(),
            });
            let mut expected = expected.as_object().unwrap().clone();
            if expected.contains_key("draft") {
                // Nothing keeps a line back, unless it is said.
                expected.entry("blocked").or_insert(Value::Null);
            }
            for (what, value) in &expected {
                if said[what] != *value {
                    wrong.push(format!(
                        "{}, step {n}, {what}: {}",
                        case["name"], said[what]
                    ));
                }
            }
        }
        wrong
    }

    #[test]
    fn a_line_is_kept_from_a_question_a_shell_and_a_draft() {
        let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
        let wrong: Vec<String> = cases.iter().flat_map(run).collect();
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }
}
