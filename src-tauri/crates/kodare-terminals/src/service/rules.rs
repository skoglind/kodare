//! What goes on while no window has the terminals: the usage rules, and all that Kodare does by itself for each project's
//! Claude Code. A window that has them does it itself: one of the two writes.

use std::collections::{BTreeSet, HashMap};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock, TryLockError};
use std::time::Instant;

use kodare_core::every::every;
use kodare_core::sync::lock;
use kodare_core::xdg;

use super::server::{project_of, Service};
use crate::computer::Computer;
use crate::pty::claude_input::follow::clock;
use crate::pty::claude_input::state::Clock;
use crate::pty::followers::drive::{Follower, Project};
use crate::pty::followers::here::{Here, Host, Means, Read};
use crate::pty::followers::waits::Waiting;
use crate::untold::UntoldStore;
use crate::usage_control::UsageControl;
use crate::usage_tick::{Keeper, Open, TICK};

/// Since the last window went.
struct Alone {
    control: UsageControl,
    computer: Computer,
    untold: UntoldStore,
    /// ms since the epoch: the user was there until then.
    since: i64,
    /// By the manager's name for the project.
    followed: Mutex<HashMap<String, Arc<Followed>>>,
}

struct Followed {
    project: Open,
    /// Opened at the first look.
    follower: OnceLock<Follower>,
    read: Read,
    /// Held by the one look at a time.
    turn: Mutex<()>,
}

struct NoWindow<'a> {
    service: &'a Service,
    /// Every project with a Claude Code.
    open: &'a BTreeSet<String>,
    since: i64,
    clock: Clock,
}

impl Host for NoWindow<'_> {
    fn clock(&self) -> Clock {
        self.clock
    }

    /// While Claude Code saves its status nothing may follow that line.
    fn is_open(&self) -> bool {
        let service = self.service;
        !(service.is_coming() || service.is_saving() || service.is_stopped())
    }

    fn open(&self) -> BTreeSet<String> {
        self.open.clone()
    }

    fn user_at(&self) -> i64 {
        self.since
    }

    fn say(&self, _: &str) {}

    /// The icon's notices do (`watch.rs`).
    fn waits(&self, _: Waiting, _: bool) -> bool {
        true
    }

    /// The window does when it opens: the work is held until then.
    fn ask_to_go_on(&self) {}
}

/// None while a window has the terminals: what is known here grows old meanwhile.
#[derive(Default)]
pub struct Rules(Option<Arc<Alone>>);

fn find(key: &str) -> Option<Open> {
    let project = project_of(key)?;
    Some(Open {
        id: key.to_owned(),
        uuid: project.uuid,
        root: project.root()?,
    })
}

impl Alone {
    fn new(clock: Clock) -> Self {
        Self {
            control: UsageControl::new(xdg::config_dir(), crate::platform::runtime_dir()),
            computer: Computer::default(),
            untold: UntoldStore::new(xdg::config_dir()),
            since: clock.wall,
            followed: Mutex::default(),
        }
    }

    /// Those in which a Claude Code runs now.
    fn followed(&self, projects: Vec<Open>) -> Vec<Arc<Followed>> {
        let all = &mut *lock(&self.followed);
        all.retain(|id, _| projects.iter().any(|p| p.id == *id));
        let each = projects.into_iter().map(|project| {
            let new = |project| {
                Arc::new(Followed {
                    project,
                    follower: OnceLock::new(),
                    read: Read::default(),
                    turn: Mutex::default(),
                })
            };
            let followed = all.entry(project.id.clone());
            followed.or_insert_with(|| new(project)).clone()
        });
        each.collect()
    }

    fn look(&self, service: &Service, followed: &Followed, open: &BTreeSet<String>, clock: Clock) {
        // The look before may still wait with a line for a turn's end.
        let _turn = match followed.turn.try_lock() {
            Err(TryLockError::WouldBlock) => return,
            Ok(turn) => turn,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
        };
        service.while_alone(|terminals| {
            let here = Here {
                host: NoWindow {
                    service,
                    open,
                    since: self.since,
                    clock,
                },
                means: Means {
                    terminals,
                    control: &self.control,
                    computer: &self.computer,
                    untold: &self.untold,
                },
                project: &followed.project,
                read: &followed.read,
            };
            if here.is_open() {
                let follower = followed.follower.get_or_init(|| Follower::open(&here));
                follower.tick(&here);
            }
        });
    }
}

impl Rules {
    /// The usage rules, then a look at each project, which are at it at the same time: a line may wait for the end of a
    /// turn. Returns when all are done, or when the next look is due.
    pub fn step(&mut self, service: &Arc<Service>, clock: Clock) {
        let started = Instant::now();
        let ruled = service.while_alone(|terminals| {
            let alone = self.0.get_or_insert_with(|| Arc::new(Alone::new(clock)));
            let hooked = terminals.hooked().into_iter();
            let open: BTreeSet<String> = hooked
                .filter_map(|(_, key)| Some(project_of(&key)?.uuid.to_string()))
                .collect();
            let keeper = Keeper {
                terminals,
                control: &alone.control,
                computer: &alone.computer,
                now: clock.wall,
            };
            let projects = keeper.tick(&open, None, find);
            let projects = projects.into_iter().map(|(project, _)| project);
            (alone.clone(), alone.followed(projects.collect()), open)
        });
        let Some((alone, all, open)) = ruled else {
            self.0 = None;
            return;
        };
        let open = Arc::new(open);
        let (done, ended) = channel::<()>();
        for followed in all {
            let (service, alone, open) = (service.clone(), alone.clone(), open.clone());
            let done = done.clone();
            std::thread::spawn(move || {
                alone.look(&service, &followed, &open, clock);
                drop(done);
            });
        }
        drop(done);
        let left = TICK.saturating_sub(started.elapsed());
        // Nobody sends: it ends when the last one has.
        let _: Result<(), RecvTimeoutError> = ended.recv_timeout(left);
    }
}

/// Until the service ends.
pub fn follow(service: &Arc<Service>) {
    let mut rules = Rules::default();
    // The window that started the service is let in first.
    std::thread::sleep(TICK);
    let runs = || !service.is_stopped();
    every("the usage rules", TICK, runs, || {
        rules.step(service, clock())
    });
}
