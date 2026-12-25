//! One line on its way to the agent: through its hooks when they can carry it, else typed. In one write with its Enter
//! while the hooks can hold back a question, else text, a look, and Enter.

use serde::{Deserialize, Serialize};

use super::rules::{self, PASTE_END, PASTE_START};
use super::state::{Blocked, Draft, State};
use crate::agent::prompt::Prompt;
use crate::agent::AgentId;
use crate::claude_hooks::ClaudeState;
use crate::session_tell::Told;

pub const ENTER_DELAY_MS: i64 = 150;
pub const HOOK_POLL_MS: i64 = 250;
pub const TYPE_WAIT_MAX_MS: i64 = 10_000;
const TYPE_POLL_MS: i64 = 100;
const UNTELL_POLL_MS: i64 = 500;
const UNTELL_MAX_MS: i64 = 3_000;

const UNSENT: &str = "Your unsent text is in the prompt: send it, or clear it and press Enter";
/// In a reason: the agent's name, put in by [`NotTyped::by`].
const AGENT: &str = "{agent}";
const QUESTION: &str = "{agent} is asking a question";
pub(super) const BUSY: &str = "{agent} is busy";
const STOPPED: &str = "{agent} stopped";
pub(super) const CANCELLED: &str = "Cancelled";
const MAY_BE_TOLD: &str =
    "It could not be taken back from {agent}'s hooks: {agent} may still be told";
pub const NOT_RUNNING: &str = "{agent} is not running";
const NOT_TYPED_TO: &str = "Kodare does not type to this agent";
const NO_SESSION: &str = "It can be told something once it has had a first prompt from you";
pub(crate) const NOT_PLAIN: &str = "not a plain single line; nothing was typed";

/// The terminal the line goes to. Nothing here waits but `sleep`.
pub trait Terminal {
    /// In ms, as [`State`] counts.
    fn now(&self) -> i64;
    fn sleep(&self, ms: i64);
    /// The state with all that came until now, and the screen; None: it cannot be read.
    fn look<R>(&self, with: impl FnOnce(&mut State, Option<&str>) -> R) -> R;
    /// The program asked for pastes to be marked.
    fn bracketed(&self) -> bool;
    /// Whether whole lines can be sent.
    fn gated(&self) -> bool;
    /// Only while Claude Code is in the foreground.
    fn write(&self, data: &str) -> Result<(), String>;
    /// A whole line, while no question can open under it. False: not now, or the user has typed since `inputs` were
    /// counted; nothing was written.
    fn send(&self, data: &str, inputs: u64) -> Result<bool, String>;
    /// The same line each time. None: it failed.
    fn tell(&self, line: &str, idle_only: bool) -> Option<Told>;
    /// Takes it back; true when it was given already. None: not known, so it may still be told.
    fn untell(&self) -> Option<bool>;
}

/// How a line may go.
#[derive(Debug, Clone, Copy, Default)]
pub struct How {
    /// Through the hooks first; the value: only while Claude Code is idle.
    pub hooks: Option<bool>,
    /// Typed only while it is idle.
    pub idle_only: bool,
    /// Waits without a limit while it may be sent whole.
    pub patient: bool,
}

/// Through the hooks, also in a turn, else typed when it is free.
pub const HOOKS_THEN_TYPED: How = How {
    hooks: Some(false),
    idle_only: false,
    patient: false,
};
/// Work for one at rest.
pub const INSTRUCTION: How = How {
    hooks: Some(true),
    idle_only: true,
    patient: false,
};

/// What a line is: what it may say, and how it goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Kind {
    /// What Kodare tells it. Typed into a turn that goes on it would lie in Claude Code's queue, unknown to the hooks.
    Tell { idle_only: bool },
    /// The worklog's line.
    Resume,
    /// Before a close.
    Save,
    /// A slash command. `patient`: as long as a tool call that may ask is under way; the user sees that and can cancel.
    Command { idle_only: bool, patient: bool },
    /// The user's own words.
    Prompt,
}

