//! The user's rules for the 5-hour and the 7-day quota, and what they put in force for given figures. No files, no
//! clock: the app asks [`in_force`], and Claude Code's hook reads the resulting [`Limits`]. An action, a model and an
//! effort hold from the row that names them up, so no higher percent is ever milder than a lower one. A computer
//! short of something ([`Shortage`]) is one more reason for the same actions.

use serde::{Deserialize, Serialize};

use crate::agent::Abilities;
use crate::computer::{Level, Resource};

pub const MAX_ROWS: usize = 12;
pub const MAX_AGENTS: u32 = 50;
/// Figures older than this without a reset time say nothing any more.
pub const OLD_MS: i64 = 15 * 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Off,
    Advise,
    /// Told, and new agents and tasks are refused.
    Enforce,
}

/// `claude.maxAgents`, whatever the usage: a number up to [`MAX_AGENTS`], or `"none"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MaxAgents {
    AtMost(u32),
    Unlimited(Unlimited),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Unlimited {
    #[serde(rename = "none")]
    None,
}

impl MaxAgents {
    pub const NONE: Self = Self::Unlimited(Unlimited::None);

    pub fn limit(self) -> Option<u32> {
        match self {
            Self::AtMost(n) => Some(n),
            Self::Unlimited(_) => None,
        }
    }

    /// What a project's `own` sets over this. Not `trusted`: it may have come with a repository and
    /// only lowers it.
    pub fn with(self, own: Self, trusted: bool) -> Self {
        let count = |max: Self| max.limit().unwrap_or(u32::MAX);
        if trusted || count(own) < count(self) {
            own
        } else {
            self
        }
    }
}

/// What happens once a quota that held the project has been reset. Ordered: the more careful one is greater.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AfterReset {
    Resume,
    Ask,
    Nothing,
}

/// As Claude Code's `/model`, `/effort` and `Agent` take them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Runs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

impl Runs {
    pub fn is_empty(&self) -> bool {
        self.model.is_none() && self.effort.is_none()
    }

    fn problem(&self) -> Option<String> {
        // Typed into the terminal, so plain. "default" and "auto" name nothing an agent can be started with.
        let usable = |v: &String| {
            (1..=64).contains(&v.len())
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-._[]".contains(&b))
                && v != "default"
                && v != "auto"
        };
        let mut all = self.model.iter().chain(&self.effort);
        all.find(|v| !usable(v))
            .map(|v| format!("must not name the model or effort {v:?}: leave it out instead"))
    }

    /// Whether `asked`, an alias or a full id, is a cheaper model than the one chosen. By family: one not known here is
    /// never taken as cheaper.
    pub fn is_dearer_than(&self, asked: &str) -> bool {
        let price = |model: &str| {
            ["haiku", "sonnet", "opus", "fable"]
                .iter()
                .position(|family| model.to_ascii_lowercase().contains(family))
        };
        match (price(asked), self.model.as_deref().and_then(price)) {
            (Some(asked), Some(chosen)) => asked < chosen,
            _ => false,
        }
    }

    /// `model "sonnet" and effort "low"`.
    fn text(&self) -> String {
        let model = self.model.iter().map(|m| format!("model \"{m}\""));
        let effort = self.effort.iter().map(|e| format!("effort \"{e}\""));
        model.chain(effort).collect::<Vec<_>>().join(" and ")
    }
}

/// From `from` percent used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Row {
    pub from: u32,
    pub max_agents: u32,
    #[serde(default, skip_serializing_if = "Runs::is_empty")]
    pub main: Runs,
    #[serde(default, skip_serializing_if = "Runs::is_empty")]
    pub agents: Runs,
}

/// Each action names the `from` of the row it begins at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaRules {
    pub rows: Vec<Row>,
    pub no_new_agents: u32,
    pub agents_finish: u32,
    pub no_new_task: u32,
    pub main_stops: u32,
    pub after_reset: AfterReset,
}

/// `claude.usageRules`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct UsageRules {
    pub mode: Mode,
    /// Whether a computer short of memory or processor holds Claude Code back.
    pub computer: bool,
    pub five_hour: QuotaRules,
    pub seven_day: QuotaRules,
}

