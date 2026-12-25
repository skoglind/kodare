//! One project's followers, driven by a tick of Rust's own: they work also when the page hangs, is slowed in the
//! background or is not there.

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Mutex;

use kodare_core::settings::PauseAfter;
use kodare_core::sync::lock;
use kodare_core::tasks::model::Status;
use serde::{Deserialize, Serialize};

use super::compact::{Compact, Oversize};
use super::idle_pause::{IdlePause, Pause, Seen};
use super::tell::{self, Decision, Queue, Reviews, Standing};
use super::usage::{self, GoOn, Resume};
use super::waits::{Waiting, Waits};
use super::Given;
use crate::claude_hooks::ClaudeState;
use crate::keep_going::{Asked, KeepGoing, Why};
use crate::pty::claude_input::typing::{Kind as Line, NotTyped};
use crate::pty::hooks::ClaudeStatus;
use crate::untold::{Kind, Moved, Untold};
use crate::usage_control::UsageControlView;
use crate::usage_model::Switch;

const USAGE_MS: i64 = 5000;
const KEEP_GOING_MS: i64 = 20_000;
/// The user may move several tasks, or one back: they are one line.
const SETTLE_MS: i64 = 10_000;
/// A command, which no hook can carry.
const COMMAND: Line = Line::Command {
    idle_only: true,
    patient: false,
};
/// Through the hooks, also in a turn, else typed when it is free.
const NEWS: Line = Line::Tell { idle_only: false };
/// Work for one at rest.
const WORK: Line = Line::Tell { idle_only: true };

/// Asked from another thread while the line is on its way.
pub type Cancelled<'a> = &'a (dyn Fn() -> bool + Sync);

/// Claude Code in its terminal, as of one moment.
#[derive(Debug, Clone)]
pub struct Look {
    pub claude: ClaudeStatus,
    /// The user's.
    pub last_input: Option<i64>,
}

/// One look for the whole tick, and a new one only after a line was tried: that may have taken long.
struct Tick<'a, P> {
    project: &'a P,
    seen: RefCell<Option<Option<Look>>>,
}

impl<'a, P: Project> Tick<'a, P> {
    fn new(project: &'a P) -> Self {
        Self {
            project,
            seen: RefCell::default(),
        }
    }

    fn look(&self) -> Option<Look> {
        let mut seen = self.seen.borrow_mut();
        seen.get_or_insert_with(|| self.project.look()).clone()
    }

    fn status(&self) -> Option<ClaudeStatus> {
        self.look().map(|l| l.claude)
    }

    fn give(&self, line: &str, kind: Line, cancelled: Cancelled) -> Result<(), NotTyped> {
        self.seen.take();
        self.project.give(line, kind, cancelled)
    }
}

/// What a session of Claude Code was asked and told without the user. Whoever follows it next, a window or the service,
/// goes on from there and asks nothing twice.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handover {
    pub session: Option<String>,
    pub pause: Option<Pause>,
    /// The files it was told to compact, while over their limit.
    pub compacted: BTreeSet<String>,
    pub asked: Asked,
}

impl Handover {
    fn is_empty(&self) -> bool {
        self.pause.is_none() && self.compacted.is_empty() && self.asked == Asked::default()
    }
}

/// An open project as the program knows it. Everything may take a while.
pub trait Project: Sync {
    /// ms since the epoch.
    fn wall(&self) -> i64;
    /// ms that only rise.
    fn now(&self) -> i64;
    fn is_open(&self) -> bool;

    /// False: the agent in the terminal takes no lines. True also without one.
    fn told(&self) -> bool;
    /// Each time from the terminal itself. None: no Claude Code of Kodare's runs there.
    fn look(&self) -> Option<Look>;
    fn give(&self, line: &str, kind: Line, cancelled: Cancelled) -> Result<(), NotTyped>;
    /// And what the worklog was before.
    fn ask_to_save(&self, cancelled: Cancelled) -> (Result<(), NotTyped>, Option<String>);
    /// Changes when it is written; None when it cannot be read.
    fn worklog(&self) -> Option<String>;