impl Kind {
    pub fn how(self) -> How {
        match self {
            Kind::Tell { idle_only } => How {
                hooks: Some(idle_only),
                ..INSTRUCTION
            },
            Kind::Resume | Kind::Save => HOOKS_THEN_TYPED,
            Kind::Command { idle_only, patient } => How {
                hooks: None,
                idle_only,
                patient,
            },
            Kind::Prompt => How::default(),
        }
    }

    /// An agent without a `prompt` gets no typed line at all ([`give`]); what its hooks carry is held to the same.
    pub fn takes(self, prompt: Option<&Prompt>, line: &str) -> bool {
        match self {
            Kind::Tell { .. } => rules::tellable(line),
            Kind::Resume => rules::resumable(line),
            Kind::Save => rules::is_save_line(line),
            Kind::Command { .. } => prompt.is_none_or(|p| (p.sendable)(line)),
            Kind::Prompt => prompt.is_none_or(|p| rules::promptable(p, line)),
        }
    }
}

/// For the page: why it was not typed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Given {
    /// None: Claude Code has it.
    pub why: Option<String>,
    /// The text is in the prompt, without its Enter.
    pub text_typed: bool,
    /// The hooks may still give it, so it is not to be given again. Left out when false: the message is then what a Kodare
    /// that does not know it sends and reads.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub may_be_told: bool,
}

impl Given {
    pub fn result(self) -> Result<(), NotTyped> {
        let Given {
            why,
            text_typed,
            may_be_told,
        } = self;
        why.map_or(Ok(()), |why| {
            Err(NotTyped {
                why,
                text_typed,
                may_be_told,
            })
        })
    }
}

