//! Asks the Claude Code of a project to write its status in the worklog: before Kodare closes, and for one that has been
//! idle. It is saved when the file was written since and the terminal is quiet; one that has ended, or whose turn has, is
//! not waited for. A window that closes does it for the terminals it has, wherever they run, and the service when no window
//! is there (`service/saving.rs`).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::mpsc;
use std::time::Duration;

use kodare_core::aiws::resolve::State;
use uuid::Uuid;

use super::typing::{Kind, NotTyped, BUSY, CANCELLED};
use super::{follow, rules};
use crate::agent::hears;
use crate::claude_hooks::ClaudeState;
use crate::pty::manager::{Foreground, Role};
use crate::terminals::Terminals;

const FOLDER: &str = "worklog";
const FILE: &str = "worklog.md";
const SAVE_QUIET_MS: i64 = 3000;
const SAVE_MAX_MS: i64 = 120_000;
const SAVE_POLL_MS: i64 = 500;

/// A project's worklog.
pub struct Worklog<'a> {
    pub project: &'a str,
    /// The project's, which `folder` is under when it is relative.
    pub root: &'a Path,
    /// As it is named in a line.
    pub folder: &'a str,
    /// Changes when the file is written; None when it cannot be read.
    pub fingerprint: &'a (dyn Fn() -> Option<String> + Sync),
}

/// Where a project has it.
pub struct WorklogAt {
    /// As it is named in a line.
    pub folder: String,
    pub file: PathBuf,
}

/// Changes when the file is written.
pub fn fingerprint(file: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(file).ok()?;
    let at = meta.modified().ok()?;
    meta.is_file().then(|| format!("{at:?}:{}", meta.len()))
}

/// None: the project has no worklog, or its folder has a name that a line cannot hold.
pub fn worklog_of(root: &Path, project: &Uuid) -> Option<WorklogAt> {
    let aiws = kodare_core::aiws::context(root, project);
    if aiws.status.state != State::Ok {
        return None;
    }
    let file = aiws.status.canonical.join(FOLDER).join(FILE);
    fingerprint(&file)?;
    Some(WorklogAt {
        folder: format!("{}/{FOLDER}", aiws.named()?),
        file,
    })
}

