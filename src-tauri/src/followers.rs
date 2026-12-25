//! What Kodare does by itself for the open projects' Claude Code (`kodare_terminals::pty::followers`): each project has a
//! thread that looks once a second. The page shows how it stands, and says here what the user does about it.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kodare_core::every::every;
use kodare_core::sync::lock;
use kodare_terminals::pty::claude_input::follow;
use kodare_terminals::pty::claude_input::saving::{self, Saved, Step, Worklog};
use kodare_terminals::pty::claude_input::state::Clock;
use kodare_terminals::pty::claude_input::typing::Given;
use kodare_terminals::pty::followers::drive::{Follower, Shown};
use kodare_terminals::pty::followers::here::{Here, Host, Means, Read};
use kodare_terminals::pty::followers::usage::Levels;
use kodare_terminals::pty::followers::waits::{is_wanted, Waiting};
use kodare_terminals::untold::{Moved, UntoldStore};
use kodare_terminals::usage_control::UsageControl;
use kodare_terminals::usage_tick::Open;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::computer::Computer;
use crate::decisions::notify;
use crate::error::{AppError, AppResult};
use crate::keep_going::UserAt;
use crate::listeners::Listeners;
use crate::project::registry::Registry;
use crate::terminals::Terminals;

const TICK: Duration = Duration::from_secs(1);

/// To the page.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FollowersEvent {
    /// The project's whole state.
    Shown { id: String, shown: Box<Shown> },
    /// `stays`: until the user, who may be away, has seen it.
    Say { text: String, stays: bool },
}

/// Where the followers look, and what they do there.
#[derive(Clone, Copy)]
pub struct Sources<'a> {
    pub registry: &'a Registry,
    pub means: Means<'a>,
    /// When the user was last here.
    pub user: &'a UserAt,
    pub followers: &'a Followers,
    /// A notice on the desktop, if the user wants one: [`Host::waits`].
    pub waits: &'a (dyn Fn(&Open, Waiting, bool) -> bool + Sync),
}

/// An open project, for its follower.
pub struct Window<'a> {
    from: Sources<'a>,
    project: &'a Open,
}

pub fn name_of(root: &Path) -> String {
    let name = root.file_name().unwrap_or(root.as_os_str());
    name.to_string_lossy().into_owned()
}

impl<'a> Sources<'a> {
    pub fn here(self, project: &'a Open, read: &'a Read) -> Here<'a, Window<'a>> {
        Here {
            host: Window {
                from: self,
                project,
            },
            means: self.means,
            project,
            read,
        }
    }
}

impl Window<'_> {
    fn tell(&self, text: String, stays: bool) {
        let say = FollowersEvent::Say { text, stays };
        self.from.followers.listeners.send(&say);
    }
}

impl Host for Window<'_> {
    fn clock(&self) -> Clock {
        follow::clock()
    }

    /// And not about to close: only the save line goes then.
    fn is_open(&self) -> bool {
        let closing = self.from.followers.is_closing(&self.project.id);
        !closing && self.from.registry.root(&self.project.id).is_ok()
    }

    fn open(&self) -> BTreeSet<String> {
        crate::usage_control::open_projects(self.from.registry)
    }

    fn user_at(&self) -> i64 {
        self.from.user.ms()
    }

    fn say(&self, text: &str) {
        self.tell(format!("{}: {text}", name_of(&self.project.root)), true);
    }

    fn waits(&self, what: Waiting, news: bool) -> bool {
        (self.from.waits)(self.project, what, news)
    }

    fn ask_to_go_on(&self) {
        let name = name_of(&self.project.root);
        let text = format!(
            "The usage is back. Continue in {name}? Answer in the status bar, under usage."
        );
        self.tell(text, false);
    }
}

struct Followed {
    project: Open,
    follower: Follower,
    read: Read,
    /// What the page was shown last.
    sent: Mutex<Option<Shown>>,
    closed: AtomicBool,
}

/// Those that are asked to save before a close: nothing else is told there.
#[derive(Default)]
struct Closing {
    projects: HashSet<String>,
    stop: Arc<AtomicBool>,
}

impl Closing {
    fn end(&mut self) {
        self.stop.store(true, SeqCst);
        *self = Self::default();
    }
}

#[derive(Default)]
pub struct Followers {
    projects: Mutex<HashMap<String, Arc<Followed>>>,
    /// Projects with the same agent are at the same level: a new one is said once.
    levels: Mutex<Levels>,
    closing: Mutex<Closing>,
    listeners: Listeners<FollowersEvent>,
}