impl From<Result<(), NotTyped>> for Given {
    fn from(result: Result<(), NotTyped>) -> Self {
        result.map_or_else(
            |not| Given {
                why: Some(not.why),
                text_typed: not.text_typed,
                may_be_told: not.may_be_told,
            },
            |()| Given::default(),
        )
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NotTyped {
    pub why: String,
    /// The text is in the prompt, without its Enter.
    pub text_typed: bool,
    /// The hooks may still give it, so it is not to be given again.
    pub may_be_told: bool,
}

impl NotTyped {
    pub(crate) fn new(why: impl Into<String>) -> Self {
        Self {
            why: why.into(),
            ..Self::default()
        }
    }

    /// With the name of the agent that it was for.
    pub fn by(mut self, agent: AgentId) -> Self {
        self.why = self.why.replace(AGENT, agent.name());
        self
    }

    fn without_enter(why: impl Into<String>) -> Self {
        Self {
            why: why.into(),
            text_typed: true,
            ..Self::default()
        }
    }
}

/// Returns when Claude Code has the line, or says why not. `cancelled` is asked before each try.
pub fn give(
    terminal: &impl Terminal,
    line: &str,
    how: How,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), NotTyped> {
    if let Some(idle_only) = how.hooks {
        if by_hooks(terminal, line, idle_only, cancelled)? {
            return Ok(());
        }
    }
    type_line(terminal, line, how, cancelled)
}

/// False: they had not given it, and do not any more. A lock that is busy is asked for again for a while.
fn untell(terminal: &impl Terminal) -> Result<bool, NotTyped> {
    let start = terminal.now();
    loop {
        if let Some(given) = terminal.untell() {
            return Ok(given);
        }
        if terminal.now() - start >= UNTELL_MAX_MS {
            return Err(NotTyped {
                may_be_told: true,
                ..NotTyped::new(MAY_BE_TOLD)
            });
        }
        terminal.sleep(UNTELL_POLL_MS);
    }
}

/// False: the hooks cannot carry it. A line given up is taken back, so it is told once.
fn by_hooks(
    terminal: &impl Terminal,
    line: &str,
    idle_only: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<bool, NotTyped> {
    let mut asked = false;
    loop {
        let (mut why, live) = terminal.look(|state, screen| {
            let busy = idle_only && state.verdict() == Some(ClaudeState::Busy);
            let why = blocked(state, screen).or(busy.then_some(BUSY));
            (why, state.hooks_live())
        });
        if cancelled() {
            why = Some(CANCELLED);
        }
        if why.is_some() || !live {
            if asked && untell(terminal)? {
                return Ok(true);
            }
            return why.map_or(Ok(false), |why| Err(NotTyped::new(why)));
        }
        match terminal.tell(line, idle_only) {
            Some(Told::Given) => return Ok(true),
            Some(Told::Waiting) => asked = true,
            Some(Told::No) | None => return untell(terminal),
        }
        terminal.sleep(HOOK_POLL_MS);
    }
}

/// What to do with the line at one look at the terminal.
enum Turn {
    /// In one write.
    Send,
    /// The text, then its Enter.
    Type,
    Wait,
}

fn type_line(
    terminal: &impl Terminal,
    line: &str,
    how: How,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), NotTyped> {
    if line.chars().any(char::is_control) {
        return Err(NotTyped::new(NOT_PLAIN));
    }
    let text = if terminal.bracketed() {
        format!("{PASTE_START}{line}{PASTE_END}")
    } else {
        line.to_owned()
    };
    let start = terminal.now();
    let prompt = terminal.look(|state, screen| match refused(state, start, screen) {
        Some(why) => Err(NotTyped::new(why)),
        None => state.prompt().ok_or_else(|| {
            let why = if state.has_no_session() {
                NO_SESSION
            } else {
                NOT_TYPED_TO
            };
            NotTyped::new(why)
        }),
    })?;
    loop {
        if cancelled() {
            return Err(NotTyped::new(CANCELLED));
        }
        let now = terminal.now();
        let (turn, whole, inputs) = terminal
            .look(|state, screen| {
                let whole = terminal.gated() && whole(state);
                let turn = claim(state, now, screen, whole, how.idle_only)?;
                Ok::<_, &str>((turn, whole, state.inputs()))
            })
            .map_err(NotTyped::new)?;
        let given = match turn {
            Turn::Send => send(terminal, prompt, &text, line, inputs),
            Turn::Type => type_text(terminal, prompt, &text, cancelled).map(|()| true),
            Turn::Wait => Ok(false),
        };
        if !matches!(turn, Turn::Wait) {
            terminal.look(|state, _| state.sending = false);
        }
        if given? {
            return Ok(());
        }
        if now - start > TYPE_WAIT_MAX_MS && !(how.patient && whole) {
            return Err(NotTyped::new(BUSY));
        }
        terminal.sleep(TYPE_POLL_MS);
    }
}

fn blocked(state: &mut State, screen: Option<&str>) -> Option<&'static str> {
    state.blocked(screen).map(|by| match by {
        Blocked::Stopped => STOPPED,
        Blocked::Question => QUESTION,
    })
}

/// Why nothing may go in now; what may still be drawn is no reason yet.
fn refused(state: &mut State, now: i64, screen: Option<&str>) -> Option<&'static str> {
    blocked(state, screen).or_else(|| (state.draft(now, screen) == Draft::Unsent).then_some(UNSENT))
}

/// Whether the hooks can hold back a question, so that a line goes in one write.
fn whole(state: &State) -> bool {
    let known = matches!(state.verdict(), Some(ClaudeState::Idle | ClaudeState::Busy));
    state.hooks_live() && known
}

/// The prompt is this line's from the look that finds it free, so that no other goes into it: `sending`, until it is through.
fn claim(
    state: &mut State,
    now: i64,
    screen: Option<&str>,
    whole: bool,
    idle_only: bool,
) -> Result<Turn, &'static str> {
    let turn = turn(state, now, screen, whole, idle_only)?;
    state.sending |= !matches!(turn, Turn::Wait);
    Ok(turn)
}

