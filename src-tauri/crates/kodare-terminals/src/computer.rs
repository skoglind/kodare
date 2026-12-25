//! How much Kodare loads the computer and how much is left: the level of `kodare_core::computer`, and
//! what Kodare itself and each terminal use. Read when somebody asks: the status bar, its panel, and whoever holds
//! work back ([`Computer::look`]).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Instant;

pub use kodare_core::computer::AgentRoom;
use kodare_core::computer::{
    agent_cost, fits, promised, Crew, Figures, Level, Resource, Watch, RESERVE,
};
use kodare_core::heavy::{self, Heavy, Job, Learned};
use kodare_core::platform::load::{self, Process};
use kodare_core::sync::lock;
use serde::Serialize;

use crate::pty::manager::Role;
use crate::terminals::Terminals;
use crate::usage_rules_hook::Agents;

/// An answer this young is given again: several who ask cost one reading.
const FRESH_MS: i64 = 1_000;
/// How long the last reading of the processes serves [`Computer::level`].
const LISTED_MS: i64 = 10_000;
/// How long the most an agent has used is remembered.
const REMEMBERED_MS: i64 = 30 * 60 * 1_000;

/// What a group of processes uses: `memory` in bytes, `cpu` in percent of the computer's whole processor; None until
/// there are two readings, and where the system does not tell.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Use {
    pub memory: u64,
    pub cpu: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalUse {
    pub project: String,
    pub role: Role,
    #[serde(flatten)]
    pub used: Use,
    /// The agents that run in its Claude Code.
    pub agents: u32,
    /// What the computer's shortage keeps from that Claude Code.
    pub held: Option<HeldBack>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HeldBack {
    /// It was refused a new agent.
    Agents,
    /// A command waits until there is memory for it.
    Command,
    /// It was asked to save and wait.
    Session,
}

impl HeldBack {
    fn of(agents: &crate::usage_rules_hook::Agents) -> Option<Self> {
        if agents.waits_for_computer() {
            Some(Self::Session)
        } else {
            agents.held_back.then_some(Self::Agents)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerView {
    pub level: Level,
    /// What the level is about.
    pub resource: Resource,
    /// The computer's memory in bytes, and what programs can still get of it.
    pub total: u64,
    pub available: u64,
    /// Kodare without its terminals: the app and its web view.
    pub kodare: Use,
    pub terminals: Vec<TerminalUse>,
    /// Whether a shortage holds Claude Code back: the user has the rule on, and one runs with Kodare's hooks.
    pub holds: bool,
}

/// What a group has used: `memory` now, `cpu_ms` since its processes started.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Used {
    memory: u64,
    cpu_ms: Option<u64>,
}

impl Used {
    fn add(&mut self, memory: u64, cpu_ms: Option<u64>) {
        self.memory += memory;
        self.cpu_ms = match (self.cpu_ms, cpu_ms) {
            (None, ms) | (ms, None) => ms,
            (Some(a), Some(b)) => Some(a + b),
        };
    }
}

/// What each of `roots` and everything below it uses. A process belongs to the nearest root above it; one whose parent
/// has ended, to the root whose session it is in.
fn used_below(
    roots: &[u32],
    processes: &[Process],
    memory: impl Fn(u32) -> Option<u64>,
) -> Vec<Used> {
    let by_pid: HashMap<u32, &Process> = processes.iter().map(|p| (p.pid, p)).collect();
    let root_of = |pid: u32| roots.iter().position(|r| *r == pid);
    let mut out = vec![Used::default(); roots.len()];
    for p in processes {
        let mut at = Some(p);
        // Bounded: a pid used again while the table was read could make a ring.
        for _ in 0..64 {
            let Some(q) = at else { break };
            if let Some(i) = root_of(q.pid).or_else(|| root_of(q.session)) {
                out[i].add(memory(p.pid).unwrap_or(0), p.cpu_ms);
                break;
            }
            at = by_pid.get(&q.parent).copied();
        }
    }
    out
}

/// The programs that run below `shells`, each with what it and everything below it uses.
fn jobs_below(
    shells: &[u32],
    processes: &[Process],
    memory: impl Fn(u32) -> u64,
    arguments: impl Fn(u32) -> Option<Vec<String>>,
) -> Vec<Job> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in processes {
        children.entry(p.parent).or_default().push(p.pid);
    }
    let mut jobs: Vec<Job> = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    let mut next: Vec<(u32, Option<usize>)> = shells.iter().map(|pid| (*pid, None)).collect();
    while let Some((pid, above)) = next.pop() {
        // A pid used again while the table was read could make a ring.
        if !seen.insert(pid) {
            continue;
        }
        let kind = arguments(pid).and_then(|a| heavy::kind(&a));
        let own = kind.map(|kind| {
            jobs.push(Job {
                pid,
                kind,
                used: 0,
                above,
            });
            jobs.len() - 1
        });
        let mut at = own.or(above);
        let used = memory(pid);
        for pid in children.get(&pid).into_iter().flatten() {
            next.push((*pid, at));
        }
        while let Some(i) = at {
            jobs[i].used += used;
            at = jobs[i].above;
        }
    }
    jobs
}

/// Kodare itself first, then each terminal: its shell, and the server its agent has; and the programs in those. The one place
/// that reads what they use.
fn read_used(terminals: &[(i32, Option<i32>)]) -> (Vec<Used>, Vec<Job>) {
    let pid = |pid: i32| u32::try_from(pid).unwrap_or(u32::MAX);
    let shells = terminals.iter().map(|(shell, _)| pid(*shell));
    // (the terminal, its server)
    let servers: Vec<(usize, u32)> = terminals
        .iter()
        .enumerate()
        .filter_map(|(at, (_, server))| Some((at, pid((*server)?))))
        .collect();
    let below: Vec<u32> = shells.chain(servers.iter().map(|(_, pid)| *pid)).collect();
    let roots: Vec<u32> = std::iter::once(std::process::id())
        .chain(below.iter().copied())
        .collect();
    let processes = load::processes();
    let read: RefCell<HashMap<u32, u64>> = RefCell::default();
    let mut used = used_below(&roots, &processes, |pid| {
        let memory = load::memory(pid)?;
        read.borrow_mut().insert(pid, memory);
        Some(memory)
    });
    let of_servers = used.split_off(1 + terminals.len());
    for ((at, _), server) in servers.iter().zip(of_servers) {
        used[1 + at].add(server.memory, server.cpu_ms);
    }
    let read = read.into_inner();
    let memory = |pid: u32| read.get(&pid).copied().unwrap_or(0);
    let jobs = jobs_below(&below, &processes, memory, load::arguments);
    (used, jobs)
}

/// Percent of `cores` cores between two readings `elapsed_ms` apart; a group that was not there before started since.
fn percent(now: Option<u64>, before: Option<u64>, elapsed_ms: i64, cores: u32) -> Option<f64> {
    let used = now?.saturating_sub(before.unwrap_or(0)) as f64;
    let whole = elapsed_ms.max(1) as f64 * f64::from(cores.max(1));
    Some((used / whole * 100.0).min(100.0))
}

/// The most an agent has used lately, and when.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Peak {
    memory: u64,
    at: i64,
}

impl Peak {
    fn with(before: Option<Self>, memory: u64, at: i64) -> Self {
        before
            .filter(|p| p.memory > memory && at - p.at < REMEMBERED_MS)
            .unwrap_or(Self { memory, at })
    }
}

/// More than this at once is a job of the main session's own, not rest.
const JOB: u64 = 1 << 30;

/// What a terminal uses at rest: it follows what it uses while no agent runs.
fn at_rest(before: Option<u64>, now: u64, agents: u32) -> u64 {
    match before {
        Some(rest) if agents > 0 || now > rest.saturating_add(JOB) => rest.min(now),
        _ => now,
    }
}

struct Past {
    at: i64,
    /// By terminal; Kodare itself under "".
    cpu_ms: HashMap<String, Option<u64>>,
    /// What each terminal used when no agent ran in it.
    rest: HashMap<String, u64>,
    most: Option<Peak>,
    room: AgentRoom,
    learned: Learned,
    heavy: Option<Heavy>,
    view: ComputerView,
}

pub struct Computer {
    figures: Box<dyn Fn() -> Option<Figures> + Send + Sync>,
    /// Ms of a clock that only goes forward.
    clock: Box<dyn Fn() -> i64 + Send + Sync>,
    state: Mutex<(Watch, Option<Past>)>,
}

impl Default for Computer {
    fn default() -> Self {
        let started = Instant::now();
        Self::reading(load::figures, move || {
            i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX)
        })
    }
}