impl Followers {
    /// None: it is followed already.
    fn add(&self, from: Sources, project: Open) -> Option<Arc<Followed>> {
        let mut projects = lock(&self.projects);
        if projects.contains_key(&project.id) {
            return None;
        }
        let read = Read::default();
        let follower = Follower::open(&from.here(&project, &read));
        let followed = Arc::new(Followed {
            project,
            follower,
            read,
            sent: Mutex::default(),
            closed: AtomicBool::new(false),
        });
        projects.insert(followed.project.id.clone(), followed.clone());
        Some(followed)
    }

    fn get(&self, id: &str) -> AppResult<Arc<Followed>> {
        let found = lock(&self.projects).get(id).cloned();
        found.ok_or(AppError::UnknownProject)
    }

    pub fn close(&self, id: &str) {
        if let Some(followed) = lock(&self.projects).remove(id) {
            followed.closed.store(true, SeqCst);
        }
        lock(&self.levels).close(id);
        lock(&self.closing).projects.remove(id);
    }

    fn is_closing(&self, id: &str) -> bool {
        lock(&self.closing).projects.contains(id)
    }

    fn look(&self, from: Sources, followed: &Followed) {
        let project = &followed.project;
        if self.is_closing(&project.id) {
            return;
        }
        let here = from.here(project, &followed.read);
        followed.follower.tick(&here);
        self.show(followed);
        let usage = followed.follower.shown().usage;
        let level = usage.and_then(|u| lock(&self.levels).look(&project.id, u.agent, &u.in_force));
        if let Some(level) = level {
            here.host.tell(level, false);
        }
    }

    fn show(&self, followed: &Followed) {
        let shown = followed.follower.shown();
        let sent = &mut *lock(&followed.sent);
        if followed.closed.load(SeqCst) || sent.as_ref() == Some(&shown) {
            return;
        }
        *sent = Some(shown.clone());
        self.listeners.send(&FollowersEvent::Shown {
            id: followed.project.id.clone(),
            shown: Box::new(shown),
        });
    }

    fn listen(&self, label: &str, channel: Channel<FollowersEvent>) {
        self.listeners.listen(label, channel);
        let all: Vec<_> = lock(&self.projects).values().cloned().collect();
        for followed in all {
            *lock(&followed.sent) = None;
            self.show(&followed);
        }
    }

    /// Its page is gone, and with it a close it had begun.
    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
        if label == crate::window::MAIN_WINDOW {
            lock(&self.closing).end();
        }
    }
}

/// `f` with what the app has.
fn with<R>(app: &AppHandle, f: impl FnOnce(Sources) -> R) -> R {
    let waits = |project: &Open, what, news| {
        if !notify::is_away(app, news) {
            return false;
        }
        let settings = crate::settings::load(crate::paths::config_dir().as_deref(), None).settings;
        !is_wanted(settings.claude.notify_waiting, what)
            || notify::claude_waits(app, &project.id, &name_of(&project.root), what)
    };
    f(Sources {
        registry: app.state::<Registry>().inner(),
        means: Means {
            terminals: app.state::<Terminals>().inner(),
            control: app.state::<UsageControl>().inner(),
            computer: app.state::<Computer>().inner(),
            untold: app.state::<UntoldStore>().inner(),
        },
        user: app.state::<UserAt>().inner(),
        followers: app.state::<Followers>().inner(),
        waits: &waits,
    })
}

/// The project is open, and so are its decisions and tasks.
pub fn open(app: &AppHandle, id: &str) {
    let registry = app.state::<Registry>();
    let Ok(project) = crate::usage_control::project(&registry, id) else {
        return;
    };
    let Some(followed) = with(app, |from| from.followers.add(from, project)) else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let open = || !followed.closed.load(SeqCst);
        every("following the agents", TICK, open, || {
            with(&app, |from| from.followers.look(from, &followed));
            notify::tell_kept(&app, &followed.project.id);
        });
        notify::forget_kept(&app, &followed.project.id);
    });
}

/// The user did something about the project: it is shown at once.
fn act<R>(
    app: &AppHandle,
    id: &str,
    f: impl FnOnce(&Follower, &Here<Window>) -> R,
) -> AppResult<R> {
    with(app, |from| {
        let followed = from.followers.get(id)?;
        let here = from.here(&followed.project, &followed.read);
        let done = f(&followed.follower, &here);
        from.followers.show(&followed);
        Ok(done)
    })
}

/// The user answered a decision, or corrected the answer.
pub fn decision_answered(app: &AppHandle, id: &str, decision: &str, version: u32) {
    let _ = act(app, id, |f, here| f.answered(here, decision, version));
}

