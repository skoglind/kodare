//! Work that goes on while the user is away: a Claude Code that has been quiet for a while is asked once to take the work
//! there is. Again only when the user was here or it has done real work since, and at most [`MOST`] times in a row. The
//! window asks it, and the service while there is no window.

use std::path::Path;
use std::time::SystemTime;

use kodare_core::aiws::{self, resolve::State as Folder};
use kodare_core::project_trust::is_trusted;
use kodare_core::settings::{Never, PauseAfter};
use kodare_core::tasks::agents_of;
use kodare_core::tasks::board::{self, is_one_of, Board};
use kodare_core::tasks::model::{Assignee, Status};
use kodare_core::tasks::rules::TaskRules;
use kodare_core::xdg;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::agent::hears;
use crate::pty::followers::at_rest;
use crate::pty::hooks::ClaudeStatus;
use crate::terminals::Terminals;
use crate::usage_control::UsageControlView;
use crate::usage_rules_hook::Agents;
use crate::usage_tick::Open;

/// In a row, without the user.
pub const MOST: u32 = 10;

/// What a project's Claude Code can do now, by the task list: the tasks' ids.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Work {
    /// Also its parallel agents', each named with its agent.
    pub in_progress: Vec<String>,
    pub next: Option<String>,
    /// Of tasks in progress, for the main session and for each parallel agent.
    pub limit: u32,
}

impl Work {
    /// None without a task list. The next is the first of the backlog that is Claude Code's, when the limit lets it start.
    pub fn of(root: &Path, project: &Uuid, rules: &TaskRules) -> Option<Self> {
        let aiws = aiws::context(root, project).status;
        if aiws.state != Folder::Ok {
            return None;
        }
        let now = SystemTime::now();
        let board = board::derive(&aiws.canonical, Path::new("tasks"), now).ok()?;
        (!board.tasks.is_empty())
            .then(|| Self::on(&board, rules.in_progress_per_agent, &agents_of(root)))
    }

    fn on(board: &Board, limit: u32, agents: &[String]) -> Self {
        let in_progress = board.in_progress_of(Assignee::Claude).map(|t| {
            let agent = t.task.agent().filter(|a| is_one_of(a, agents));
            agent.map_or_else(
                || t.task.id.clone(),
                |a| format!("{} (agent {a})", t.task.id),
            )
        });
        let todo = board
            .tasks
            .iter()
            .map(|t| &t.task)
            .find(|t| t.status == Status::Todo && t.assignee == Assignee::Claude);
        let more = board.in_progress_for(None, agents).count() < limit as usize;
        Work {
            in_progress: in_progress.collect(),
            next: todo.filter(|_| more).map(|t| t.id.clone()),
            limit,
        }
    }

    fn line(&self) -> Option<String> {
        let going = (!self.in_progress.is_empty())
            .then(|| format!("In progress: {}.", self.in_progress.join(", ")));
        let next = self.next.as_ref().map(|id| {
            let limit = self.limit;
            format!("Next: {id} (at most {limit} in progress for you, and as many for each parallel agent).")
        });
        let work: Vec<String> = going.into_iter().chain(next).collect();
        (!work.is_empty()).then(|| {
            format!(
                "Kodare: keep going: the user is away, and this answers and approves nothing for them. {} Go on with what \
                 does not wait for the user; if all of it does, say what for and stop.",
                work.join(" ")
            )
        })
    }
}

/// The last time a project's Claude Code was asked, and how often since the user was here.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asked {
    at: Option<i64>,
    pub(crate) in_row: u32,
}

impl Asked {
    /// The line was given.
    pub fn given(&mut self, now: i64) {
        self.at = Some(now);
        self.in_row += 1;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// It is asked now.
    Ask,
    /// The user has it off, or does not trust the project.
    Off,
    /// It works or asks, something of its runs in the background, the user is here, or it was not quiet long enough.
    NotYet,
    /// It was asked, and did nothing but answer.
    NothingCame,
    /// As often as it may be.
    Most,
    /// The usage or the computer lets no work start.
    Usage,
    /// The project has no task list.
    NoTasks,
    /// No task is left that it can take.
    Done,
}

/// For the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepGoing {
    pub why: Why,
    /// With [`Why::Ask`].
    pub line: Option<String>,
    pub asked_at: Option<i64>,
    pub in_row: u32,
}