/// A dialog the hooks report stops the wait at once.
fn turn(
    state: &mut State,
    now: i64,
    screen: Option<&str>,
    whole: bool,
    idle_only: bool,
) -> Result<Turn, &'static str> {
    if state.ended() {
        return Err(STOPPED);
    }
    let busy = match state.verdict() {
        Some(ClaudeState::Asking) => return Err(QUESTION),
        verdict => verdict == Some(ClaudeState::Busy),
    };
    let waits = idle_only || state.prompt().is_some_and(|p| !p.in_a_turn);
    if busy && waits {
        return Err(BUSY);
    }
    let sure = state.draft(now, screen) != Draft::Unsure;
    let quiet = state.quiet(now);
    let (ready, turn) = if whole {
        (state.settled(now) && (busy || quiet), Turn::Send)
    } else {
        (quiet && !busy, Turn::Type)
    };
    if state.sending || !ready || !sure {
        return Ok(Turn::Wait);
    }
    refused(state, now, screen).map_or(Ok(turn), Err)
}

/// False: not now.
fn send(
    terminal: &impl Terminal,
    prompt: &Prompt,
    text: &str,
    line: &str,
    inputs: u64,
) -> Result<bool, NotTyped> {
    let sent = terminal.send(&format!("{text}{}", prompt.send), inputs);
    let now = terminal.now();
    if sent == Ok(true) && line.starts_with(prompt.commands) {
        terminal.look(|state, _| state.command = Some(now));
    }
    sent.map_err(NotTyped::new)
}

