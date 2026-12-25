//! What a computer short of memory or processor asks of each open project, since their Claude Codes do not know of
//! each other. Pure: `crate::usage_control` steps a [`Room`]. Short: no new agents. Critical: a project at work is
//! also asked to save and wait, the one the user looks at last; it stays asked until the level is lower. Kodare ends
//! nothing.

use std::collections::BTreeMap;

use kodare_core::computer::{Level, Resource};
use kodare_core::usage_rules::{AfterReset, MemoryRoom, Shortage};
use serde::Serialize;

use crate::usage_control::{HeldView, Session};
use kodare_core::computer::AgentRoom;

/// The memory left in bytes.
pub type Seen = (Level, Resource, u64);

/// With Claude Code's hooks.
#[derive(Debug, Clone, PartialEq)]
pub struct Running {
    pub project: String,
    pub agents: u32,
    /// A turn runs. One that waits for the user's answer uses nothing more.
    pub busy: bool,
}

fn tenths(bytes: u64) -> u32 {
    let whole = bytes / (1 << 30) * 10;
    u32::try_from(whole + bytes % (1 << 30) * 10 / (1 << 30)).unwrap_or(u32::MAX)
}

/// How many of the agents that fit each project may start, so that two never count on the same room: divided among
/// those at work, the one the user looks at first. One that is idle gets what the last of them does, and is counted
/// when it begins.
pub fn divided(more: u32, running: &[Running], shown: Option<&str>) -> BTreeMap<String, u32> {
    let mut busy: Vec<&str> = running
        .iter()
        .filter(|r| r.busy)
        .map(|r| r.project.as_str())
        .collect();
    busy.sort_by_key(|p| Some(*p) != shown);
    let n = u32::try_from(busy.len()).unwrap_or(u32::MAX).max(1);
    let share = |i: u32| more / n + u32::from(i < more % n);
    running
        .iter()
        .map(|r| {
            let at = busy.iter().position(|p| *p == r.project);
            let at = at.map_or(n - 1, |i| i as u32);
            (r.project.clone(), share(at))
        })
        .collect()
}

/// For the session `id`, whose project may start `more` agents.
pub fn room_for(room: &AgentRoom, id: &str, more: u32) -> MemoryRoom {
    let running = room.running.get(id).copied().unwrap_or(0);
    MemoryRoom {
        up_to: running.saturating_add(more),
        left: tenths(room.left),
        each: tenths(room.each),
        promised: tenths(room.promised),
    }
}

#[derive(Debug, Clone, Default)]
struct Place {
    /// To save and wait.
    asked: bool,
    /// The user lets Claude Code go past this shortage.
    ignored: bool,
    /// The session was asked to wait, or an agent was refused.
    waits: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerRule {
    pub resource: Resource,
    /// Agents finish and the main session waits, too.
    pub stops: bool,
    pub ignored: bool,
}

#[derive(Debug, Default)]
pub struct Room {
    short: Option<Shortage>,
    /// By the open project's id.
    places: BTreeMap<String, Place>,
}

impl Room {
    /// `seen`: None when not known, or the user has the rule off. `shown`: the project the user looks at.
    pub fn step(&mut self, seen: Option<Seen>, running: &[Running], shown: Option<&str>) {
        self.places
            .retain(|id, _| running.iter().any(|r| r.project == *id));
        self.short =
            seen.filter(|(level, ..)| *level > Level::Fine)
                .map(|(level, resource, available)| Shortage {
                    level,
                    resource,
                    left: tenths(available),
                    agents: running.iter().map(|r| r.agents).sum(),
                    projects: running.iter().filter(|r| r.agents > 0).count() as u32,
                    stops: false,
                });
        if self
            .short
            .as_ref()
            .is_none_or(|s| s.level < Level::Critical)
        {
            for place in self.places.values_mut() {
                place.asked = false;
                place.ignored &= self.short.is_some();
            }
            return;
        }
        let ignored = |id: &str| self.places.get(id).is_some_and(|p| p.ignored);
        let (last, first): (Vec<_>, Vec<_>) = running
            .iter()
            .filter(|r| (r.busy || r.agents > 0) && !ignored(&r.project))
            .partition(|r| Some(r.project.as_str()) == shown);
        for r in if first.is_empty() { last } else { first } {
            self.places.entry(r.project.clone()).or_default().asked = true;
        }
    }

    pub fn asks(&self, project: &str) -> Option<Shortage> {
        let place = self.places.get(project);
        let short = self.short.clone()?;
        (!place.is_some_and(|p| p.ignored)).then(|| Shortage {
            stops: place.is_some_and(|p| p.asked),
            ..short
        })
    }

    pub fn view(&self, project: &str) -> Option<ComputerRule> {
        let place = self.places.get(project).cloned().unwrap_or_default();
        self.short.as_ref().map(|s| ComputerRule {
            resource: s.resource,
            stops: place.asked && !place.ignored,
            ignored: place.ignored,
        })
    }

    pub fn ignore(&mut self, project: &str, on: bool) {
        let on = on && self.short.is_some();
        self.places.entry(project.into()).or_default().ignored = on;
    }

    /// The page told the session of `project` to go on.
    pub fn resumed(&mut self, project: &str) {
        if let Some(place) = self.places.get_mut(project) {
            place.waits = false;
        }
    }

    /// How work that waited for the computer goes on. `held`: how it does after a quota's reset, whose line is told
    /// instead, but not before the computer has room. `stopped`: a quota stops the main session now.
    pub fn held(
        &mut self,
        project: &str,
        sessions: &[Session],
        held: Option<HeldView>,
        stopped: bool,
    ) -> Option<HeldView> {
        let asks = self.asks(project);
        let stops = asks.as_ref().is_some_and(|s| s.stops);
        let place = self.places.entry(project.into()).or_default();
        let working = sessions.iter().any(|s| s.working);
        if asks.is_some() && sessions.iter().any(|s| s.waits) {
            place.waits = true;
        } else if working || place.ignored || sessions.iter().all(|s| s.ended) {
            place.waits = false;
        }
        match held {
            Some(h) => Some(HeldView {
                due: h.due && !stops,
                ..h
            }),
            None => (place.waits && !working).then(|| HeldView {
                until: None,
                action: AfterReset::Resume,
                due: asks.is_none() && !stopped,
                computer: true,
            }),
        }
    }
}
