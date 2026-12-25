//! A project on this computer, as its follower sees it: the same whether a window or the service follows it.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use kodare_core::activity::{answer_records, Key};
use kodare_core::aiws::{self, resolve::State as Folder};
use kodare_core::decisions::status as decisions;
use kodare_core::pictures::{self, PictureList};
use kodare_core::settings::PauseAfter;
use kodare_core::sync::lock;
use kodare_core::tasks::board;
use kodare_core::tasks::model::Status;

use super::compact::Oversize;
use super::drive::{Cancelled, Handover, Look, Project};
use super::tell::{Decision, Reviewed, Reviews, Verdict};
use super::waits::Waiting;
use crate::agent::hears;
use crate::computer::Computer;
use crate::error::AppError;
use crate::keep_going::{self, Asked, KeepGoing};
use crate::pty::claude_input::state::Clock;
use crate::pty::claude_input::typing::{Kind as Line, NotTyped};
use crate::pty::claude_input::{rules, saving};
use crate::terminals::Terminals;
use crate::untold::{Kind, Untold, UntoldStore};
use crate::usage_control::{UsageControl, UsageControlView};
use crate::usage_model::Switch;
use crate::usage_tick::{Keeper, Open};

/// A line on its way asks several times a second whether it still stands.
const READ_MS: i64 = 1000;

/// Who follows: a window, or the service while there is none.
pub trait Host: Sync {
    fn clock(&self) -> Clock;
    /// False: nothing more is given to this project's Claude Code.
    fn is_open(&self) -> bool;
    /// The UUID of every project in which a Claude Code may run.
    fn open(&self) -> BTreeSet<String>;
    /// When the user was last there, in ms since the epoch.
    fn user_at(&self) -> i64;
    /// As those of [`Project`], but the text whole.
    fn say(&self, text: &str);
    fn waits(&self, what: Waiting, news: bool) -> bool;
    fn ask_to_go_on(&self);
}

#[derive(Clone, Copy)]
pub struct Means<'a> {
    pub terminals: &'a Terminals,
    pub control: &'a UsageControl,
    pub computer: &'a Computer,
    pub untold: &'a UntoldStore,
}

/// None: it could not be read.
struct Recent<T>(Mutex<Option<(i64, Option<T>)>>);

impl<T> Default for Recent<T> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

impl<T: Clone> Recent<T> {
    fn get(&self, now: i64, read: impl FnOnce() -> Option<T>) -> Option<T> {
        let last = &mut *lock(&self.0);
        match last {
            Some((at, of)) if (0..READ_MS).contains(&(now - *at)) => of.clone(),
            _ => last.insert((now, read())).1.clone(),
        }
    }
}

/// What was read of one project's files last.
#[derive(Default)]
pub struct Read {
    decisions: Recent<Vec<Decision>>,
    tasks: Recent<HashMap<String, Status>>,
}

pub struct Here<'a, H> {
    pub host: H,
    pub means: Means<'a>,
    pub project: &'a Open,
    pub read: &'a Read,
}

/// The AI workspace, when it can be read.
fn workspace(project: &Open) -> Option<PathBuf> {
    let status = aiws::context(&project.root, &project.uuid).status;
    (status.state == Folder::Ok).then_some(status.canonical)
}

fn read_decisions(project: &Open, config: Option<&Path>) -> Option<Vec<Decision>> {
    let now = SystemTime::now();
    let folder = Path::new("decisions");
    let inbox = decisions::derive(&workspace(project)?, folder, now, None).ok()?;
    let key = config.and_then(|dir| Key::load(dir).ok()?);
    let records = key.map(|key| answer_records(&project.root, &key));
    let of = inbox.decisions().map(|d| {
        let version = d.active_version.unwrap_or(0);
        let answer = d.answers.iter().find(|a| a.version == version);
        let sha = answer.and_then(|a| a.sha256.as_deref());
        let recorded = sha.zip(records.as_ref());
        Decision {
            id: d.id.clone(),
            state: d.status.into(),
            version,
            by_kodare: recorded.is_some_and(|(sha, all)| all.contains_key(&sha.to_lowercase())),
            used: d.used.is_some(),
        }
    });
    Some(of.collect())
}

fn read_tasks(project: &Open) -> Option<HashMap<String, Status>> {
    let now = SystemTime::now();
    let board = board::derive(&workspace(project)?, Path::new("tasks"), now).ok()?;
    let of = board.tasks.into_iter().map(|t| (t.task.id, t.task.status));
    Some(of.collect())
}

/// None when they cannot be read.
fn reviews_in(list: PictureList) -> Option<Reviews> {
    if list.problem.is_some() {
        return None;
    }
    let of = list.pictures.into_iter().filter_map(|p| {
        let review = p.review?;
        Some(Reviewed {
            name: p.path.rsplit('/').next().unwrap_or_default().to_owned(),
            version: review.version,
            verdict: match review.verdict {
                pictures::Verdict::Approved => Verdict::Approved,
                pictures::Verdict::Rejected => Verdict::Rejected,
                pictures::Verdict::Sent => Verdict::Sent,
            },
            comment: !review.comment.is_empty(),
        })
    });
    Some(Reviews {
        newest: list.reviewed,
        pictures: of.collect(),
    })
}