    fn pause_after(&self) -> Option<PauseAfter>;
    fn oversize(&self) -> Vec<Oversize>;
    /// None when it cannot be read.
    fn decisions(&self) -> Option<Vec<Decision>>;
    /// None: not there, or the tasks cannot be read.
    fn task_status(&self, id: &str) -> Option<Status>;
    /// None when they cannot be read.
    fn reviews(&self) -> Option<Reviews>;
    fn untold(&self, kind: Kind) -> Vec<Untold>;
    /// False: it could not be written.
    fn keep_untold(&self, kind: Kind, items: &[Untold]) -> bool;
    /// What the one that followed it before left.
    fn handed(&self) -> Option<Handover>;
    fn hand_on(&self, all: &Handover);

    fn usage(&self) -> Option<UsageControlView>;
    fn resumed(&self);
    fn switched(&self, switch: &Switch);

    /// Whether it is to be asked to go on. None: it does not run, or has no hooks.
    fn keep_going(&self, _: &mut Asked) -> Option<KeepGoing>;
    /// `text`, of the agent, to the user, who may be away: it stays until they have seen it.
    fn say(&self, text: &'static str);

    /// False: the user is there and is not told, so it is asked again while it waits. `news`: it has just begun.
    fn waits(&self, what: Waiting, news: bool) -> bool;
    /// The usage is back, and the rules ask the user first.
    fn ask_to_go_on(&self);
}

/// What the window shows of it.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub usage: Option<UsageControlView>,
    /// The usage rules stopped it, and it goes on by itself.
    pub goes_on: bool,
    /// The event it stopped with, as `goes_on` was looked at for it; None: it did not stop.
    pub stop: Option<i64>,
    /// None: it is off, or nothing was seen yet.
    pub keep_going: Option<KeepGoing>,
    pub untold: Vec<Untold>,
    /// The answers it was told of since the project was opened.
    pub told: Vec<Untold>,
    /// What it does now is the idle pause's.
    pub pausing: bool,
    /// When a pause saved its status, with nothing done since.
    pub saved: Option<i64>,
}

#[derive(Default)]
struct Going {
    at: Option<i64>,
    /// What was said last, and of which quiet.
    said: Option<(Why, Option<String>, u32)>,
    asked: Asked,
}

/// Of the agent.
fn end(why: Why) -> Option<&'static str> {
    match why {
        Why::Done => Some("has no task left that it can take."),
        Why::Most => {
            Some("was asked to go on as many times as it may be without you. It waits for you.")
        }
        _ => None,
    }
}

struct Told {
    decisions: Queue,
    tasks: Queue,
    /// When the user last moved one.
    moved_at: Option<i64>,
    pictures: Queue,
}

#[derive(Default)]
struct Usage {
    at: Option<i64>,
    /// The stop it was last read for.
    stop: Option<Option<i64>>,
    view: Option<UsageControlView>,
    resume: Resume,
}

impl Usage {
    fn holds(&self) -> bool {
        self.view.as_ref().is_some_and(UsageControlView::holds)
    }
}

/// [`Self::tick`] is one thread's at a time; the rest may be asked meanwhile. They wait at most for
/// its reads and writes of a small file: not for the window's own thread.
pub struct Follower {
    told: Mutex<Told>,
    pause: Mutex<IdlePause>,
    ticks: Mutex<(Waits, Usage, Compact, Going)>,
    /// But what [`Told`] and `pause` hold.
    shown: Mutex<Shown>,
    /// The user did something to the usage rules.
    changed: AtomicBool,
    /// As of the last look: [`Project::told`] was false.
    deaf: AtomicBool,
    /// As it was handed on last. None: no Claude Code was seen yet.
    handed: Mutex<Option<Handover>>,
}

impl Follower {
    pub fn open(project: &impl Project) -> Self {
        Self {
            told: Mutex::new(Told {
                decisions: Queue::open(project.untold(Kind::Decision)),
                tasks: Queue::open(project.untold(Kind::Task)),
                moved_at: None,
                pictures: Queue::open(project.untold(Kind::Picture)),
            }),
            pause: Mutex::default(),
            ticks: Mutex::default(),
            shown: Mutex::default(),
            changed: AtomicBool::default(),
            deaf: AtomicBool::new(!project.told()),
            handed: Mutex::default(),
        }
    }