impl Computer {
    /// With other figures than this computer's, by another clock (tests).
    pub fn reading(
        figures: impl Fn() -> Option<Figures> + Send + Sync + 'static,
        clock: impl Fn() -> i64 + Send + Sync + 'static,
    ) -> Self {
        Self {
            figures: Box::new(figures),
            clock: Box::new(clock),
            state: Mutex::default(),
        }
    }

    fn now(&self) -> i64 {
        (self.clock)()
    }

    /// The level, what it is about and the memory left, for the usage control, which asks every few seconds: the
    /// processes, nearly the whole cost of a look, are read only every [`LISTED_MS`] or when the level may change.
    pub fn level(&self, terminals: &Terminals) -> Option<(Level, Resource, u64)> {
        self.level_within(terminals, LISTED_MS)
    }

    /// The level and the memory left, for one who only needs to know when the memory is almost out: that does not
    /// depend on the processes, so they are read only when the level may change.
    pub fn rough_level(&self, terminals: &Terminals) -> Option<(Level, u64)> {
        self.level_within(terminals, i64::MAX)
            .map(|(level, _, left)| (level, left))
    }

    fn level_within(
        &self,
        terminals: &Terminals,
        listed_ms: i64,
    ) -> Option<(Level, Resource, u64)> {
        if let (watch, Some(past)) = &*lock(&self.state) {
            if self.now() - past.at < listed_ms {
                let figures = (self.figures)()?;
                if watch.stays(&figures) {
                    return Some((past.view.level, past.view.resource, figures.available));
                }
            }
        }
        let view = self.look(terminals)?;
        Some((view.level, view.resource, view.available))
    }