fn rows(list: &[(u32, u32)]) -> Vec<Row> {
    list.iter()
        .map(|&(from, max_agents)| Row {
            from,
            max_agents,
            main: Runs::default(),
            agents: Runs::default(),
        })
        .collect()
}

impl Default for UsageRules {
    fn default() -> Self {
        Self {
            mode: Mode::Enforce,
            computer: true,
            five_hour: QuotaRules {
                rows: rows(&[(0, 10), (70, 2), (85, 0), (97, 0)]),
                no_new_agents: 85,
                agents_finish: 85,
                no_new_task: 85,
                main_stops: 97,
                after_reset: AfterReset::Resume,
            },
            seven_day: QuotaRules {
                rows: rows(&[(0, 10), (75, 2), (90, 2), (95, 0), (98, 0)]),
                no_new_agents: 90,
                agents_finish: 95,
                no_new_task: 90,
                main_stops: 98,
                after_reset: AfterReset::Resume,
            },
        }
    }
}

impl QuotaRules {
    /// None when they can be used.
    pub fn problem(&self) -> Option<String> {
        let r = &self.rows;
        if r.is_empty() || r.len() > MAX_ROWS {
            return Some(format!("must have 1 to {MAX_ROWS} rows"));
        }
        if r[0].from != 0 {
            return Some("must have a first row from 0 %".into());
        }
        if r.iter().any(|x| x.from > 100) {
            return Some("must have percents from 0 to 100".into());
        }
        if r.iter().any(|x| x.max_agents > MAX_AGENTS) {
            return Some(format!("must allow at most {MAX_AGENTS} agents"));
        }
        if let Some(p) = r
            .iter()
            .find_map(|x| x.main.problem().or_else(|| x.agents.problem()))
        {
            return Some(p);
        }
        for w in r.windows(2) {
            if w[1].from <= w[0].from {
                return Some("must have rows with rising percents, each once".into());
            }
            if w[1].max_agents > w[0].max_agents {
                return Some(format!(
                    "must not allow more agents from {} % than from {} %",
                    w[1].from, w[0].from
                ));
            }
        }
        for (name, at) in [
            ("noNewAgents", self.no_new_agents),
            ("agentsFinish", self.agents_finish),
            ("noNewTask", self.no_new_task),
            ("mainStops", self.main_stops),
        ] {
            if !r.iter().any(|x| x.from == at) {
                return Some(format!(
                    "must begin {name} at the percent of one of its rows"
                ));
            }
        }
        if self.agents_finish < self.no_new_agents {
            return Some("must not ask agents to finish before it stops new ones".into());
        }
        if self.main_stops < self.no_new_task {
            return Some("must not stop the main session before new tasks".into());
        }
        None
    }
}

impl UsageRules {
    /// As they hold for an agent: the quotas' for one that tells its figures, a choice of model for one that has them.
    pub fn of(mut self, can: Abilities) -> Self {
        if !can.usage {
            self.mode = Mode::Off;
        }
        if !can.model {
            for row in self
                .five_hour
                .rows
                .iter_mut()
                .chain(&mut self.seven_day.rows)
            {
                row.main = Runs::default();
                row.agents = Runs::default();
            }
        }
        self
    }