    pub fn shown(&self) -> Shown {
        let mut shown = lock(&self.shown).clone();
        let told = lock(&self.told);
        shown.told = told.decisions.told();
        // What waits is kept for an agent that can be told, and nothing says so of this one.
        if self.deaf.load(SeqCst) {
            shown.keep_going = None;
            return shown;
        }
        let all = [&told.decisions, &told.tasks, &told.pictures];
        shown.untold = all.into_iter().flat_map(Queue::items).collect();
        shown.saved = lock(&self.pause).saved();
        shown
    }

    /// Whether what stopped is held by the usage rules and goes on by itself. They are read at each stop: what was read
    /// before it does not know.
    fn goes_on(project: &impl Project, usage: &mut Usage, status: Option<&ClaudeStatus>) -> bool {
        let stop = status
            .filter(|s| s.state == ClaudeState::Idle)
            .map(|s| s.at);
        if stop.is_some() && usage.stop != stop {
            if let Some(view) = project.usage() {
                usage.view = Some(view);
            }
        }
        usage.stop = stop;
        usage.view.as_ref().is_some_and(UsageControlView::goes_on)
    }

    /// At the first sight of a Claude Code: another may have followed the same session until now.
    fn take_over(
        &self,
        project: &impl Project,
        status: &ClaudeStatus,
        compact: &mut Compact,
        going: &mut Going,
    ) {
        let handed = &mut *lock(&self.handed);
        if handed.is_some() {
            return;
        }
        let same = |h: &Handover| h.session.is_some() && h.session == status.session_id;
        let Some(all) = project.handed().filter(same) else {
            *handed = Some(Handover::default());
            return;
        };
        *lock(&self.pause) = IdlePause::since(all.pause.clone());
        *compact = Compact::since(all.compacted.clone());
        going.asked = all.asked.clone();
        *handed = Some(all);
    }

    fn hand_on(
        &self,
        project: &impl Project,
        status: &ClaudeStatus,
        compact: &Compact,
        going: &Going,
    ) {
        let all = Handover {
            session: status.session_id.clone(),
            pause: lock(&self.pause).pause().cloned(),
            compacted: compact.told().clone(),
            asked: going.asked.clone(),
        };
        let handed = &mut *lock(&self.handed);
        let same = |h: &Handover| *h == all || (h.is_empty() && all.is_empty());
        if !handed.as_ref().is_some_and(same) {
            project.hand_on(&all);
            *handed = Some(all);
        }
    }

    /// What is due, one line at most: what Claude Code does with it is seen before the next. Returns when that is given
    /// or refused.
    pub fn tick(&self, project: &impl Project) {
        let (waits, usage, compact, going) = &mut *lock(&self.ticks);
        if self.changed.swap(false, SeqCst) {
            usage.at = None;
            usage.stop = None;
        }
        let told = project.told();
        self.deaf.store(!told, SeqCst);
        let tick = &Tick::new(project);
        let status = tick.status();
        if let Some(status) = &status {
            self.take_over(project, status, compact, going);
        }
        let pausing = lock(&self.pause).pausing(status.as_ref());
        let goes_on = Self::goes_on(project, usage, status.as_ref()) && told;
        {
            let shown = &mut *lock(&self.shown);
            shown.usage.clone_from(&usage.view);
            (shown.pausing, shown.goes_on) = (pausing, goes_on);
            shown.stop = usage.stop.flatten();
        }
        let news = waits.look(status.as_ref(), pausing, goes_on).is_some();
        if waits.untold().is_some_and(|what| project.waits(what, news)) {
            waits.told();
        }
        // A file is compacted before the pause: it is work, and would end it.
        let _ = self.follow_usage(tick, usage, told)
            || told
                && (self.tell_answers(tick)
                    || self.tell_pictures(tick)
                    || self.tell_tasks(tick)
                    || Self::compact(tick, compact, usage.holds())
                    || self.pause(tick, usage.holds())
                    || self.keep_going(tick, going));
        lock(&self.shown).usage.clone_from(&usage.view);
        if let Some(status) = &status {
            self.hand_on(project, status, compact, going);
        }
    }