    /// None before the first [`Computer::level`] or [`Computer::look`].
    pub fn room(&self) -> Option<AgentRoom> {
        lock(&self.state).1.as_ref().map(|p| p.room.clone())
    }

    /// What the hooks are told of heavy commands. None: no command is known to be one.
    pub fn heavy(&self) -> Option<Heavy> {
        lock(&self.state).1.as_ref()?.heavy.clone()
    }

    fn fresh(&self) -> Option<ComputerView> {
        let state = lock(&self.state);
        let past = state.1.as_ref()?;
        (self.now() - past.at < FRESH_MS).then(|| past.view.clone())
    }

    /// The computer now; None where its memory cannot be read.
    pub fn look(&self, terminals: &Terminals) -> Option<ComputerView> {
        if let Some(view) = self.fresh() {
            return Some(view);
        }
        // Asked before the state is held: the service may take its time.
        let figures = (self.figures)()?;
        let shells = terminals.shells();
        let servers = terminals.servers();
        let pids: Vec<(i32, Option<i32>)> = shells
            .iter()
            .map(|(id, _, _, pid)| (*pid, servers.get(id).copied()))
            .collect();
        let (used, jobs) = read_used(&pids);
        let agents: Vec<Agents> = shells
            .iter()
            .map(|(id, ..)| terminals.agents(id).unwrap_or_default())
            .collect();
        let running: HashMap<String, u32> = shells
            .iter()
            .zip(&agents)
            .map(|((id, ..), agents)| {
                (
                    id.clone(),
                    u32::try_from(agents.count()).unwrap_or(u32::MAX),
                )
            })
            .collect();
        let mut state = lock(&self.state);
        let (watch, past) = &mut *state;
        let now = self.now();
        let mut rest = HashMap::new();
        let mut crews = Vec::new();
        for ((id, ..), used) in shells.iter().zip(&used[1..]) {
            let before = past.as_ref().and_then(|p| p.rest.get(id).copied());
            let agents = running[id];
            let quiet = at_rest(before, used.memory, agents);
            crews.push(Crew {
                agents,
                beyond: used.memory - quiet,
            });
            rest.insert(id.clone(), quiet);
        }
        let before = past.as_ref().and_then(|p| p.most);
        let most = match crews.iter().filter_map(Crew::share).max() {
            Some(share) => Some(Peak::with(before, share, now)),
            None => before.filter(|p| now - p.at < REMEMBERED_MS),
        };
        let each = agent_cost(most.map_or(0, |p| p.memory), figures.total);
        let owed = promised(&crews, each);
        let room = AgentRoom {
            more: fits(figures.available, owed, each),
            left: figures.available,
            each,
            promised: owed,
            running,
        };
        let mut learned = past
            .as_mut()
            .map(|p| std::mem::take(&mut p.learned))
            .unwrap_or_default();
        let heavy = learned.step(
            &jobs,
            figures.available.saturating_sub(RESERVE),
            now,
            kodare_core::time::now_ms(),
        );
        let waits = crate::heavy_hook::waiting(
            crate::platform::runtime_dir().as_deref(),
            kodare_core::time::now_ms(),
        );
        let (level, resource) = watch.step(&figures, now);
        let cpu = |id: &str, used: &Used| {
            let p = past.as_ref()?;
            let before = p.cpu_ms.get(id).copied().flatten();
            percent(used.cpu_ms, before, now - p.at, figures.cores)
        };
        let of = |id: &str, used: &Used| Use {
            memory: used.memory,
            cpu: cpu(id, used),
        };
        let view = ComputerView {
            level,
            resource,
            total: figures.total,
            available: figures.available,
            kodare: of("", &used[0]),
            terminals: shells
                .iter()
                .zip(&used[1..])
                .zip(&agents)
                .map(|(((id, project, role, _), used), agents)| TerminalUse {
                    project: project.clone(),
                    role: *role,
                    used: of(id, used),
                    agents: room.running[id],
                    held: HeldBack::of(agents)
                        .filter(|_| level > Level::Fine)
                        .or_else(|| waits.contains(id).then_some(HeldBack::Command)),
                })
                .collect(),
            holds: false,
        };
        let ids = std::iter::once(String::new()).chain(shells.into_iter().map(|s| s.0));
        *past = Some(Past {
            at: now,
            cpu_ms: ids.zip(used.iter().map(|u| u.cpu_ms)).collect(),
            rest,
            most,
            room,
            learned,
            heavy,
            view: view.clone(),
        });
        Some(view)
    }
}
