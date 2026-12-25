//! Kodare's side of the usage rules: every few seconds the app puts them to the account's figures and tells each Claude
//! terminal's hook what is in force ([`crate::usage_rules_hook`]). Projects the quota held back are remembered on disk, so
//! their work goes on after the reset also when Kodare was restarted: once, unless there is work by then, the user
//! cancels or the project closes. [`step`] holds the logic over plain values; the rest reads files and terminals.
//! Figures and what is remembered belong to an agent, whose account they are of: one's full quota is nothing to another.

use kodare_core::agent::AgentId;
use kodare_core::heavy::Heavy;
use kodare_core::sync::lock;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Mutex;

use kodare_core::usage_rules::{
    after_reset, in_force, AfterReset, Figure, Figures, InForce, MemoryRoom, Mode, Quota,
    UsageRules,
};
use serde::{Deserialize, Serialize};

use crate::claude_hooks::ClaudeState;
use crate::persist::{load_to_change, save_versioned_private, Versioned};
use crate::pty::hooks::ClaudeStatus;
use crate::statusline::{UsageSnapshot, UsageWindow};
use crate::usage_computer::{ComputerRule, Room};
use crate::usage_model::{Kind, MainRuns, Other, Switch};
use crate::usage_rules_hook::Agents;

pub const STATE_FILE: &str = "usage-control.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Held {
    pub since: i64,
    /// Ms since the epoch; None when Claude Code did not say.
    pub until: Option<i64>,
    pub because: Vec<Quota>,
    /// The user does not want it to go on by itself.
    #[serde(default)]
    pub cancelled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Entry {
    /// The user lets Claude Code go past the rules until then.
    pub ignore_until: Option<i64>,
    pub held: Option<Held>,
    /// A rate limit hit before this is dealt with.
    pub handled_at: i64,
    /// What a row changed in the main session, until it is put back.
    pub main: MainRuns,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Saved {
    version: u32,
    /// By [`key`].
    projects: BTreeMap<String, Entry>,
}

/// Claude Code's is the project's UUID alone, as in the files of before there were several agents.
fn key(project: &str, agent: AgentId) -> String {
    match agent {
        AgentId::Claude => project.to_owned(),
        _ => format!("{}/{project}", agent.word()),
    }
}

/// The project's UUID in a [`key`] of `agent`'s. None: it is another's.
fn project_of(key: &str, agent: AgentId) -> Option<&str> {
    match (key.split_once('/'), agent) {
        (None, AgentId::Claude) => Some(key),
        (Some((word, project)), _) if word == agent.word() => Some(project),
        _ => None,
    }
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            version: Self::VERSION,
            projects: BTreeMap::new(),
        }
    }
}

impl Versioned for Saved {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

/// As its hooks tell.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Session {
    /// A turn runs.
    pub working: bool,
    /// When a turn ended on the rate limit, if that was the last event.
    pub rate_limited_at: Option<i64>,
    /// The main session was told the [`Limits::revision`] in force now.
    pub told: bool,
    /// For the computer's sake it was refused an agent since its last prompt, or asked to save and wait.
    pub waits: bool,
    /// No Claude Code with Kodare's hooks runs there now.
    pub ended: bool,
}

impl Session {
    /// A session that only had lines Kodare types when it starts or closes does no work, nor does an idle one that
    /// saves its status: nothing was going on there that could go on.
    pub fn of(status: &ClaudeStatus, agents: &Agents, revision: &str) -> Self {
        let at_work = agents.prompts > 0 && !agents.resting;
        let ended = status.unhooked || status.state == ClaudeState::Ended;
        Self {
            working: at_work && matches!(status.state, ClaudeState::Busy | ClaudeState::Asking),
            rate_limited_at: status.at.filter(|_| at_work && status.limited()),
            told: at_work && agents.main_told(revision),
            waits: at_work && !ended && (agents.held_back || agents.waits_for_computer()),
            ended,
        }
    }
}

/// For the page.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldView {
    pub until: Option<i64>,
    pub action: AfterReset,
    /// The quotas are back, or the computer has room: do it now.
    pub due: bool,
    /// It waits for the computer, not for a quota.
    pub computer: bool,
}

/// For the page.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageControlView {
    /// Whose figures and rules these are.
    pub agent: AgentId,
    pub mode: Mode,
    /// None without any figures.
    pub captured_at: Option<i64>,
    pub in_force: InForce,
    /// When the first of the quotas that limit something is reset: "ignore" lasts until then.
    pub until: Option<i64>,
    pub ignore_until: Option<i64>,
    pub held: Option<HeldView>,
    pub agents: u32,
    /// `claude.maxAgents`; None: no maximum.
    pub own_max: Option<u32>,
    /// None while the computer has room.
    pub computer: Option<ComputerRule>,
    /// To be typed into the main session as soon as it is idle.
    pub switch: Option<Switch>,
    /// What the user changed by hand there although a row chooses it.
    pub kept: Vec<Kind>,
}