    fn keep_going(&self, tick: &Tick<impl Project>, going: &mut Going) -> bool {
        let project = tick.project;
        let Some(status) = tick.status().filter(|s| s.state == ClaudeState::Idle) else {
            return false;
        };
        let now = project.now();
        if going.at.is_some_and(|at| now - at < KEEP_GOING_MS) {
            return false;
        }
        going.at = Some(now);
        let look = |asked: &mut Asked| {
            let view = project.keep_going(asked).filter(|v| v.why != Why::Off);
            lock(&self.shown).keep_going.clone_from(&view);
            view
        };
        let Some(view) = look(&mut going.asked) else {
            return false;
        };
        if let Some(text) = end(view.why) {
            let quiet = Some((view.why, status.session_id, status.prompts));
            if going.said != quiet {
                going.said = quiet;
                project.say(text);
            }
        }
        let Some(line) = view.line else {
            return false;
        };
        let given = tick.give(&line, WORK, &|| !project.is_open());
        if Given::from(&given) == Given::Refused {
            return false;
        }
        going.asked.given(project.wall());
        // It has only just been asked: that nothing came of it is for a later look to say, and none is made while it works.
        let asked = look(&mut going.asked).map(|view| KeepGoing {
            why: Why::NotYet,
            line: None,
            ..view
        });
        lock(&self.shown).keep_going = asked;
        true
    }

    fn compact(tick: &Tick<impl Project>, compact: &mut Compact, held_by_usage: bool) -> bool {
        let project = tick.project;
        let status = tick.status();
        let notice = compact.look(status.as_ref(), held_by_usage, project.now(), || {
            project.oversize()
        });
        let Some(notice) = notice else {
            return false;
        };
        let session = status.and_then(|s| s.session_id);
        let given = tick.give(&notice.line, WORK, &|| {
            !project.is_open() || project.look().and_then(|l| l.claude.session_id) != session
        });
        let given = Given::from(&given);
        compact.given(notice, given);
        given != Given::Refused
    }

    /// As those below: true when Claude Code got a line. Not `told`: the view is read, and no more.
    fn follow_usage(&self, tick: &Tick<impl Project>, usage: &mut Usage, told: bool) -> bool {
        let project = tick.project;
        let now = project.now();
        if usage.at.is_some_and(|at| now - at < USAGE_MS) {
            return false;
        }
        usage.at = Some(now);
        // Not ready: what was in force is, until the next look.
        let Some(view) = project.usage() else {
            return false;
        };
        let view = usage.view.insert(view);
        if !told {
            return false;
        }
        let closed = || !project.is_open();
        // Before the work goes on, so that it does with the right model.
        if let Some(switch) = &view.switch {
            let line = usage::switch_line(switch);
            if tick.give(&line, COMMAND, &closed).is_ok() {
                project.switched(switch);
                return true;
            }
        }
        match usage.resume.look(view.held.as_ref()) {
            Some(GoOn::Tell) => {
                let line = usage::go_on_line(view.held.as_ref());
                let given = tick.give(line, WORK, &closed);
                if Given::from(&given) != Given::Refused {
                    project.resumed();
                    usage.view = project.usage();
                    return true;
                }
            }
            Some(GoOn::AskTheUser) => project.ask_to_go_on(),
            None => {}
        }
        false
    }

    fn tell_answers(&self, tick: &Tick<impl Project>) -> bool {
        let project = tick.project;
        self.tell(tick, Kind::Decision, NEWS, &|u| {
            tell::answer_stands(project.decisions().as_deref(), u)
        })
    }

    fn tell_pictures(&self, tick: &Tick<impl Project>) -> bool {
        let project = tick.project;
        self.tell(tick, Kind::Picture, NEWS, &|u| {
            tell::picture_stands(project.reviews().as_ref(), u)
        })
    }

    /// Work of its own, so it waits for an idle Claude Code.
    fn tell_tasks(&self, tick: &Tick<impl Project>) -> bool {
        let project = tick.project;
        let settling = |at| project.now() - at < SETTLE_MS;
        if lock(&self.told).moved_at.is_some_and(settling) {
            return false;
        }
        self.tell(tick, Kind::Task, WORK, &|u| {
            tell::task_stands(project.task_status(&u.id), u)
        })
    }