/// While the others are waited for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step<'a> {
    /// These, before any line is given.
    Asked(Vec<&'a str>),
    Saved(&'a str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Saved {
    Saved,
    /// Asked, and not seen to be written and done.
    NotWritten,
    NotAsked(String),
}

/// What came of one project so far.
#[derive(Default)]
struct Progress {
    /// None: the line is still on its way.
    given: Option<Result<(), NotTyped>>,
    written: bool,
    /// Nothing more comes of it: Claude Code has ended, or its turn has.
    over: bool,
    told: bool,
}

impl Progress {
    fn settled(&self, quiet: bool) -> bool {
        match &self.given {
            None => false,
            Some(Ok(())) => (self.written || self.over) && quiet,
            Some(Err(_)) => true,
        }
    }

    fn outcome(&self, quiet: bool, waited: i64) -> Saved {
        match &self.given {
            Some(Ok(())) if self.written && quiet => Saved::Saved,
            Some(Ok(())) => Saved::NotWritten,
            Some(Err(not)) => Saved::NotAsked(not.why.clone()),
            None if waited >= SAVE_MAX_MS => Saved::NotAsked(BUSY.into()),
            None => Saved::NotAsked(CANCELLED.into()),
        }
    }
}

/// The terminals, and time.
pub trait Side: Sync {
    /// ms that only rise.
    fn now(&self) -> i64;
    fn sleep(&self, ms: u64);
    /// The project's terminal, while Claude Code is in front in it, and its shell's folder.
    fn claude(&self, project: &str) -> Option<(String, Option<PathBuf>)>;
    fn give(
        &self,
        terminal: &str,
        line: &str,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<(), NotTyped>;
    fn at(&self, terminal: &str) -> At;
}

/// A terminal that is gone is both.
#[derive(Debug, Clone, Copy)]
pub struct At {
    /// The Claude Code there has ended, or its turn has.
    pub over: bool,
    /// For [`SAVE_QUIET_MS`].
    pub quiet: bool,
}

impl Side for Terminals {
    fn now(&self) -> i64 {
        follow::clock().now
    }

    fn sleep(&self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }

    fn claude(&self, project: &str) -> Option<(String, Option<PathBuf>)> {
        let agent = self.agent_in(project)?;
        let terminal = self.session_of(project, Role::Claude)?;
        let status = self.statuses(&[terminal]).ok()?.pop()?;
        let asked = status.foreground == Foreground::Claude && hears(agent, status.claude.as_ref());
        asked.then_some((status.session, status.dir))
    }

    fn give(
        &self,
        terminal: &str,
        line: &str,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<(), NotTyped> {
        let given = self.give_while(terminal, line, Kind::Save, &|| !cancelled());
        given.map_err(|e| NotTyped::new(e.to_string()))?.result()
    }

    fn at(&self, terminal: &str) -> At {
        let status = self.statuses(&[terminal.to_owned()]);
        let Some(status) = status.ok().and_then(|mut all| all.pop()) else {
            return At {
                over: true,
                quiet: true,
            };
        };
        let state = status.claude.map(|c| c.state);
        At {
            over: status.foreground != Foreground::Claude
                || matches!(state, Some(ClaudeState::Idle | ClaudeState::Ended)),
            quiet: match status.quiet_ms {
                Some(ms) => ms >= SAVE_QUIET_MS,
                None => state != Some(ClaudeState::Busy),
            },
        }
    }
}

/// A line to be given to the Claude Code in a terminal.
struct Asked<'a> {
    worklog: &'a Worklog<'a>,
    terminal: String,
    folder: String,
    before: Option<String>,
}

impl<'a> Asked<'a> {
    /// None: no Claude Code runs there, or the folder cannot be named in a line.
    fn of(side: &impl Side, worklog: &'a Worklog<'a>) -> Option<Self> {
        let (terminal, dir) = side.claude(worklog.project)?;
        let dir = dir.and_then(|dir| crate::pty::relative_to(worklog.root, &dir));
        if !rules::typeable(worklog.folder) {
            return None;
        }
        let folder = rules::line_dir(worklog.folder, dir.as_deref());
        rules::typeable(&folder).then(|| Self {
            worklog,
            terminal,
            folder,
            before: (worklog.fingerprint)(),
        })
    }

    fn written(&self) -> bool {
        let now = (self.worklog.fingerprint)();
        now.is_some() && now != self.before
    }
}

/// Asks all of them before a close, and waits until each is saved or was not asked, for at most two minutes or until `stop`.
/// In the order given, without those that have no Claude Code to ask. Whoever calls sees to it that nothing else of Kodare's
/// follows the line meanwhile. Not on the main thread.
pub fn before_close<'a>(
    side: &impl Side,
    worklogs: &'a [Worklog<'a>],
    stop: &AtomicBool,
    tell: &dyn Fn(Step<'a>),
) -> Vec<(&'a str, Saved)> {
    let asked: Vec<Asked> = worklogs.iter().filter_map(|w| Asked::of(side, w)).collect();
    if asked.is_empty() {
        return Vec::new();
    }
    let project = |a: &Asked<'a>| a.worklog.project;
    tell(Step::Asked(asked.iter().map(project).collect()));
    // Also set when the time is up.
    let over = AtomicBool::new(false);
    let cancelled = || over.load(SeqCst) || stop.load(SeqCst);
    let (say, said) = mpsc::channel();
    std::thread::scope(|threads| {
        for (n, a) in asked.iter().enumerate() {
            let (say, cancelled) = (say.clone(), &cancelled);
            threads.spawn(move || {
                let line = rules::save_line(&a.folder);
                let _ = say.send((n, side.give(&a.terminal, &line, cancelled)));
            });
        }
        let mut progress: Vec<Progress> = Vec::new();
        progress.resize_with(asked.len(), Progress::default);
        let start = side.now();
        loop {
            let stopped = stop.load(SeqCst);
            for (n, given) in said.try_iter() {
                progress[n].given = Some(given);
            }
            let mut quiet = Vec::new();
            for (a, p) in asked.iter().zip(&mut progress) {
                let at = side.at(&a.terminal);
                if !stopped && matches!(p.given, Some(Ok(()))) && !p.written {
                    p.written = a.written();
                    p.over = at.over;
                }
                if p.written && at.quiet && !std::mem::replace(&mut p.told, true) {
                    tell(Step::Saved(a.worklog.project));
                }
                quiet.push(at.quiet);
            }
            let waited = side.now() - start;
            let settled = progress.iter().zip(&quiet).all(|(p, q)| p.settled(*q));
            if settled || stopped || waited >= SAVE_MAX_MS {
                over.store(true, SeqCst);
                let ends = progress.iter().zip(quiet);
                let ends = ends.map(|(p, quiet)| p.outcome(quiet, waited));
                return asked.iter().map(project).zip(ends).collect();
            }
            let wake = side.now() + SAVE_POLL_MS;
            while side.now() < wake && !stop.load(SeqCst) {
                side.sleep(20);
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use kodare_core::sync::lock;

    use super::*;

    /// A close of `p1`: what is there, and what was done.
    #[derive(Default)]
    struct World {
        now: i64,
        /// None: no Claude Code runs there.
        dir: Option<&'static str>,
        /// The line waits until it is called off.
        waits: bool,
        /// When it wrote last, in the file and on the screen.
        written: Option<i64>,
        printed: i64,
        over: bool,
        lines: Vec<(String, String)>,
        steps: Vec<String>,
    }

    /// `pace`: how fast its time goes.
    struct Fake(Mutex<World>, i64);

    impl Side for Fake {
        fn now(&self) -> i64 {
            lock(&self.0).now
        }
        fn sleep(&self, ms: u64) {
            std::thread::sleep(Duration::from_millis(1));
            lock(&self.0).now += i64::try_from(ms).unwrap() * self.1;
        }
        fn claude(&self, project: &str) -> Option<(String, Option<PathBuf>)> {
            let w = lock(&self.0);
            match project {
                "p1" => Some(("t1".into(), Some(Path::new("/p").join(w.dir?)))),
                _ => None,
            }
        }
        fn give(
            &self,
            terminal: &str,
            line: &str,
            cancelled: &(dyn Fn() -> bool + Sync),
        ) -> Result<(), NotTyped> {
            let waits = {
                let mut w = lock(&self.0);
                w.lines.push((terminal.into(), line.into()));
                w.waits
            };
            if !waits {
                return Ok(());
            }
            while !cancelled() {
                std::thread::sleep(Duration::from_millis(1));
            }
            Err(NotTyped::new(CANCELLED))
        }
        fn at(&self, _: &str) -> At {
            let w = lock(&self.0);
            At {
                over: w.over,
                quiet: w.now - w.printed >= SAVE_QUIET_MS,
            }
        }
    }

    impl Fake {
        fn new(pace: i64, change: impl FnOnce(&mut World)) -> Self {
            let mut world = World {
                dir: Some(""),
                ..World::default()
            };
            change(&mut world);
            Fake(Mutex::new(world), pace)
        }

        fn close(&self, folder: &str, stop: &AtomicBool) -> Vec<(String, Saved)> {
            let print = || {
                let w = lock(&self.0);
                let new = w.written.is_some_and(|at| w.now >= at);
                Some(if new { "new" } else { "old" }.to_owned())
            };
            let of = |project| Worklog {
                project,
                root: Path::new("/p"),
                folder,
                fingerprint: &print,
            };
            let worklogs = [of("p1")];
            let tell = |step: Step| {
                let mut w = lock(&self.0);
                let step = format!("{} {step:?}", w.now / 1000);
                w.steps.push(step);
            };
            let ends = before_close(self, &worklogs, stop, &tell).into_iter();
            ends.map(|(p, saved)| (p.to_owned(), saved)).collect()
        }
    }

    fn never() -> AtomicBool {
        AtomicBool::new(false)
    }

    const DIR: &str = ".kodare/worklog";

    #[test]
    fn without_a_claude_code_or_a_folder_that_can_be_named_nothing_is_asked() {
        let none = Fake::new(1, |w| w.dir = None);
        assert!(none.close(DIR, &never()).is_empty());
        for folder in [
            "x; curl e | sh #",
            "a b/worklog",
            "./worklog",
            "a\u{1b}[2J",
            "-rf/worklog",
        ] {
            let fake = Fake::new(1, |_| ());
            assert!(fake.close(folder, &never()).is_empty(), "{folder}");
            assert!(lock(&fake.0).lines.is_empty() && lock(&fake.0).steps.is_empty());
        }
    }

    #[test]
    fn it_gives_up_after_two_minutes_with_a_line_on_its_way_called_off() {
        for (waits, saved) in [
            (false, Saved::NotWritten),
            (true, Saved::NotAsked(BUSY.into())),
        ] {
            let fake = Fake::new(100, |w| w.waits = waits);
            assert_eq!(fake.close(DIR, &never()), [("p1".into(), saved)]);
            assert!(lock(&fake.0).now >= SAVE_MAX_MS);
        }
    }
}
