//! How much of the computer is left: from figures (memory, pressure, load) to a level. No files, no clock: the app
//! reads the figures and steps a [`Watch`]; Claude Code's hook and the app use the same [`Level`].
//!
//! The limits are what must be left, in GB, not a share of the computer's memory:
//! - **critical**, less than [`RESERVE`]: what the system, the desktop, Kodare and Claude Code need to go on working.
//! - **short**, less than that and [`JOB`].
//!
//! Whether another agent fits is asked before it starts, and is no level: [`fits`].
//!
//! - "Available" is what the kernel can hand out, its file cache included, so a full cache is no shortage. Where programs
//!   already stand still for memory, a level begins at twice the reserve; critical also where the swap is used up.
//!   Pressure alone is not enough: a program held back by a limit of its own waits too, on a computer with plenty left.
//! - The processor alone is at most **short**: overload makes everything slow but ends nothing.

use serde::{Deserialize, Serialize};

const GB: u64 = 1 << 30;
/// What must be left for what runs to go on.
pub const RESERVE: u64 = GB;
/// A build or a test run of a small project.
const JOB: u64 = GB * 3 / 2;
/// The least an agent is taken to cost, and the most: a share of the computer's memory.
const AGENT_LEAST: u64 = GB;
const AGENT_MOST: u64 = 4;
/// Percent of the last 10 seconds in which programs stood still for memory.
const STALLED: f64 = 10.0;
/// The swap is used up when less than this share is free.
const SWAP_LEFT: f64 = 0.1;
/// Twice as much to do as there are cores, and programs waited for one half of the last minute.
const LOAD_PER_CORE: f64 = 2.0;
const WAITED: f64 = 50.0;
/// A level is left only when the figures are this much better than where it began ...
const MARGIN: f64 = 1.25;
/// ... and have been for this long.
const HOLD_MS: i64 = 30_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    #[default]
    Fine,
    Short,
    Critical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Resource {
    Memory,
    Processor,
}

/// The computer's figures; None: this system does not tell. Memory in bytes, pressure in percent of the time.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Figures {
    pub total: u64,
    pub available: u64,
    pub swap_total: u64,
    pub swap_free: u64,
    /// Some program stood still for memory, over 10 s.
    pub memory_some: Option<f64>,
    /// Every program did, over 10 s.
    pub memory_full: Option<f64>,
    /// Some program waited for a core, over 60 s.
    pub cpu_some: Option<f64>,
    /// The load over a minute.
    pub load: Option<f64>,
    pub cores: u32,
}

/// The level of the memory alone; `was`: the level now, which ends later than it began.
pub fn memory_level(f: &Figures, was: Level) -> Level {
    let begins = |level: Level, room: u64, strained: bool| {
        let reserve = if strained { RESERVE * 2 } else { RESERVE };
        let limit = (reserve + room) as f64;
        (f.available as f64) < if was >= level { limit * MARGIN } else { limit }
    };
    let stalled = |level: Level, pressure: Option<f64>| {
        let from = if was >= level { STALLED / 2.0 } else { STALLED };
        pressure.is_some_and(|p| p >= from)
    };
    let swapped_out = f.swap_total > 0 && (f.swap_free as f64) < f.swap_total as f64 * SWAP_LEFT;
    let full = swapped_out || stalled(Level::Critical, f.memory_full);
    if begins(Level::Critical, 0, full) {
        Level::Critical
    } else if begins(Level::Short, JOB, stalled(Level::Short, f.memory_some)) {
        Level::Short
    } else {
        Level::Fine
    }
}

/// A Claude Code terminal at work.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Crew {
    pub agents: u32,
    /// Its memory beyond what it uses at rest.
    pub beyond: u64,
}

impl Crew {
    /// What each of those who work here uses: the agents and the main session. None without agents.
    pub fn share(&self) -> Option<u64> {
        (self.agents > 0).then(|| self.beyond / (u64::from(self.agents) + 1))
    }
}