    fn tell(
        &self,
        tick: &Tick<impl Project>,
        kind: Kind,
        how: Line,
        standing: &(dyn Fn(&Untold) -> Standing + Sync),
    ) -> bool {
        let project = tick.project;
        let items = self.queue(kind, |q| q.look(standing));
        self.keep(project, kind);
        if items.is_empty() {
            return false;
        }
        let line = match kind {
            Kind::Decision => tell::answered_line(&items),
            Kind::Task => tell::tasks_line(&items),
            Kind::Picture => match project.reviews() {
                Some(reviews) => tell::reviewed_line(&items, &reviews),
                None => return false,
            },
        };
        let given = tick.give(&line, how, &|| {
            !project.is_open() || self.queue(kind, |q| q.unwanted(&items, standing))
        });
        let given = Given::from(&given);
        self.queue(kind, |q| q.given(&items, given));
        self.keep(project, kind);
        given != Given::Refused
    }

    fn queue<T>(&self, kind: Kind, f: impl FnOnce(&mut Queue) -> T) -> T {
        let told = &mut *lock(&self.told);
        f(match kind {
            Kind::Decision => &mut told.decisions,
            Kind::Task => &mut told.tasks,
            Kind::Picture => &mut told.pictures,
        })
    }

    /// On disk, for after a restart. What could not be written is tried again at the next tick.
    fn keep(&self, project: &impl Project, kind: Kind) {
        self.queue(kind, |q| {
            if let Some(items) = q.to_keep() {
                if project.keep_untold(kind, &items) {
                    q.written(items);
                }
            }
        });
    }

    fn pause(&self, tick: &Tick<impl Project>, held_by_usage: bool) -> bool {
        let project = tick.project;
        let look = tick.look();
        let last_input = look.as_ref().and_then(|l| l.last_input);
        let status = look.map(|l| l.claude);
        let at = project.wall();
        let seen = Seen {
            status: status.as_ref(),
            last_input,
            after: &|| project.pause_after(),
            held_by_usage,
        };
        let written = |before: Option<&str>| {
            let now = project.worklog();
            now.is_some() && now.as_deref() != before
        };
        let ask = lock(&self.pause).look(&seen, at, written);
        let Some(s) = status.filter(|_| ask) else {
            return false;
        };
        tick.seen.take();
        let (given, before) = project.ask_to_save(&|| !project.is_open());
        let given = Given::from(&given);
        lock(&self.pause).asked(&s, at, given, before);
        given != Given::Refused
    }

    /// The user answered a decision, or corrected the answer.
    pub fn answered(&self, project: &impl Project, id: &str, version: u32) {
        let Some(item) = tell::answer(id, version) else {
            return;
        };
        self.queue(Kind::Decision, |q| q.add(item));
        self.keep(project, Kind::Decision);
    }

    /// The user moved a task, or sent it back: None. False: not a task's ID, or the agent there is not told.
    pub fn task_moved(&self, project: &impl Project, id: &str, moved: Option<Moved>) -> bool {
        let Some(item) = tell::task(id, moved) else {
            return false;
        };
        if moved.is_some() {
            lock(&self.told).moved_at = Some(project.now());
        }
        self.queue(Kind::Task, |q| q.moved(item));
        self.keep(project, Kind::Task);
        project.told()
    }

    /// The user judged the picture `name` (in wire form), or took it back: no version.
    pub fn reviewed(&self, project: &impl Project, name: &str, version: Option<u32>) {
        self.queue(Kind::Picture, |q| match version {
            Some(version) => q.add(Untold::new(name, version)),
            None => q.drop(name),
        });
        self.keep(project, Kind::Picture);
    }

    /// The usage rules' view is read anew at the next tick.
    pub fn look_again(&self) {
        self.changed.store(true, SeqCst);
    }