/// `moved`: None when it was sent back. True: Claude Code is told.
pub fn task_moved(app: &AppHandle, id: &str, task: &str, moved: Option<Moved>) -> bool {
    act(app, id, |f, here| f.task_moved(here, task, moved)).unwrap_or(false)
}

/// `name` in wire form; no version: the verdict was taken back.
pub fn picture_reviewed(app: &AppHandle, id: &str, name: &str, version: Option<u32>) {
    let _ = act(app, id, |f, here| f.reviewed(here, name, version));
}

pub fn usage_changed(app: &AppHandle, id: &str) {
    let _ = act(app, id, |f, _| f.look_again());
}

#[tauri::command(async)]
pub fn followers_listen(
    window: WebviewWindow,
    followers: State<'_, Followers>,
    channel: Channel<FollowersEvent>,
) {
    followers.listen(window.label(), channel);
}

/// The user leaves what waits untold, or with `undo` takes that back.
#[tauri::command(async)]
pub fn followers_cancel(app: AppHandle, id: String, undo: bool) -> AppResult<()> {
    act(&app, &id, |f, here| f.cancel(here, undo))
}

/// The work that the usage rules hold goes on now. Null: Claude Code has the line.
#[tauri::command]
pub async fn followers_go_on(app: AppHandle, id: String) -> AppResult<Given> {
    crate::proc::blocking_result(move || act(&app, &id, |f, here| Given::from(f.go_on(here)))).await
}

/// To the page that closes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SaveEvent {
    /// These are asked. Not sent when none is.
    Asked {
        ids: Vec<String>,
    },
    Saved {
        id: String,
    },
}

/// What came of one that was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcome {
    pub project_id: String,
    pub state: SaveState,
    /// Why it was not asked.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SaveState {
    Saved,
    NotWritten,
    NotAsked,
}

impl SaveOutcome {
    fn of(id: &str, saved: Saved) -> Self {
        let (state, reason) = match saved {
            Saved::Saved => (SaveState::Saved, None),
            Saved::NotWritten => (SaveState::NotWritten, None),
            Saved::NotAsked(why) => (SaveState::NotAsked, Some(why)),
        };
        Self {
            project_id: id.to_owned(),
            state,
            reason,
        }
    }
}

/// Before a close of the projects `ids`: each Claude Code with something to save saves its status. Answered when all have, or
/// after [`followers_save_stop`].
#[tauri::command(async)]
pub fn followers_save(
    app: AppHandle,
    ids: Vec<String>,
    channel: Channel<SaveEvent>,
) -> Vec<SaveOutcome> {
    let followers = app.state::<Followers>();
    let unsaved = |id: &String| {
        let safe = act(&app, id, |f, here| f.safe_to_close(here));
        !safe.unwrap_or(false)
    };
    let ids: Vec<String> = ids.into_iter().filter(unsaved).collect();
    let stop = {
        let closing = &mut *lock(&followers.closing);
        closing.end();
        closing.projects = ids.iter().cloned().collect();
        closing.stop.clone()
    };
    let registry = app.state::<Registry>();
    let found: Vec<(Open, saving::WorklogAt)> = ids
        .iter()
        .filter_map(|id| {
            let project = crate::usage_control::project(&registry, id).ok()?;
            let at = saving::worklog_of(&project.root, &project.uuid)?;
            Some((project, at))
        })
        .collect();
    let read: Vec<_> = found
        .iter()
        .map(|(_, at)| || saving::fingerprint(&at.file))
        .collect();
    let worklogs: Vec<Worklog> = found
        .iter()
        .zip(&read)
        .map(|((project, at), fingerprint)| Worklog {
            project: &project.id,
            root: &project.root,
            folder: &at.folder,
            fingerprint,
        })
        .collect();
    let tell = |step: Step| {
        let _ = channel.send(match step {
            Step::Asked(ids) => SaveEvent::Asked {
                ids: ids.into_iter().map(str::to_owned).collect(),
            },
            Step::Saved(id) => SaveEvent::Saved { id: id.to_owned() },
        });
    };
    let terminals = app.state::<Terminals>();
    let ends = saving::before_close(terminals.inner(), &worklogs, &stop, &tell);
    let closing = &mut *lock(&followers.closing);
    // Not another close's, which began meanwhile.
    if Arc::ptr_eq(&closing.stop, &stop) {
        closing.end();
    }
    let ends = ends.into_iter();
    ends.map(|(id, saved)| SaveOutcome::of(id, saved)).collect()
}

/// Nothing more is typed, and what is still waited for is given up.
#[tauri::command]
pub fn followers_save_stop(followers: State<'_, Followers>) {
    lock(&followers.closing).stop.store(true, SeqCst);
}