    /// `fiveHour must …`; None when they can be used.
    pub fn problem(&self) -> Option<String> {
        let at = |name: &str, q: &QuotaRules| q.problem().map(|p| format!("{name} {p}"));
        at("fiveHour", &self.five_hour).or_else(|| at("sevenDay", &self.seven_day))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Quota {
    FiveHour,
    SevenDay,
}

impl Quota {
    fn name(self) -> &'static str {
        match self {
            Quota::FiveHour => "5-hour",
            Quota::SevenDay => "7-day",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Figure {
    pub percent: f64,
    /// Ms since the epoch.
    pub resets_at: Option<i64>,
}

/// As captured at `captured_at` (ms since the epoch).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Figures {
    pub captured_at: i64,
    pub five_hour: Option<Figure>,
    pub seven_day: Option<Figure>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaNow {
    pub percent: f64,
    /// None when unknown, or when it passed since the figures were captured.
    pub resets_at: Option<i64>,
    /// The `from` of the row in force.
    pub row: u32,
}

/// And the row that names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub value: String,
    pub quota: Quota,
    pub from: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub model: Option<Choice>,
    pub effort: Option<Choice>,
}

impl Choices {
    /// The row that begins at the higher percent decides; at the same percent the 7-day quota, the longer to wait
    /// for. Not the quota used most now: two that rise side by side would change places, and the model with them.
    fn add(&mut self, quota: Quota, rows: &[Row], percent: u32, of: impl Fn(&Row) -> &Runs) {
        for row in rows.iter().filter(|r| r.from <= percent) {
            let runs = of(row);
            for (now, value) in [
                (&mut self.model, &runs.model),
                (&mut self.effort, &runs.effort),
            ] {
                if let Some(value) = value {
                    if now.as_ref().is_none_or(|c| row.from >= c.from) {
                        *now = Some(Choice {
                            value: value.clone(),
                            quota,
                            from: row.from,
                        });
                    }
                }
            }
        }
    }

    fn runs(&self) -> Runs {
        let value = |c: &Option<Choice>| c.as_ref().map(|c| c.value.clone());
        Runs {
            model: value(&self.model),
            effort: value(&self.effort),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InForce {
    pub five_hour: Option<QuotaNow>,
    pub seven_day: Option<QuotaNow>,
    /// None when no figure says anything.
    pub max_agents: Option<u32>,
    pub no_new_agents: bool,
    pub agents_finish: bool,
    pub no_new_task: bool,
    pub main_stops: bool,
    /// Nothing where no row names it.
    pub main: Choices,
    pub agents: Choices,
    /// The quotas past their first row, or with an action in force.
    pub because: Vec<Quota>,
}

impl InForce {
    pub fn none() -> Self {
        Self {
            five_hour: None,
            seven_day: None,
            max_agents: None,
            no_new_agents: false,
            agents_finish: false,
            no_new_task: false,
            main_stops: false,
            main: Choices::default(),
            agents: Choices::default(),
            because: Vec::new(),
        }
    }

    fn of(&self, q: Quota) -> Option<QuotaNow> {
        match q {
            Quota::FiveHour => self.five_hour,
            Quota::SevenDay => self.seven_day,
        }
    }

    /// None when nothing is limited or no time is known.
    pub fn first_reset(&self) -> Option<i64> {
        self.because
            .iter()
            .filter_map(|q| self.of(*q)?.resets_at)
            .min()
    }

    /// The quotas that stop the main session, and when the last of them is reset (None: a time is unknown). A quota
    /// that only limits the agents does not keep stopped work waiting.
    pub fn stopping(&self, rules: &UsageRules) -> (Vec<Quota>, Option<i64>) {
        let quotas: Vec<Quota> = [
            (Quota::FiveHour, rules.five_hour.main_stops),
            (Quota::SevenDay, rules.seven_day.main_stops),
        ]
        .into_iter()
        .filter(|(q, at)| self.main_stops && self.of(*q).is_some_and(|n| n.row >= *at))
        .map(|(q, _)| q)
        .collect();
        let resets: Option<Vec<i64>> = quotas.iter().map(|q| self.of(*q)?.resets_at).collect();
        (quotas, resets.and_then(|all| all.into_iter().max()))
    }
}

/// The percent that counts at `now`: 0 once its reset has passed, None for an old figure without a reset time. An old
/// one whose reset is still to come counts: usage only rises until then.
fn current(f: Option<Figure>, captured_at: i64, now: i64) -> Option<(f64, Option<i64>)> {
    let f = f.filter(|f| f.percent.is_finite())?;
    match f.resets_at {
        Some(at) if at <= now => Some((0.0, None)),
        Some(at) => Some((f.percent, Some(at))),
        None if now - captured_at > OLD_MS => None,
        None => Some((f.percent, None)),
    }
}

/// `now` in ms since the epoch.
pub fn in_force(rules: &UsageRules, figures: Option<&Figures>, now: i64) -> InForce {
    let mut out = InForce::none();
    let Some(figures) = figures else {
        return out;
    };
    for (quota, rules_of, figure) in [
        (Quota::FiveHour, &rules.five_hour, figures.five_hour),
        (Quota::SevenDay, &rules.seven_day, figures.seven_day),
    ] {
        let Some((percent, resets_at)) = current(figure, figures.captured_at, now) else {
            continue;
        };
        let Some(row) = rules_of
            .rows
            .iter()
            .rev()
            .find(|r| f64::from(r.from) <= percent)
            .or_else(|| rules_of.rows.first())
        else {
            continue;
        };
        let state = QuotaNow {
            percent,
            resets_at,
            row: row.from,
        };
        match quota {
            Quota::FiveHour => out.five_hour = Some(state),
            Quota::SevenDay => out.seven_day = Some(state),
        }
        if rules.mode == Mode::Off {
            continue;
        }
        out.max_agents = Some(
            out.max_agents
                .map_or(row.max_agents, |m| m.min(row.max_agents)),
        );
        out.main.add(quota, &rules_of.rows, row.from, |r| &r.main);
        out.agents
            .add(quota, &rules_of.rows, row.from, |r| &r.agents);
        let on = |from: u32| row.from >= from;
        let finish = on(rules_of.agents_finish);
        let stops = on(rules_of.main_stops);
        // An action implies the milder one of its pair, whatever the rows say.
        let no_agents = on(rules_of.no_new_agents) || finish;
        let no_task = on(rules_of.no_new_task) || stops;
        out.agents_finish |= finish;
        out.main_stops |= stops;
        out.no_new_agents |= no_agents;
        out.no_new_task |= no_task;
        if row.from > 0 || no_agents || no_task {
            out.because.push(quota);
        }
    }
    out
}

/// The most careful choice of the quotas in `because`.
pub fn after_reset(rules: &UsageRules, because: &[Quota]) -> AfterReset {
    because
        .iter()
        .map(|q| match q {
            Quota::FiveHour => rules.five_hour.after_reset,
            Quota::SevenDay => rules.seven_day.after_reset,
        })
        .max()
        .unwrap_or(AfterReset::Ask)
}

/// What a shortage asks of one session: no new agents, and with `stops` also that its agents finish, no task is
/// started, and the main session saves and waits.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortage {
    pub level: Level,
    pub resource: Resource,
    /// In tenths of a GB.
    pub left: u32,
    /// The agents that run in all open projects, and in how many of them.
    pub agents: u32,
    pub projects: u32,
    pub stops: bool,
}

impl Shortage {
    fn why(&self) -> String {
        let run = match (self.agents, self.projects) {
            (0, _) => String::new(),
            (1, _) => "1 agent runs".into(),
            (n, 1) => format!("{n} agents run in one project"),
            (n, p) => format!("{n} agents run in {p} projects"),
        };
        if self.resource == Resource::Processor {
            let run = Some(run).filter(|r| !r.is_empty());
            return format!(
                "the computer's processor has more to do than it can manage{}",
                run.map_or(String::new(), |r| format!(" ({r})"))
            );
        }
        let is = if self.level == Level::Critical {
            "almost out"
        } else {
            "short"
        };
        let and = if run.is_empty() { "" } else { ", " };
        format!(
            "the computer is {is} of memory ({}.{} GB left{and}{run})",
            self.left / 10,
            self.left % 10
        )
    }
}

/// How many agents there is memory for, in tenths of a GB. Asked about at each start; nobody is told beforehand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryRoom {
    /// The agents this session may have.
    pub up_to: u32,
    pub left: u32,
    /// What one uses.
    pub each: u32,
    /// What those that run, in every project, may still take of `left`.
    pub promised: u32,
}

/// The end of a [`Limits::revision`] by which the main session was asked to wait for the computer.
const WAITS: &str = ":stops";

pub fn waits_for_computer(revision: &str) -> bool {
    revision.ends_with(WAITS)
}

pub const LIMITS_VERSION: u32 = 1;

/// `<pty id>.limits.json`: what the app tells the hook of one Claude terminal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub version: u32,
    /// Refuse new agents and tasks; false: only tell.
    pub enforce: bool,
    /// The usage level's.
    pub max_agents: Option<u32>,
    /// The user's own (`claude.maxAgents`): always refused past it.
    #[serde(default)]
    pub own_max: Option<u32>,
    pub no_new_agents: bool,
    pub agents_finish: bool,
    pub no_new_task: bool,
    pub main_stops: bool,
    /// Which, percent used, reset (ms since the epoch).
    pub because: Vec<(Quota, u32, Option<i64>)>,
    /// Refused and asked for whatever `enforce` says.
    #[serde(default)]
    pub computer: Option<Shortage>,
    /// None: not known, or the user has the rule off.
    #[serde(default)]
    pub room: Option<MemoryRoom>,
    /// The user's choice, not advice: also when nothing is refused.
    #[serde(default)]
    pub agents: Runs,
    /// The model Kodare types now: Claude Code need not ask the user about that switch.
    #[serde(default)]
    pub switch_to: Option<String>,
}

/// Agents whose model and effort cannot be set as they start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unset {
    Workflow,
    Fork,
}

/// The [`Limits::revision`] while nothing beyond the first row is in force: said only to one who heard of a limit.
pub const NORMAL: &str = "normal";

fn in_text(ms: i64) -> String {
    let minutes = (ms.max(0) + 59_999) / 60_000;
    match (minutes / 1440, minutes / 60 % 24, minutes % 60) {
        (0, 0, m) => format!("{m} min"),
        (0, h, m) => format!("{h} h {m} min"),
        (d, h, _) => format!("{d} d {h} h"),
    }
}

fn at_most(max: u32) -> String {
    let agents = if max == 1 { "agent runs" } else { "agents run" };
    format!("at most {max} {agents} at the same time")
}

fn run(running: usize) -> String {
    format!("{running} {}", if running == 1 { "runs" } else { "run" })
}

impl Limits {
    pub fn of(mode: Mode, f: &InForce) -> Self {
        let because = f
            .because
            .iter()
            .filter_map(|q| {
                let now = match q {
                    Quota::FiveHour => f.five_hour,
                    Quota::SevenDay => f.seven_day,
                }?;
                // Rounded down: "100 %" only when it is.
                Some((*q, now.percent.clamp(0.0, 999.0) as u32, now.resets_at))
            })
            .collect();
        Self {
            version: LIMITS_VERSION,
            enforce: mode == Mode::Enforce,
            max_agents: f.max_agents,
            own_max: None,
            no_new_agents: f.no_new_agents,
            agents_finish: f.agents_finish,
            no_new_task: f.no_new_task,
            main_stops: f.main_stops,
            because,
            computer: None,
            room: None,
            agents: f.agents.runs(),
            switch_to: None,
        }
    }

    pub fn short(self, computer: Option<Shortage>) -> Self {
        Self { computer, ..self }
    }

    fn waits(&self) -> bool {
        self.computer.as_ref().is_some_and(|c| c.stops)
    }

    pub fn own(self, max: Option<u32>) -> Self {
        Self {
            own_max: max,
            ..self
        }
    }

    /// The lower of the usage level's and the user's own.
    fn max(&self) -> Option<u32> {
        self.max_agents.into_iter().chain(self.own_max).min()
    }

    /// Why agents of the kind `unset` are not started while a model or an effort is chosen for agents.
    pub fn unset_refusal(&self, unset: Unset) -> Option<String> {
        if !self.enforce || self.agents.is_empty() {
            return None;
        }
        let what = match unset {
            Unset::Workflow => {
                "a workflow cannot be held to that, so workflows are not started. Start the agents one by one instead."
            }
            Unset::Fork => {
                "a fork always runs as the main session does, so forks are not started. Start another type of agent \
                 instead."
            }
        };
        Some(format!(
            "Kodare's usage rules, set by the user: agents run with {} now, and {what}",
            self.agents.text()
        ))
    }

    /// Names what is in force: it changes when that changes, not with every percent.
    pub fn revision(&self) -> String {
        let mut own = self.own_max.map_or(String::new(), |m| format!("/{m}"));
        if !self.agents.is_empty() {
            let name = |v: &Option<String>| v.clone().unwrap_or_default();
            own.push_str(&format!(
                "@{},{}",
                name(&self.agents.model),
                name(&self.agents.effort)
            ));
        }
        if let Some(c) = &self.computer {
            own.push_str(match c.resource {
                Resource::Memory => "+memory",
                Resource::Processor => "+processor",
            });
            own.push_str(if c.stops { WAITS } else { "" });
        }
        if self.because.is_empty() {
            return format!("{NORMAL}{own}");
        }
        let max = self.max_agents.map_or("-".into(), |m| m.to_string());
        let on = |b: bool| if b { '1' } else { '0' };
        format!(
            "{max}:{}{}{}{}{own}",
            on(self.no_new_agents),
            on(self.agents_finish),
            on(self.no_new_task),
            on(self.main_stops)
        )
    }

    /// "the 5-hour quota is 86 % used and is reset in 2 h 10 min; the computer is short of memory (2.1 GB left)".
    fn why(&self, now: i64) -> String {
        let parts: Vec<String> = self
            .because
            .iter()
            .map(|(q, percent, resets)| {
                let reset = resets.map_or(String::new(), |at| {
                    format!(" and is reset in {}", in_text(at - now))
                });
                format!("the {} quota is {percent} % used{reset}", q.name())
            })
            .chain(self.computer.as_ref().map(Shortage::why))
            .collect();
        parts.join("; ")
    }

    /// Why a new agent, or a `workflow` of them, is refused while `running` agents run.
    pub fn agent_refusal(&self, running: usize, workflow: bool, now: i64) -> Option<String> {
        (self.enforce || self.computer.is_some())
            .then(|| self.usage_refusal(running, now))
            .flatten()
            .or_else(|| self.own_refusal(running, workflow))
            .or_else(|| self.room_refusal(running))
    }

    /// Before it starts, so that nothing needs to be stopped later.
    fn room_refusal(&self, running: usize) -> Option<String> {
        let room = self.room.as_ref().filter(|r| running >= r.up_to as usize)?;
        let gb = |tenths: u32| format!("{}.{} GB", tenths / 10, tenths % 10);
        let promised = if room.promised == 0 {
            String::new()
        } else {
            format!(
                ", and those that run may still take {} of that",
                gb(room.promised)
            )
        };
        let instead = if running == 0 {
            "The main session can do this work itself, or try again later."
        } else {
            "The main session can do this work itself, or start the agent when one of its own has ended."
        };
        Some(format!(
            "Kodare: there is no room in the computer's memory for another agent now: {} is left, an agent uses about \
             {}{promised}. {instead}",
            gb(room.left),
            gb(room.each)
        ))
    }

    /// A workflow's agents cannot be refused one by one, so under a maximum of the user's own none is started.
    fn own_refusal(&self, running: usize, workflow: bool) -> Option<String> {
        let max = self.own_max?;
        let what = if max == 0 {
            "no agents are started in this project. The main session does the work itself.".into()
        } else if workflow {
            format!(
                "{} in this project, and a workflow cannot be held to that, so \
                 workflows are not started. Start the agents one by one instead.",
                at_most(max)
            )
        } else if running >= max as usize {
            format!(
                "{} in this project, and {} now. The main session can do \
                 this work itself, or it waits until one has ended.",
                at_most(max),
                run(running)
            )
        } else {
            return None;
        };
        Some(format!("Kodare's settings, set by the user: {what}"))
    }

    fn usage_refusal(&self, running: usize, now: i64) -> Option<String> {
        let what = if self.no_new_agents || self.computer.is_some() {
            "no new agents are started now".to_owned()
        } else {
            let max = self.max_agents?;
            if running < max as usize {
                return None;
            }
            format!("{}, and {} now", at_most(max), run(running))
        };
        let why = self.why(now);
        let why = if why.is_empty() {
            String::new()
        } else {
            format!(", because {why}")
        };
        let instead = if self.computer.is_some() {
            "The main session can do this work itself if it is light, or it waits: Kodare says when there is room again."
        } else {
            "The main session can do this work itself, or it waits."
        };
        Some(format!(
            "Kodare's usage rules, set by the user: {what}{why}. {instead}"
        ))
    }

    pub fn task_refusal(&self, now: i64) -> Option<String> {
        ((self.enforce && self.no_new_task) || self.waits()).then(|| {
            format!(
                "Kodare's usage rules, set by the user: no new task is started now, because {}. The task in progress may be \
                 finished; the other kodare-task commands work as usual.",
                self.why(now)
            )
        })
    }

    /// What the main session is told when this comes into force.
    pub fn main_text(&self, now: i64) -> String {
        let most = self.max().map(|max| match (max, self.own_max) {
            (0, _) => "no agents or workflows are started".to_owned(),
            (_, None) => at_most(max),
            (_, Some(_)) => format!(
                "{}, and no workflows are started, since they cannot be held to that number",
                at_most(max)
            ),
        });
        let runs = (!self.agents.is_empty()).then(|| {
            let but = if self.enforce {
                ", and no workflows or forks are started, since they cannot be held to that"
            } else {
                ""
            };
            format!("new agents are started with {}{but}", self.agents.text())
        });
        if self.because.is_empty() && self.computer.is_none() {
            let own = most.filter(|_| self.own_max.is_some());
            let set: Vec<String> = own.into_iter().chain(runs).collect();
            if !set.is_empty() {
                let set = set.join("; ");
                return format!(
                    "Kodare's settings, set by the user for this project: {set}. No usage limit is in force now, and \
                     none for the computer's memory or processor: work that stopped for one can go on."
                );
            }
            return format!(
                "Kodare's usage rules: the earlier limits are lifted, also for the agents' model and effort, and work that \
                 stopped for them can go on.{}",
                self.max_agents.map_or(String::new(), |m| format!(
                    " At most {m} {} at the same time.",
                    if m == 1 { "agent" } else { "agents" }
                ))
            );
        }
        let mut parts = Vec::new();
        if self.no_new_agents || self.computer.is_some() {
            parts.push("no new agents or workflows are started".to_owned());
        } else {
            // Without an agent to start, what it would run with is nothing to know.
            parts.extend(most);
            parts.extend(runs.filter(|_| self.max() != Some(0)));
        }
        if self.agents_finish || self.waits() {
            parts.push(
                "running agents are asked to stop at a safe point with their work saved".to_owned(),
            );
        }
        if self.main_stops || self.waits() {
            parts.push(
                "the main session finishes the step it is on, saves its work (commit, task, the worklog's \"Current \
                 state\" with how to resume) and ends its turn; saving is always allowed"
                    .to_owned(),
            );
        } else if self.no_new_task {
            parts.push("the task in progress is finished, and no new one is started".to_owned());
        }
        let then = match &self.computer {
            None => "",
            Some(c) if c.stops => {
                " Whatever else this session started and can do without (servers, builds) is best ended too. Kodare ends \
                 nothing itself, and says when there is room again."
            }
            Some(_) => {
                " This holds in every open project. Agents that run may finish. Light work can go on; a large build or \
                 test run is better left until Kodare says that there is room again."
            }
        };
        format!(
            "Kodare's usage rules, set by the user for this project, because {}. In force now: {}.{then}",
            self.why(now),
            parts.join("; ")
        )
    }

    /// What a running agent is told; None while agents may go on.
    pub fn agent_text(&self, now: i64) -> Option<String> {
        (self.agents_finish || self.waits()).then(|| {
            format!(
                "Kodare's usage rules, set by the user for this project, because {}. In force now: running agents \
                 finish safely. That means: stop at the next safe point, save the work (commit it in a worktree of \
                 your own), and end with a report of what is done and what is left.",
                self.why(now)
            )
        })
    }
}