impl UsageControlView {
    /// The main session does not go on by itself.
    pub fn holds(&self) -> bool {
        self.held.is_some()
            || self.in_force.main_stops
            || self.computer.as_ref().is_some_and(|c| c.stops)
    }

    /// Held work that Kodare starts again without the user.
    pub fn goes_on(&self) -> bool {
        self.held
            .as_ref()
            .is_some_and(|h| h.action == AfterReset::Resume && (h.until.is_some() || h.computer))
    }
}

/// An idle session that draws its statusline again brings old figures back: until a quota's reset, another session's
/// lower percent is not taken.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Known {
    figures: Figures,
    /// The sessions the two figures came from.
    from: [Option<String>; 2],
}

impl Known {
    pub fn take(&mut self, s: &UsageSnapshot, now: i64) -> Figures {
        /// Two reset times this close are the same reset.
        const SAME_MS: i64 = 60_000;
        let new = figures_of(s);
        let [five, seven] = &mut self.from;
        for (known, from, new) in [
            (&mut self.figures.five_hour, five, new.five_hour),
            (&mut self.figures.seven_day, seven, new.seven_day),
        ] {
            let older = match (*known, new) {
                (Some(k), _) if k.resets_at.is_none_or(|at| at <= now) => false,
                (Some(_), None) => true,
                (Some(k), Some(n)) if *from != s.session_id => {
                    let (Some(kept), Some(at)) = (k.resets_at, n.resets_at) else {
                        continue;
                    };
                    at < kept - SAME_MS || (at <= kept + SAME_MS && n.percent < k.percent)
                }
                _ => false,
            };
            if !older {
                *known = new;
                from.clone_from(&s.session_id);
            }
        }
        self.figures.captured_at = new.captured_at;
        self.figures
    }
}

pub fn figures_of(s: &UsageSnapshot) -> Figures {
    let figure = |w: &Option<UsageWindow>| {
        let w = w.as_ref()?;
        Some(Figure {
            percent: w.used_percentage?,
            resets_at: w.resets_at.map(|s| (s * 1000.0) as i64),
        })
    };
    Figures {
        captured_at: s.captured_at,
        five_hour: figure(&s.five_hour),
        seven_day: figure(&s.seven_day),
    }
}

/// Nothing while the user ignores the rules.
pub fn force_for(
    entry: &Entry,
    rules: &UsageRules,
    figures: Option<&Figures>,
    now: i64,
) -> (Mode, InForce) {
    let ignored = entry.ignore_until.is_some_and(|at| now < at);
    let mode = if ignored { Mode::Off } else { rules.mode };
    let rules = UsageRules {
        mode,
        ..rules.clone()
    };
    (mode, in_force(&rules, figures, now))
}

/// The quota a rate limit was hit on: the one used most. A figure from before its reset says nothing about it.
fn fullest(figures: Option<&Figures>, now: i64) -> (Vec<Quota>, Option<i64>) {
    let Some(f) = figures else {
        return (Vec::new(), None);
    };
    [
        (Quota::FiveHour, f.five_hour),
        (Quota::SevenDay, f.seven_day),
    ]
    .into_iter()
    .filter_map(|(q, f)| f.map(|f| (q, f)))
    .filter(|(_, f)| f.resets_at.is_none_or(|at| at > now))
    .max_by(|a, b| a.1.percent.total_cmp(&b.1.percent))
    .map_or((Vec::new(), None), |(q, f)| (vec![q], f.resets_at))
}

