//! The usage rules put to the figures there are, for each project in which Claude Code runs: by the window every few
//! seconds, and by the service while no window has the terminals.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::Duration;

use kodare_core::agent::AgentId;
use kodare_core::sync::lock;
use kodare_core::usage_rules::{AfterReset, Figures, Limits};
use uuid::Uuid;

use crate::claude_hooks::ClaudeState;
use crate::computer::Computer;
use crate::error::{AppError, AppResult};
use crate::pty::hooks::ClaudeStatus;
use crate::terminals::Terminals;
use crate::usage_computer::{self, Running, Seen};
use crate::usage_control::{force_for, step, HeldView, Session, UsageControl, UsageControlView};
use crate::usage_model::{Look, Running as RunsNow, Switch};
use crate::usage_rules_hook::Agents;

pub const TICK: Duration = Duration::from_secs(3);

pub struct Open {
    /// The terminals' name for the project.
    pub id: String,
    pub uuid: Uuid,
    pub root: PathBuf,
}

#[derive(Clone, Copy)]
pub struct Keeper<'a> {
    pub terminals: &'a Terminals,
    pub control: &'a UsageControl,
    pub computer: &'a Computer,
    /// ms since the epoch.
    pub now: i64,
}

/// None when its own statusline has not said.
fn runs_now(status: &ClaudeStatus) -> Option<RunsNow> {
    let usage = status.usage.as_ref()?;
    let own = usage.session_id.is_none() || usage.session_id == status.session_id;
    (own && !status.unhooked && status.state != ClaudeState::Ended).then(|| RunsNow {
        model: usage.model.clone(),
        effort: usage.effort.clone(),
        at: usage.captured_at,
    })
}

fn figures_now(control: &UsageControl, agent: AgentId, now: i64) -> Option<Figures> {
    let snapshot = crate::agent::usage(agent, control.runtime.as_deref())?;
    Some(control.take(agent, &snapshot, now))
}