    /// The user lets the work go on that the usage rules hold. Waits for a line that is on its way.
    pub fn go_on(&self, project: &impl Project) -> Result<(), NotTyped> {
        let (_, usage, ..) = &mut *lock(&self.ticks);
        let view = project.usage();
        let Some(held) = view.as_ref().and_then(|v| v.held.as_ref()) else {
            return Err(NotTyped::new("Nothing is held by the usage rules now"));
        };
        let line = usage::go_on_line(Some(held));
        let given = project.give(line, WORK, &|| !project.is_open());
        if Given::from(&given) != Given::Refused {
            project.resumed();
            usage.view = project.usage();
            lock(&self.shown).usage.clone_from(&usage.view);
        }
        given
    }

    /// The user leaves everything untold, or takes that back.
    pub fn cancel(&self, project: &impl Project, undo: bool) {
        for kind in [Kind::Decision, Kind::Task, Kind::Picture] {
            self.queue(
                kind,
                if undo {
                    Queue::undo_cancel
                } else {
                    Queue::cancel
                },
            );
            self.keep(project, kind);
        }
    }

    /// Claude Code saved its status in a pause and nothing was done since: a close has nothing to ask.
    pub fn safe_to_close(&self, project: &impl Project) -> bool {
        let look = project.look();
        let last_input = look.as_ref().and_then(|l| l.last_input);
        lock(&self.pause).safe(look.map(|l| l.claude).as_ref(), last_input)
    }
}

#[cfg(test)]
mod tests {
    use kodare_core::agent::AgentId;
    use kodare_core::usage_rules::{AfterReset, InForce, Mode};
    use serde_json::{json, Value};

    use super::super::tell::State;
    use super::*;
    use crate::pty::cases;
    use crate::usage_control::HeldView;

    const MINUTE: i64 = 60_000;

    /// What there is, and what was done.
    struct World {
        time: i64,
        open: bool,
        status: Value,
        last_input: Option<i64>,
        given: Given,
        after: Option<PauseAfter>,
        over: Vec<Oversize>,
        decisions: Option<Vec<Decision>>,
        task: Option<Status>,
        reviews: Option<Reviews>,
        disk: [Vec<Untold>; 3],
        disk_full: bool,
        usage: Option<UsageControlView>,
        handed: Option<Handover>,
        did: Vec<String>,
        /// Asked while a line is on its way, once the world is as `meanwhile` made it.
        meanwhile: Option<fn(&mut World)>,
        gave_up: Option<bool>,
    }

    struct Fake(Mutex<World>);

    impl Fake {
        fn new() -> Self {
            Fake(Mutex::new(World {
                time: 1_800_000_000_000,
                open: true,
                status: json!({"state": "idle", "event": "Stop", "sessionId": "s1", "backgroundTasks": 0,
                    "scheduled": false, "prompts": 3, "at": 1_800_000_000_000_i64, "unhooked": false}),
                last_input: None,
                given: Given::Sent,
                after: None,
                over: Vec::new(),
                decisions: Some(Vec::new()),
                task: None,
                reviews: None,
                disk: Default::default(),
                disk_full: false,
                usage: None,
                handed: None,
                did: Vec::new(),
                meanwhile: None,
                gave_up: None,
            }))
        }

        fn set(&self, f: impl FnOnce(&mut World)) {
            f(&mut lock(&self.0));
        }

        /// One tick after `ms`; what was done in it.
        fn tick(&self, follower: &Follower, ms: i64) -> Vec<String> {
            self.set(|w| w.time += ms);
            follower.tick(self);
            std::mem::take(&mut lock(&self.0).did)
        }

        fn line(&self, line: &str, kind: Line, cancelled: Cancelled) -> Result<(), NotTyped> {
            let how = if kind == NEWS { "news" } else { "work" };
            assert!(!cancelled());
            let change = {
                let mut w = lock(&self.0);
                w.did.push(format!("{how}: {line}"));
                w.meanwhile.take()
            };
            if let Some(change) = change {
                self.set(change);
                let gave_up = cancelled();
                self.set(|w| w.gave_up = Some(gave_up));
            }
            let not = |text_typed| NotTyped {
                why: "not now".into(),
                text_typed,
                ..NotTyped::default()
            };
            match lock(&self.0).given {
                Given::Sent => Ok(()),
                Given::Left => Err(not(true)),
                Given::Refused => Err(not(false)),
            }
        }
    }