/// Updates what is remembered of a project and says how a held one goes on.
pub fn step(
    entry: &mut Entry,
    rules: &UsageRules,
    figures: Option<&Figures>,
    sessions: &[Session],
    now: i64,
) -> (Mode, InForce, Option<HeldView>) {
    if entry.ignore_until.is_some_and(|at| now >= at) {
        entry.ignore_until = None;
    }
    let (mode, force) = force_for(entry, rules, figures, now);
    let hit = sessions
        .iter()
        .filter_map(|s| s.rate_limited_at)
        .max()
        .filter(|at| *at > entry.handled_at);
    // Also with the rules off: it does not hold the project when they are on again.
    entry.handled_at = hit.unwrap_or(entry.handled_at);
    if mode == Mode::Off {
        entry.held = None;
        return (mode, force, None);
    }
    if force.main_stops && sessions.iter().any(|s| s.told) {
        let (since, cancelled) = entry
            .held
            .as_ref()
            .map_or((now, false), |h| (h.since, h.cancelled));
        let (because, until) = force.stopping(rules);
        entry.held = Some(Held {
            since,
            until,
            because,
            cancelled,
        });
    }
    if let Some(at) = hit {
        if entry.held.is_none() {
            let (because, until) = fullest(figures, now);
            entry.held = Some(Held {
                since: at,
                until,
                because,
                cancelled: false,
            });
        }
    } else if !force.main_stops && sessions.iter().any(|s| s.working) {
        // It went on, whoever saw to it.
        entry.held = None;
    }
    let Some(held) = entry.held.clone() else {
        return (mode, force, None);
    };
    let back = held.until.is_none_or(|at| now >= at) && !force.main_stops;
    let action = if held.cancelled {
        AfterReset::Nothing
    } else if held.until.is_none() {
        // No reset time: never by itself.
        after_reset(rules, &held.because).max(AfterReset::Ask)
    } else {
        after_reset(rules, &held.because)
    };
    if back && action == AfterReset::Nothing {
        entry.held = None;
        return (mode, force, None);
    }
    let view = HeldView {
        until: held.until,
        action,
        due: back && held.until.is_some(),
        computer: false,
    };
    (mode, force, Some(view))
}

/// When a file was written, and its size; None: it cannot be told.
type Stamp = Option<(std::time::SystemTime, u64)>;

struct InMemory {
    saved: Saved,
    /// Of the file as it was then.
    stamp: Stamp,
    /// The file is there but could not be read: it is not written over, and read again at the next look.
    unread: bool,
    /// It has something that the file has not: written again at the next look.
    unsaved: bool,
}

pub struct UsageControl {
    /// Kodare's folders: the user's settings and [`STATE_FILE`]; the account's figures and what the hooks are told.
    pub config: Option<PathBuf>,
    pub runtime: Option<PathBuf>,
    file: Option<PathBuf>,
    saved: Mutex<Option<InMemory>>,
    known: Mutex<HashMap<AgentId, Known>>,
    /// By the project's UUID, as of the last look at it.
    agents: Mutex<HashMap<String, AgentId>>,
    pub room: Mutex<Room>,
    /// By session: how many agents there is memory for.
    pub fits: Mutex<BTreeMap<String, MemoryRoom>>,
    /// What the hooks were last told of heavy commands; the outer None: nothing yet.
    pub heavy: Mutex<Option<Option<Heavy>>>,
}

impl UsageControl {
    pub fn new(config: Option<PathBuf>, runtime: Option<PathBuf>) -> Self {
        Self {
            file: config.as_deref().map(|d| d.join(STATE_FILE)),
            config,
            runtime,
            saved: Mutex::new(None),
            known: Mutex::default(),
            agents: Mutex::default(),
            room: Mutex::default(),
            fits: Mutex::default(),
            heavy: Mutex::default(),
        }
    }

    /// [`Known::take`] of the agent's own.
    pub fn take(&self, agent: AgentId, s: &UsageSnapshot, now: i64) -> Figures {
        lock(&self.known).entry(agent).or_default().take(s, now)
    }

    fn agent_of(&self, project: &str) -> AgentId {
        lock(&self.agents).get(project).copied().unwrap_or_default()
    }

    /// The agent whose state of the project [`Self::with`] gives. `runs`: in its terminal, None without one; what another
    /// had left there to go on with is then over. `chosen`: the one it starts next.
    pub fn agent_now(
        &self,
        project: &uuid::Uuid,
        runs: Option<AgentId>,
        chosen: AgentId,
    ) -> AgentId {
        let id = project.to_string();
        let agent = runs.unwrap_or(chosen);
        lock(&self.agents).insert(id.clone(), agent);
        if runs.is_some() {
            self.close(&id, |key| project_of(key, agent).is_none());
        }
        agent
    }

    /// Saves when it changed. While the file cannot be written the memory has it, and each look tries again.
    pub fn with<T>(&self, project: &uuid::Uuid, f: impl FnOnce(&mut Entry) -> T) -> T {
        let project = project.to_string();
        let key = key(&project, self.agent_of(&project));
        self.all(|projects| {
            let mut entry = projects.remove(&key).unwrap_or_default();
            let out = f(&mut entry);
            projects.insert(key, entry);
            out
        })
    }

    fn stamp(&self) -> Stamp {
        let meta = std::fs::metadata(self.file.as_deref()?).ok()?;
        Some((meta.modified().ok()?, meta.len()))
    }