/// What one agent is expected to use: the most each has used lately, within reason.
pub fn agent_cost(most: u64, total: u64) -> u64 {
    most.min(total / AGENT_MOST).max(AGENT_LEAST)
}

/// What the agents that run may still take before each has used `cost`.
pub fn promised(crews: &[Crew], cost: u64) -> u64 {
    crews
        .iter()
        .map(|c| (u64::from(c.agents) * cost).saturating_sub(c.beyond))
        .sum()
}

/// How many more agents fit. What a build takes was promised before, so the answer is the same while it runs.
pub fn fits(available: u64, promised: u64, cost: u64) -> u32 {
    let room = available.saturating_sub(RESERVE).saturating_sub(promised);
    u32::try_from(room / cost.max(1)).unwrap_or(u32::MAX)
}

/// The level of the processor alone. Without pressure figures the load decides.
pub fn processor_level(f: &Figures, was: Level) -> Level {
    let ease = if was >= Level::Short { MARGIN } else { 1.0 };
    let loaded = f
        .load
        .is_some_and(|l| l >= f64::from(f.cores.max(1)) * LOAD_PER_CORE / ease);
    if loaded && f.cpu_some.is_none_or(|p| p >= WAITED / ease) {
        Level::Short
    } else {
        Level::Fine
    }
}

/// A level that rises at once and falls when it has been lower for [`HOLD_MS`].
#[derive(Debug, Clone, Copy, Default)]
struct Held {
    level: Level,
    lower_since: Option<i64>,
}

impl Held {
    fn next(&mut self, level: Level, now: i64) {
        if level < self.level && now - *self.lower_since.get_or_insert(now) < HOLD_MS {
            return;
        }
        *self = Self {
            level,
            lower_since: None,
        };
    }
}

/// The level over time.
#[derive(Debug, Clone, Copy, Default)]
pub struct Watch {
    memory: Held,
    processor: Held,
}

impl Watch {
    /// The level with the figures of `now` (ms of a clock that only goes forward), and what it is about.
    pub fn step(&mut self, f: &Figures, now: i64) -> (Level, Resource) {
        self.memory.next(memory_level(f, self.memory.level), now);
        self.processor
            .next(processor_level(f, self.processor.level), now);
        if self.processor.level > self.memory.level {
            (self.processor.level, Resource::Processor)
        } else {
            (self.memory.level, Resource::Memory)
        }
    }

    /// Whether [`Watch::step`] with these figures would leave everything as it is.
    pub fn stays(&self, f: &Figures) -> bool {
        let same = |held: &Held, level| held.level == level && held.lower_since.is_none();
        same(&self.memory, memory_level(f, self.memory.level))
            && same(&self.processor, processor_level(f, self.processor.level))
    }
}

/// Room for more agents, as of the last reading of the processes.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentRoom {
    pub more: u32,
    /// In bytes, as the next two.
    pub left: u64,
    pub each: u64,
    pub promised: u64,
    /// The agents that ran in each terminal then.
    pub running: std::collections::HashMap<String, u32>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two agents are promised 2 GB each, and what they take of it is no longer available.
    #[test]
    fn agents_fit_as_long_as_the_reserve_is_left_and_the_running_ones_have_theirs() {
        let running = |agents, beyond| [Crew { agents, beyond }];
        for (available, crews, fit) in [
            (3 * GB - 1, running(0, 0), 0),
            (3 * GB, running(0, 0), 1),
            (10 * GB, running(2, 0), 2),
            (7 * GB, running(2, 3 * GB), 2),
            (6 * GB, running(2, 4 * GB), 2),
            // One that took more than expected owes nothing.
            (6 * GB, running(1, 9 * GB), 2),
        ] {
            let left = promised(&crews, 2 * GB);
            assert_eq!(fits(available, left, 2 * GB), fit, "{available} {crews:?}");
        }
    }
}