impl Keeper<'_> {
    /// The projects with a Claude Code that has Kodare's hooks.
    fn hooked(&self) -> BTreeSet<String> {
        self.terminals
            .hooked()
            .into_iter()
            .map(|(_, project)| project)
            .collect()
    }

    /// What is in force in each. `find`: None for a project that was closed. `shown`: the project the user has in front.
    pub fn tick(
        &self,
        open: &BTreeSet<String>,
        shown: Option<&str>,
        find: impl Fn(&str) -> Option<Open>,
    ) -> Vec<(Open, UsageControlView)> {
        let ids = self.hooked();
        self.look_at_computer(&ids, shown);
        let open = ids.iter().filter_map(|id| find(id)).filter_map(|project| {
            // One closed meanwhile needs nothing.
            let still = || {
                find(&project.id)
                    .map(|_| ())
                    .ok_or(AppError::UnknownProject)
            };
            let view = self.look(&project, open, still).ok()?;
            Some((project, view))
        });
        open.collect()
    }

    /// `open`: every open project's UUID; `still`: an error once the project was closed.
    pub fn look(
        &self,
        project: &Open,
        open: &BTreeSet<String>,
        still: impl FnOnce() -> AppResult<()>,
    ) -> AppResult<UsageControlView> {
        let Keeper {
            terminals,
            control,
            now,
            ..
        } = *self;
        let Open { id, uuid, root } = project;
        let config = control.config.as_deref();
        let settings = kodare_core::settings::load(config, Some(root)).settings;
        let agent = control.agent_now(uuid, terminals.agent_in(id), settings.terminal.agent);
        let claude = settings.claude;
        let rules = claude.usage_rules.of(agent.abilities());
        let own_max = claude.max_agents.limit();
        let trusted = kodare_core::project_trust::is_trusted(config, uuid, root);
        let figures = figures_now(control, agent, now);
        let ids: Vec<String> = terminals
            .hooked()
            .into_iter()
            .filter(|(_, project)| project == id)
            .map(|(session, _)| session)
            .collect();
        // Asked before the state is held: the service may take its time.
        let ran: Vec<(ClaudeStatus, Agents)> = ids
            .iter()
            .filter_map(|s| {
                let status = terminals.claude_status(s).ok()??;
                Some((status, terminals.agents(s).unwrap_or_default()))
            })
            .collect();
        let running: usize = ran.iter().map(|(_, agents)| agents.count()).sum();
        let runs = ran.iter().find_map(|(status, _)| runs_now(status));
        let short = lock(&control.room).asks(id);
        let others = control.others(uuid, open);
        let view = control.with(uuid, |entry| {
            // Closed meanwhile: nothing of it is remembered again.
            still()?;
            let (mode, force) = force_for(entry, &rules, figures.as_ref(), now);
            let revision = Limits::of(mode, &force)
                .own(own_max)
                .short(short.clone())
                .revision();
            let sessions: Vec<Session> = ran
                .iter()
                .map(|(status, agents)| Session::of(status, agents, &revision))
                .collect();
            let (mode, force, held) = step(entry, &rules, figures.as_ref(), &sessions, now);
            let main = Look {
                chosen: &force.main,
                running: runs.as_ref(),
                saved: &crate::claude_settings::saved_model,
                others: &others,
                now,
            };
            let switch = entry.main.step(&main);
            let kept = entry.main.kept(&main);
            let limits = Limits {
                switch_to: entry.main.switch_to(),
                ..Limits::of(mode, &force).own(own_max).short(short)
            };
            for s in &ids {
                let room = lock(&control.fits).get(s).cloned();
                let limits = Limits {
                    room,
                    ..limits.clone()
                };
                match terminals.set_limits(s, &limits) {
                    // One that ended meanwhile needs nothing.
                    Ok(()) | Err(AppError::UnknownSession) => {}
                    Err(e) => crate::diag_warn!(
                        "usage",
                        "kodare: a terminal was not told what the usage rules allow: {e}"
                    ),
                }
            }
            // The worklog of a project the user does not trust is not followed without asking.
            let held = held.map(|h| HeldView {
                action: if trusted {
                    h.action
                } else {
                    h.action.max(AfterReset::Ask)
                },
                ..h
            });
            let mut room = lock(&control.room);
            let held = room.held(id, &sessions, held, force.main_stops);
            AppResult::Ok(UsageControlView {
                agent,
                mode: rules.mode,
                captured_at: figures.as_ref().map(|f| f.captured_at),
                until: force.first_reset(),
                in_force: force,
                ignore_until: entry.ignore_until,
                held,
                agents: 0,
                own_max,
                computer: room.view(id),
                switch,
                kept,
            })
        })?;
        Ok(UsageControlView {
            agents: u32::try_from(running).unwrap_or(u32::MAX),
            ..view
        })
    }

    /// Claude Code was told to go on with what was held.
    pub fn resumed(&self, project: &Open) {
        let control = self.control;
        control.with(&project.uuid, |e| e.held = None);
        lock(&control.room).resumed(&project.id);
    }

    /// Its main session was given `switch`.
    pub fn switched(&self, project: &Open, open: &BTreeSet<String>, switch: &Switch) {
        let control = self.control;
        control.switched(&project.uuid, switch.kind, &switch.to, open, self.now);
    }

    /// All projects at once. Costs nothing without a Claude Code or with the rule off.
    fn look_at_computer(&self, ids: &BTreeSet<String>, shown: Option<&str>) {
        let Keeper {
            terminals,
            control,
            computer,
            ..
        } = *self;
        let on = || {
            let settings = kodare_core::settings::load(control.config.as_deref(), None).settings;
            settings.claude.usage_rules.computer
        };
        let seen: Option<Seen> = (!ids.is_empty() && on())
            .then(|| computer.level(terminals))
            .flatten();
        let mut running: Vec<Running> = ids
            .iter()
            .map(|project| Running {
                project: project.clone(),
                agents: 0,
                busy: false,
            })
            .collect();
        let mut sessions = Vec::new();
        // Who runs what is asked for only where it decides something.
        if seen.is_some() {
            for (session, project) in terminals.hooked() {
                let Some(r) = running.iter_mut().find(|r| r.project == project) else {
                    continue;
                };
                let agents = terminals.agents(&session).unwrap_or_default();
                r.agents += u32::try_from(agents.count()).unwrap_or(u32::MAX);
                let status = terminals.claude_status(&session).ok().flatten();
                r.busy |= status.is_some_and(|s| s.state == ClaudeState::Busy);
                sessions.push((session, project));
            }
        }
        lock(&control.room).step(seen, &running, shown);
        let heavy = seen.and_then(|_| computer.heavy());
        let mut told = lock(&control.heavy);
        if told.as_ref() != Some(&heavy) {
            crate::heavy_hook::publish(control.runtime.as_deref(), heavy.as_ref());
            *told = Some(heavy);
        }
        drop(told);
        *lock(&control.fits) = seen
            .and_then(|_| computer.room())
            .map(|room| {
                let more = usage_computer::divided(room.more, &running, shown);
                sessions
                    .into_iter()
                    .map(|(id, project)| {
                        let fits = usage_computer::room_for(&room, &id, more[&project]);
                        (id, fits)
                    })
                    .collect()
            })
            .unwrap_or_default();
    }
}