    /// The window and the terminals' service take turns with the file.
    fn all<T>(&self, f: impl FnOnce(&mut BTreeMap<String, Entry>) -> T) -> T {
        let mut guard = lock(&self.saved);
        let now = self.stamp();
        let mut held = match guard.take() {
            Some(h) if !h.unread && (now.is_none() || h.stamp == now) => h,
            old => self.read(old, now),
        };
        let failed = held.unsaved;
        let before = held.saved.projects.clone();
        let out = f(&mut held.saved.projects);
        held.saved.projects.retain(|_, e| *e != Entry::default());
        held.unsaved |= held.saved.projects != before;
        if held.unsaved && !held.unread {
            let file = self.file.as_deref();
            let written = file.map_or(Ok(()), |p| save_versioned_private(p, &held.saved));
            held.unsaved = written.is_err();
            match written {
                // Said once.
                Err(e) if !failed => {
                    crate::diag_warn!("usage", "kodare: could not save the usage state: {e}")
                }
                _ => {}
            }
            held.stamp = self.stamp();
        }
        *guard = Some(held);
        out
    }

    /// The file, with what was changed here while it could not be read or written.
    fn read(&self, old: Option<InMemory>, stamp: Stamp) -> InMemory {
        let read = self
            .file
            .as_deref()
            .map_or_else(|| Ok(Saved::default()), load_to_change::<Saved>);
        let unread = read.is_err();
        let was_unread = old.as_ref().is_some_and(|h| h.unread);
        let mut unsaved = false;
        let saved = match read {
            Ok(mut saved) => {
                if let Some(old) = old.filter(|h| h.unread || h.unsaved) {
                    unsaved = !old.saved.projects.is_empty();
                    saved.projects.extend(old.saved.projects);
                }
                saved
            }
            Err(e) => {
                if !was_unread {
                    crate::diag_warn!("usage", "kodare: the usage state is not read: {e}");
                }
                old.map(|h| h.saved).unwrap_or_default()
            }
        };
        InMemory {
            saved,
            stamp,
            unread,
            unsaved,
        }
    }

    /// Those of `open`, the open projects' UUIDs, in which `agent` runs.
    fn open_with(&self, agent: AgentId, open: &BTreeSet<String>) -> BTreeSet<String> {
        let same = |id: &&String| self.agent_of(id) == agent;
        open.iter().filter(same).cloned().collect()
    }

    /// The same agent's main sessions in the projects but `project`; `open`: the UUIDs of the open ones.
    pub fn others(&self, project: &uuid::Uuid, open: &BTreeSet<String>) -> Vec<Other> {
        let project = project.to_string();
        let agent = self.agent_of(&project);
        let open = self.open_with(agent, open);
        self.all(|projects| {
            projects
                .iter()
                .filter(|(_, e)| e.main != MainRuns::default())
                .filter_map(|(key, e)| Some((project_of(key, agent)?, e)))
                .filter(|(id, _)| *id != project)
                .map(|(id, e)| Other {
                    runs: e.main.clone(),
                    open: open.contains(id),
                })
                .collect()
        })
    }

    /// Kodare typed `/model <to>` or `/effort <to>`. What the user had is then saved again for new sessions too, so
    /// the closed projects have nothing left to put back.
    pub fn switched(
        &self,
        project: &uuid::Uuid,
        kind: Kind,
        to: &str,
        open: &BTreeSet<String>,
        now: i64,
    ) {
        if !self.with(project, |e| e.main.typed(kind, to, now)) {
            return;
        }
        let agent = self.agent_of(&project.to_string());
        let open = self.open_with(agent, open);
        self.all(|projects| {
            for (key, e) in projects.iter_mut() {
                if project_of(key, agent).is_some_and(|id| !open.contains(id)) {
                    e.main.put_back(kind, to);
                }
            }
        });
    }

    /// The project was closed.
    pub fn forget(&self, project: &uuid::Uuid) {
        let id = project.to_string();
        lock(&self.agents).remove(&id);
        self.close(&id, |_| true);
    }

    /// The project's sessions with the keys in `which` are over. What a row changed in a main session is saved in Claude
    /// Code's settings, so that is still remembered.
    fn close(&self, project: &str, which: impl Fn(&str) -> bool) {
        self.all(|projects| {
            for (key, e) in projects.iter_mut() {
                if key.ends_with(project) && which(key) {
                    *e = Entry {
                        main: std::mem::take(&mut e.main).closed(),
                        ..Entry::default()
                    };
                }
            }
        });
    }
}