pub struct Now<'a> {
    /// `claude.keepGoingAfterMinutes`; off in a project the user does not trust.
    pub after: PauseAfter,
    pub status: &'a ClaudeStatus,
    pub agents: &'a Agents,
    /// The user's last key or click in Kodare, or when its window went.
    pub user_at: i64,
    pub usage: &'a UsageControlView,
    /// ms since the epoch.
    pub now: i64,
}

/// At rest, and it was given work before.
fn may_go_on(s: &ClaudeStatus) -> bool {
    at_rest(s) && s.prompts > 0 && !s.unhooked
}

/// `work`: looked for only when all else says yes; None without a task list.
pub fn look(asked: &mut Asked, at: &Now, work: impl FnOnce() -> Option<Work>) -> KeepGoing {
    let user = at.user_at.max(at.agents.user);
    if asked.at.is_some_and(|a| user > a) {
        *asked = Asked::default();
    }
    let mut line = None;
    let why = 'why: {
        let PauseAfter::Minutes(minutes) = at.after else {
            break 'why Why::Off;
        };
        let quiet = at.now - user.max(at.status.at.unwrap_or(at.now));
        if !may_go_on(at.status) || quiet < i64::from(minutes) * 60_000 {
            break 'why Why::NotYet;
        }
        if asked.at.is_some_and(|a| at.agents.acted <= a) {
            break 'why Why::NothingCame;
        }
        if asked.in_row >= MOST {
            break 'why Why::Most;
        }
        if at.usage.holds() {
            break 'why Why::Usage;
        }
        let Some(mut work) = work() else {
            break 'why Why::NoTasks;
        };
        if at.usage.in_force.no_new_task {
            work.next = None;
            if work.in_progress.is_empty() {
                break 'why Why::Usage;
            }
        }
        line = work.line();
        if line.is_some() {
            Why::Ask
        } else {
            Why::Done
        }
    };
    KeepGoing {
        why,
        line,
        asked_at: asked.at,
        in_row: asked.in_row,
    }
}