    impl Project for Fake {
        fn wall(&self) -> i64 {
            lock(&self.0).time
        }
        fn now(&self) -> i64 {
            lock(&self.0).time
        }
        fn is_open(&self) -> bool {
            lock(&self.0).open
        }
        fn told(&self) -> bool {
            true
        }
        fn look(&self) -> Option<Look> {
            let w = lock(&self.0);
            let claude = cases::status(&w.status)?;
            Some(Look {
                claude,
                last_input: w.last_input,
            })
        }
        fn give(&self, line: &str, kind: Line, cancelled: Cancelled) -> Result<(), NotTyped> {
            self.line(line, kind, cancelled)
        }
        fn ask_to_save(&self, cancelled: Cancelled) -> (Result<(), NotTyped>, Option<String>) {
            let before = self.worklog();
            (self.line("save", WORK, cancelled), before)
        }
        fn worklog(&self) -> Option<String> {
            Some("old".into())
        }
        fn pause_after(&self) -> Option<PauseAfter> {
            lock(&self.0).after
        }
        fn oversize(&self) -> Vec<Oversize> {
            lock(&self.0).over.clone()
        }
        fn decisions(&self) -> Option<Vec<Decision>> {
            lock(&self.0).decisions.clone()
        }
        fn task_status(&self, _: &str) -> Option<Status> {
            lock(&self.0).task
        }
        fn reviews(&self) -> Option<Reviews> {
            lock(&self.0).reviews.clone()
        }
        fn untold(&self, kind: Kind) -> Vec<Untold> {
            lock(&self.0).disk[kind as usize].clone()
        }
        fn keep_untold(&self, kind: Kind, items: &[Untold]) -> bool {
            let w = &mut *lock(&self.0);
            if !w.disk_full {
                w.disk[kind as usize] = items.to_vec();
            }
            !w.disk_full
        }
        fn usage(&self) -> Option<UsageControlView> {
            lock(&self.0).usage.clone()
        }
        fn resumed(&self) {
            self.set(|w| {
                w.did.push("resumed".into());
                w.usage.as_mut().unwrap().held = None;
            });
        }
        fn switched(&self, switch: &Switch) {
            panic!("{switch:?}");
        }
        fn handed(&self) -> Option<Handover> {
            lock(&self.0).handed.clone()
        }
        fn hand_on(&self, all: &Handover) {
            self.set(|w| w.handed = Some(all.clone()));
        }
        fn keep_going(&self, _: &mut Asked) -> Option<KeepGoing> {
            None
        }
        fn say(&self, text: &'static str) {
            self.set(|w| w.did.push(format!("say: {text}")));
        }
        fn waits(&self, what: Waiting, _: bool) -> bool {
            self.set(|w| w.did.push(format!("{what:?}")));
            true
        }
        fn ask_to_go_on(&self) {
            self.set(|w| w.did.push("go on?".into()));
        }
    }

    fn decision(answered: bool) -> Option<Vec<Decision>> {
        Some(vec![Decision {
            id: "DEC-000001".into(),
            state: if answered {
                State::Answered
            } else {
                State::Pending
            },
            version: u32::from(answered),
            by_kodare: true,
            used: false,
        }])
    }

    fn view(held: bool) -> Option<UsageControlView> {
        Some(UsageControlView {
            agent: AgentId::Claude,
            mode: Mode::Enforce,
            captured_at: None,
            in_force: InForce::none(),
            until: None,
            ignore_until: None,
            held: held.then_some(HeldView {
                until: None,
                action: AfterReset::Resume,
                due: true,
                computer: false,
            }),
            agents: 0,
            own_max: None,
            computer: None,
            switch: None,
            kept: Vec::new(),
        })
    }

    fn big() -> Vec<Oversize> {
        vec![Oversize {
            path: "INDEX.md".into(),
            bytes: 4096,
            limit: 1024,
            in_git: true,
        }]
    }

    const ANSWERED: &str =
        "news: Kodare: DEC-000001 answered — read it with `kodare-decision show DEC-000001`.";
    const SENT_BACK: &str =
        "work: Kodare: TASK-000001 sent back — read it with `kodare-task show TASK-000001`.";
    const COMPACT: &str =
        "work: Kodare: compact: INDEX.md is 4 kB (limit 1); follow the worklog README";