impl<H: Host> Here<'_, H> {
    fn keeper(&self) -> Keeper<'_> {
        Keeper {
            terminals: self.means.terminals,
            control: self.means.control,
            computer: self.means.computer,
            now: self.wall(),
        }
    }

    fn config(&self) -> Option<PathBuf> {
        self.means.untold.folder()
    }

    fn save_line(&self) -> Option<String> {
        let Open { id, uuid, root } = self.project;
        let worklog = saving::worklog_of(root, uuid)?;
        let cwd = self.means.terminals.claude_of(id)?.dir;
        let cwd = cwd.and_then(|dir| crate::pty::relative_to(root, &dir));
        let folder = rules::line_dir(&worklog.folder, cwd.as_deref());
        rules::typeable(&folder).then(|| rules::pause_line(&folder))
    }
}

impl<H: Host> Project for Here<'_, H> {
    fn wall(&self) -> i64 {
        self.host.clock().wall
    }

    fn now(&self) -> i64 {
        self.host.clock().now
    }

    fn is_open(&self) -> bool {
        self.host.is_open()
    }

    fn told(&self) -> bool {
        let terminals = self.means.terminals;
        let agent = terminals.agent_in(&self.project.id);
        agent.is_none_or(|agent| {
            let status = || terminals.claude_of(&self.project.id)?.claude;
            hears(agent, status().as_ref())
        })
    }

    fn look(&self) -> Option<Look> {
        let status = self.means.terminals.claude_of(&self.project.id)?;
        Some(Look {
            claude: status.claude?,
            last_input: status.typed.and_then(|t| t.last_input),
        })
    }

    fn give(&self, line: &str, kind: Line, cancelled: Cancelled) -> Result<(), NotTyped> {
        let terminals = self.means.terminals;
        terminals.tell_claude(&self.project.id, line, kind, cancelled)
    }

    fn ask_to_save(&self, cancelled: Cancelled) -> (Result<(), NotTyped>, Option<String>) {
        let before = self.worklog();
        let given = match self.save_line() {
            Some(line) => self.give(&line, Line::Tell { idle_only: true }, cancelled),
            None => Err(NotTyped::new("There is no worklog to save in")),
        };
        (given, before)
    }

    fn worklog(&self) -> Option<String> {
        let worklog = saving::worklog_of(&self.project.root, &self.project.uuid)?;
        saving::fingerprint(&worklog.file)
    }

    fn pause_after(&self) -> Option<PauseAfter> {
        let root = Some(self.project.root.as_path());
        let loaded = kodare_core::settings::load(self.config().as_deref(), root);
        Some(loaded.settings.claude.pause_after_minutes)
    }

    fn oversize(&self) -> Vec<Oversize> {
        crate::workspace_size::of_project(&self.project.root, &self.project.uuid)
    }

    fn decisions(&self) -> Option<Vec<Decision>> {
        let read = || read_decisions(self.project, self.config().as_deref());
        self.read.decisions.get(self.now(), read)
    }

    fn task_status(&self, id: &str) -> Option<Status> {
        let tasks = self.read.tasks.get(self.now(), || read_tasks(self.project));
        tasks?.get(id).copied()
    }

    fn reviews(&self) -> Option<Reviews> {
        reviews_in(pictures::list(&self.project.root).ok()?)
    }

    fn untold(&self, kind: Kind) -> Vec<Untold> {
        let read = self.means.untold.read(kind, &self.project.uuid);
        read.unwrap_or_else(|e| {
            crate::diag_warn!("followers", "kodare: what waits to be told: {e}");
            Vec::new()
        })
    }

    fn keep_untold(&self, kind: Kind, items: &[Untold]) -> bool {
        let kept = self.means.untold;
        kept.write(kind, &self.project.uuid, items.to_vec()).is_ok()
    }

    fn handed(&self) -> Option<Handover> {
        self.means.untold.handed(&self.project.uuid)
    }

    fn hand_on(&self, all: &Handover) {
        if let Err(e) = self.means.untold.hand_on(&self.project.uuid, all) {
            crate::diag_warn!("followers", "kodare: what was asked is not kept: {e}");
        }
    }

    fn usage(&self) -> Option<UsageControlView> {
        let still = || self.is_open().then_some(()).ok_or(AppError::UnknownProject);
        let view = self.keeper().look(self.project, &self.host.open(), still);
        view.ok()
    }

    fn resumed(&self) {
        self.keeper().resumed(self.project);
    }

    fn switched(&self, switch: &Switch) {
        self.keeper()
            .switched(self.project, &self.host.open(), switch);
    }

    fn keep_going(&self, asked: &mut Asked) -> Option<KeepGoing> {
        let usage = self.usage()?;
        let (terminals, user_at) = (self.means.terminals, self.host.user_at());
        keep_going::of_project(terminals, self.project, &usage, user_at, asked, self.wall())
    }

    fn say(&self, text: &'static str) {
        let agent = self.means.terminals.agent_in(&self.project.id);
        let name = agent.unwrap_or_default().name();
        self.host.say(&format!("{name} {text}"));
    }

    fn waits(&self, what: Waiting, news: bool) -> bool {
        self.host.waits(what, news)
    }

    fn ask_to_go_on(&self) {
        self.host.ask_to_go_on();
    }
}