/// None: no agent that can be told something runs in the project.
pub fn of_project(
    terminals: &Terminals,
    project: &Open,
    usage: &UsageControlView,
    user_at: i64,
    asked: &mut Asked,
    now: i64,
) -> Option<KeepGoing> {
    let session = terminals.stated(&project.id)?;
    let status = terminals.claude_status(&session).ok()??;
    if !hears(terminals.agent_in(&project.id)?, Some(&status)) {
        return None;
    }
    let agents = terminals.agents(&session).unwrap_or_default();
    let config = xdg::config_dir();
    let settings = kodare_core::settings::load(config.as_deref(), Some(&project.root)).settings;
    let trusted = is_trusted(config.as_deref(), &project.uuid, &project.root);
    let at = Now {
        after: if trusted {
            settings.claude.keep_going_after_minutes
        } else {
            PauseAfter::Never(Never::Off)
        },
        status: &status,
        agents: &agents,
        user_at,
        usage,
        now,
    };
    let work = || Work::of(&project.root, &project.uuid, &settings.tasks);
    Some(look(asked, &at, work))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude_hooks::ClaudeState;
    use kodare_core::agent::AgentId;
    use kodare_core::usage_rules::{InForce, Mode};

    const MINUTE: i64 = 60_000;
    const NOW: i64 = 1_800_000_000_000;

    struct World {
        after: PauseAfter,
        status: ClaudeStatus,
        agents: Agents,
        user_at: i64,
        usage: UsageControlView,
        work: Option<Work>,
        asked: Asked,
        now: i64,
    }

    /// Quiet for five minutes, with the user away and work left.
    fn world() -> World {
        World {
            after: PauseAfter::Minutes(5),
            status: ClaudeStatus {
                state: ClaudeState::Idle,
                event: Some("Stop".into()),
                detail: None,
                session_id: Some("s".into()),
                background_tasks: Some(0),
                scheduled: false,
                prompts: 1,
                at: Some(NOW - 5 * MINUTE),
                usage: None,
                unhooked: false,
                started_at: None,
                interrupted: None,
            },
            agents: Agents::default(),
            user_at: NOW - 6 * MINUTE,
            usage: UsageControlView {
                agent: AgentId::Claude,
                mode: Mode::Enforce,
                captured_at: None,
                in_force: InForce::none(),
                until: None,
                ignore_until: None,
                held: None,
                agents: 0,
                own_max: None,
                computer: None,
                switch: None,
                kept: Vec::new(),
            },
            work: Some(Work {
                in_progress: vec!["TASK-000001".into()],
                next: Some("TASK-000002".into()),
                limit: 3,
            }),
            asked: Asked::default(),
            now: NOW,
        }
    }

    impl World {
        fn look(&mut self) -> KeepGoing {
            let now = Now {
                after: self.after,
                status: &self.status,
                agents: &self.agents,
                user_at: self.user_at,
                usage: &self.usage,
                now: self.now,
            };
            look(&mut self.asked, &now, || self.work.clone())
        }

        fn why(&mut self) -> Why {
            self.look().why
        }

        /// Asked, and quiet again long enough; `works`: it did something meanwhile.
        fn turn(&mut self, works: bool) {
            assert_eq!(self.why(), Why::Ask);
            self.asked.given(self.now);
            if works {
                self.agents.acted = self.now + MINUTE;
            }
            self.status.at = Some(self.now + 2 * MINUTE);
            self.now += 7 * MINUTE;
        }
    }

    #[test]
    fn it_asks_only_when_everything_holds() {
        type Change = fn(&mut World);
        let cases: [(&str, Change, Why); 5] = [
            ("off", |w| w.after = PauseAfter::Never(Never::Off), Why::Off),
            (
                "the user is here",
                |w| w.user_at = w.now - MINUTE,
                Why::NotYet,
            ),
            (
                "not at rest",
                |w| w.status.state = ClaudeState::Busy,
                Why::NotYet,
            ),
            (
                "the computer is short",
                |w| {
                    w.usage.computer = Some(crate::usage_computer::ComputerRule {
                        resource: kodare_core::computer::Resource::Memory,
                        stops: true,
                        ignored: false,
                    });
                },
                Why::Usage,
            ),
            (
                "only new work is left, and none may start",
                |w| {
                    w.usage.in_force.no_new_task = true;
                    w.work.as_mut().unwrap().in_progress.clear();
                },
                Why::Usage,
            ),
        ];
        for (what, change, expected) in cases {
            let mut w = world();
            change(&mut w);
            let seen = w.look();
            assert_eq!((seen.why, seen.line), (expected, None), "{what}");
        }
        let mut w = world();
        w.usage.in_force.no_new_task = true;
        assert!(!w.look().line.unwrap().contains("Next:"));
    }

    #[test]
    fn an_answer_without_work_ends_it_until_the_user_is_back() {
        let mut w = world();
        w.turn(false);
        assert_eq!(w.why(), Why::NothingCame);
        w.user_at = w.now;
        assert_eq!(w.why(), Why::NotYet);
        w.now += 5 * MINUTE;
        assert_eq!(w.why(), Why::Ask);
    }

    #[test]
    fn work_lets_it_go_on_ten_times_and_the_user_starts_it_anew() {
        let mut w = world();
        for n in 0..10 {
            assert_eq!(w.look().in_row, n);
            w.turn(true);
        }
        assert_eq!(w.why(), Why::Most);
        w.agents.user = w.now;
        w.now += 5 * MINUTE;
        assert_eq!((w.why(), w.look().in_row), (Why::Ask, 0));
    }
}