    #[test]
    fn nothing_is_told_twice_after_a_restart_and_what_waited_is_told() {
        let p = Fake::new();
        p.set(|w| {
            w.decisions = decision(false);
            w.task = Some(Status::InProgress);
            w.given = Given::Refused;
        });
        let f = Follower::open(&p);
        p.tick(&f, 0);
        p.set(|w| w.decisions = decision(true));
        f.answered(&p, "DEC-000001", 1);
        assert!(f.task_moved(&p, "TASK-000001", None));
        assert_eq!(p.untold(Kind::Task).len(), 1);
        assert_eq!(p.tick(&f, 1000), [ANSWERED, SENT_BACK]);
        let again = Follower::open(&p);
        p.set(|w| w.given = Given::Sent);
        assert_eq!(p.tick(&again, 1000), ["Waiting", ANSWERED]);
        assert_eq!(p.tick(&again, 1000), [SENT_BACK]);
        let again = Follower::open(&p);
        assert_eq!(p.tick(&again, 1000), ["Waiting"]);
        assert!(p.tick(&again, 1000).is_empty());
    }

    #[test]
    fn a_line_on_its_way_is_given_up_when_it_is_no_longer_so() {
        type Change = fn(&mut World);
        let changes: [(Change, bool); 3] = [
            (|w| w.decisions.as_mut().unwrap()[0].used = true, true),
            (|w| w.open = false, true),
            (|w| w.last_input = Some(1), false),
        ];
        for (change, gives_up) in changes {
            let p = Fake::new();
            p.set(|w| w.decisions = decision(false));
            let f = Follower::open(&p);
            p.tick(&f, 0);
            p.set(|w| {
                w.decisions = decision(true);
                w.meanwhile = Some(change);
            });
            f.answered(&p, "DEC-000001", 1);
            p.tick(&f, 1000);
            assert_eq!(lock(&p.0).gave_up, Some(gives_up));
        }
        let p = Fake::new();
        p.set(|w| {
            w.over = big();
            w.meanwhile = Some(|w| w.status["sessionId"] = "s2".into());
        });
        p.tick(&Follower::open(&p), 0);
        assert_eq!(lock(&p.0).gave_up, Some(true));
    }

    #[test]
    fn the_user_leaves_it_untold_and_a_full_disk_is_written_later() {
        let p = Fake::new();
        p.set(|w| {
            w.task = Some(Status::InProgress);
            w.given = Given::Refused;
            w.disk_full = true;
        });
        let f = Follower::open(&p);
        assert!(!f.task_moved(&p, "TASK-1; rm", None));
        assert!(f.task_moved(&p, "TASK-000001", None));
        assert!(p.untold(Kind::Task).is_empty());
        p.set(|w| w.disk_full = false);
        assert_eq!(p.tick(&f, 0), ["Waiting", SENT_BACK]);
        assert_eq!(p.untold(Kind::Task).len(), 1);
        f.cancel(&p, false);
        assert!(p.untold(Kind::Task).is_empty());
        assert!(p.tick(&f, 1000).is_empty());
    }

    #[test]
    fn what_the_usage_rules_hold_is_not_given_work() {
        type Hold = fn(&mut UsageControlView);
        let holds: [Hold; 3] = [
            |v| v.held.as_mut().unwrap().due = false,
            |v| {
                v.held = None;
                v.in_force.main_stops = true;
            },
            |v| {
                v.held = None;
                v.computer = Some(crate::usage_computer::ComputerRule {
                    resource: kodare_core::computer::Resource::Memory,
                    stops: true,
                    ignored: false,
                });
            },
        ];
        for hold in holds {
            let p = Fake::new();
            p.set(|w| {
                w.over = big();
                w.after = Some(PauseAfter::Minutes(1));
                w.usage = view(true);
                hold(w.usage.as_mut().unwrap());
            });
            let f = Follower::open(&p);
            assert_eq!(p.tick(&f, 10 * MINUTE), ["Waiting"]);
            p.set(|w| w.usage = view(false));
            assert_eq!(p.tick(&f, 5000), [COMPACT]);
        }
    }
}