/// Looks again right before the Enter.
fn type_text(
    terminal: &impl Terminal,
    prompt: &Prompt,
    text: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), NotTyped> {
    let inputs = terminal.look(|state, _| {
        state.wrote(text);
        state.inputs()
    });
    let clean = || {
        terminal.look(|state, _| {
            if state.inputs() == inputs {
                state.prompt_is_clean();
            }
        });
    };
    if let Err(why) = terminal.write(text) {
        clean();
        return Err(NotTyped::new(why));
    }
    terminal.sleep(ENTER_DELAY_MS);
    if cancelled() {
        let why = "Cancelled; the text was typed but Enter was not sent";
        return Err(NotTyped::without_enter(why));
    }
    let why = terminal.look(|state, screen| {
        if state.inputs() != inputs {
            Some("You typed into {agent}'s prompt meanwhile; Enter was not sent")
        } else if state.blocked(screen).is_some() || state.verdict() == Some(ClaudeState::Busy) {
            Some("{agent} stopped, became busy or asked a question; Enter was not sent")
        } else {
            None
        }
    });
    if let Some(why) = why {
        return Err(NotTyped::without_enter(why));
    }
    if let Err(why) = terminal.write(prompt.send) {
        return Err(NotTyped::without_enter(format!(
            "{why} (Enter was not sent)"
        )));
    }
    clean();
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use serde_json::{json, Value};

    use super::super::state::{Clock, TYPE_QUIET_MS};
    use super::super::table;
    use super::*;

    const CASES: &str = include_str!("typing.json");
    const START: i64 = 1000;

    const LINE: &str = "Kodare: DEC-000012 answered";

    /// Its clock moves only in `sleep`, which lets the case's steps happen in time. What is typed is written down as
    /// `text` and `Enter`, or `whole` for both in one write; `taken back` is from the hooks.
    struct Fake<'a> {
        case: &'a Value,
        now: Cell<i64>,
        next: Cell<usize>,
        state: RefCell<State>,
        is: RefCell<serde_json::Map<String, Value>>,
        did: RefCell<Vec<Value>>,
    }

    impl<'a> Fake<'a> {
        fn new(case: &'a Value) -> Self {
            let is = json!({"screen": "> ", "free": true, "told": "waiting", "given": false});
            let fake = Self {
                case,
                now: Cell::new(START),
                next: Cell::new(0),
                state: RefCell::new(State::new(table::agent(&case["agent"]), START, false)),
                is: RefCell::new(is.as_object().unwrap().clone()),
                did: RefCell::default(),
            };
            fake.happen(START);
            fake
        }

        /// All that comes until `to`.
        fn happen(&self, to: i64) {
            let steps = self.case["steps"].as_array().unwrap();
            while let Some(step) = steps.get(self.next.get()) {
                let at = step["at"].as_i64().map_or(START, |at| START + at);
                if at > to {
                    break;
                }
                self.next.set(self.next.get() + 1);
                self.now.set(at);
                self.apply(step, at);
            }
            self.now.set(to);
        }

        fn apply(&self, step: &Value, at: i64) {
            let mut state = self.state.borrow_mut();
            if let Some((foreground, hooks)) = table::seen(step) {
                state.status(foreground, hooks);
            }
            if let Some(data) = step.get("input") {
                let clock = Clock { now: at, wall: at };
                state.input(data.as_str().unwrap(), clock, self.is("screen").as_str());
            }
            if step.get("output").is_some() {
                state.output(at);
            }
            if step.get("end").is_some() {
                state.end();
            }
            let step = step.as_object().unwrap().clone();
            self.is.borrow_mut().extend(step);
        }

        fn is(&self, what: &str) -> Value {
            self.is.borrow().get(what).cloned().unwrap_or_default()
        }

        fn did(&self, what: &str, data: &str) {
            let at = self.now() - START;
            let known = match (what, data.strip_prefix(line(self.case))) {
                ("write", Some("")) => "text",
                ("send", Some("\r")) => "whole",
                ("write", _) if data == "\r" => "Enter",
                ("taken back", _) => what,
                _ => return self.did.borrow_mut().push(json!([at, what, data])),
            };
            self.did.borrow_mut().push(json!([at, known]));
        }

        /// The hooks and the way in one write are there from the start for a line that they may carry.
        fn hooked(&self) -> bool {
            matches!(self.case["via"].as_str(), Some("tell" | "resume"))
        }

        /// A write begins: the user may type meanwhile, and it may fail.
        fn begin(&self) -> Result<(), String> {
            if let Some(data) = self.is("during").as_str() {
                let clock = Clock {
                    now: self.now(),
                    wall: self.now(),
                };
                self.look(|state, screen| state.input(data, clock, screen));
            }
            self.is("refuse")
                .as_str()
                .map_or(Ok(()), |why| Err(why.to_owned()))
        }
    }

    impl Terminal for Fake<'_> {
        fn now(&self) -> i64 {
            self.now.get()
        }
        fn sleep(&self, ms: i64) {
            assert!(self.now() < START + 130_000, "it never ends");
            self.happen(self.now() + ms);
        }
        fn look<R>(&self, with: impl FnOnce(&mut State, Option<&str>) -> R) -> R {
            with(&mut self.state.borrow_mut(), self.is("screen").as_str())
        }
        fn bracketed(&self) -> bool {
            self.case["bracketed"] == true
        }
        fn gated(&self) -> bool {
            self.case["gated"] == true || self.hooked()
        }
        fn write(&self, data: &str) -> Result<(), String> {
            self.begin()?;
            self.did("write", data);
            Ok(())
        }
        fn send(&self, data: &str, inputs: u64) -> Result<bool, String> {
            if let Some(held) = self.is("held").as_str() {
                let clock = Clock {
                    now: self.now(),
                    wall: self.now(),
                };
                self.look(|state, screen| state.input(held, clock, screen));
            }
            if self.look(|state, _| state.inputs()) != inputs {
                return Ok(false);
            }
            self.begin()?;
            let free = self.is("free") == true;
            if free {
                self.did("send", data);
            }
            Ok(free)
        }
        fn tell(&self, _: &str, _: bool) -> Option<Told> {
            match self.is("told").as_str().unwrap() {
                "given" => Some(Told::Given),
                "waiting" => Some(Told::Waiting),
                "no" => Some(Told::No),
                _ => None,
            }
        }
        fn untell(&self) -> Option<bool> {
            self.did("taken back", "");
            self.is("given").as_bool()
        }
    }

    fn line(case: &Value) -> &str {
        case["line"].as_str().unwrap_or(LINE)
    }

    fn how(case: &Value) -> How {
        let idle_only = case["idleOnly"] == true;
        match case["via"].as_str() {
            Some("tell") => Kind::Tell { idle_only }.how(),
            Some("resume") => Kind::Resume.how(),
            _ => How {
                hooks: None,
                idle_only,
                patient: case["patient"] == true,
            },
        }
    }

    #[test]
    fn a_line_goes_when_it_is_free_or_it_is_said_why_not() {
        let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
        let mut wrong = Vec::new();
        for case in &cases {
            let fake = Fake::new(case);
            let given = give(&fake, line(case), how(case), &|| fake.is("cancel") == true);
            let mut said = json!({ "at": fake.now() - START });
            if let Err(not) = given {
                said["why"] = json!(not.why);
            }
            if !fake.did.borrow().is_empty() {
                said["did"] = json!(*fake.did.borrow());
            }
            if case["expect"].get("draft").is_some() {
                let draft = fake.look(|state, screen| state.draft(fake.now(), screen));
                said["draft"] = json!(format!("{draft:?}").to_lowercase());
            }
            if said != case["expect"] {
                wrong.push(format!("{}: {said}, not {}", case["name"], case["expect"]));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    fn quiet() -> Value {
        json!({ "steps": [{ "claude": null }] })
    }

    #[test]
    fn each_kind_takes_only_its_own_lines() {
        let claude = crate::agent::prompt::prompt(crate::agent::AgentId::Claude);
        let tell = Kind::Tell { idle_only: true };
        let command = Kind::Command {
            idle_only: false,
            patient: true,
        };
        for (line, takes) in [
            ("Kodare: x", vec![tell, Kind::Resume, Kind::Prompt]),
            ("/compact", vec![command]),
            ("/limit-reset", vec![]),
            ("!rm x", vec![]),
            ("Kodare: x\r", vec![]),
        ] {
            let all = [tell, Kind::Resume, Kind::Save, command, Kind::Prompt];
            let is: Vec<_> = all.into_iter().filter(|k| k.takes(claude, line)).collect();
            assert_eq!(is, takes, "{line:?}");
        }
    }

    #[test]
    fn a_line_with_control_characters_is_never_typed() {
        let case = quiet();
        for line in ["a\rb", "a\x1b[201~", "a\u{9b}b", "a\n"] {
            let fake = Fake::new(&case);
            let refused = give(&fake, line, How::default(), &|| false).unwrap_err();
            assert_eq!(
                (refused.why.as_str(), refused.text_typed),
                (NOT_PLAIN, false)
            );
            assert!(fake.did.borrow().is_empty());
        }
    }

    #[test]
    fn a_line_waits_for_another_that_is_being_sent() {
        for whole in [true, false] {
            let mut case = quiet();
            case["gated"] = json!(true);
            let fake = Fake::new(&case);
            fake.sleep(TYPE_QUIET_MS);
            let other = fake.look(|state, screen| claim(state, fake.now(), screen, whole, false));
            assert!(matches!(other, Ok(Turn::Send | Turn::Type)));
            let refused = give(&fake, "Kodare: x", How::default(), &|| false).unwrap_err();
            assert_eq!(refused.why, BUSY);
            assert!(fake.did.borrow().is_empty());
            fake.look(|state, _| state.sending = false);
            assert_eq!(give(&fake, "Kodare: x", How::default(), &|| false), Ok(()));
        }
    }
}
