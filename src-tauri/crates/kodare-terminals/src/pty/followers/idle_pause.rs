//! Asks a Claude Code that has been idle for a while once to save its status, so that Kodare can be closed safely.
//! `prompts` counts what was asked of it but Kodare's own lines: when it rises, or at any event after the pause's own
//! turn (a `!` command runs a turn without a prompt), the pause is over. Without Kodare's hooks nothing is known, so
//! nothing is asked. All times are ms since the epoch.

use kodare_core::settings::PauseAfter;
use serde::{Deserialize, Serialize};

use super::{at_rest, Given};
use crate::claude_hooks::{ClaudeState, Last};
use crate::pty::hooks::ClaudeStatus;

const RETRY_MS: i64 = 5000;
const MINUTE_MS: i64 = 60_000;

/// A project as it is now.
pub struct Seen<'a> {
    /// None: it does not run or has no hooks.
    pub status: Option<&'a ClaudeStatus>,
    pub last_input: Option<i64>,
    /// None while unknown. Read from the settings, so asked for only when it decides.
    pub after: &'a dyn Fn() -> Option<PauseAfter>,
    pub held_by_usage: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pause {
    session: Option<String>,
    prompts: u32,
    /// The worklog before it, until the pause's turn ended.
    before: Option<Option<String>>,
    /// The last event when it was asked, and the one that ended its turn.
    at: i64,
    ended_at: Option<i64>,
    /// A key of the user's after it may be work.
    asked_at: i64,
    /// When it was seen to have saved, with nothing seen to be done since.
    saved: Option<i64>,
}

impl Pause {
    /// The same session, nothing asked since, no event after the pause's turn.
    fn stands(&self, s: &ClaudeStatus) -> bool {
        s.session_id == self.session
            && s.prompts == self.prompts
            && self.ended_at.is_none_or(|end| s.at == Some(end))
    }

    fn untouched(&self, s: &ClaudeStatus, last_input: Option<i64>) -> bool {
        at_rest(s) && last_input.unwrap_or(0) <= self.asked_at
    }
}

#[derive(Default)]
pub struct IdlePause {
    pause: Option<Pause>,
    tried: Option<i64>,
}

impl IdlePause {
    /// True: ask it now, and tell [`Self::asked`]. `written`: whether the worklog is another than it was.
    pub fn look(
        &mut self,
        seen: &Seen,
        now: i64,
        written: impl FnOnce(Option<&str>) -> bool,
    ) -> bool {
        if !self.pausing(seen.status) {
            self.pause = None;
        }
        let Some(s) = seen.status.filter(|s| !s.unhooked) else {
            return false;
        };
        if let Some(pause) = &mut self.pause {
            let untouched = pause.untouched(s, seen.last_input);
            if !untouched {
                pause.saved = None;
            }
            let ended = s.state == ClaudeState::Idle
                && matches!(s.last(), Some(Last::Done | Last::Failed))
                && s.at.is_some_and(|at| at > pause.at);
            if ended {
                if let Some(before) = pause.before.take() {
                    pause.ended_at = s.at;
                    // It failed or left something: not saved, and not asked again.
                    if untouched && written(before.as_deref()) {
                        pause.saved = Some(now);
                    }
                }
            }
            return false;
        }
        let Some(at) = s.at else {
            return false;
        };
        let quiet = now - at.max(seen.last_input.unwrap_or(0));
        let long_enough = || match (seen.after)() {
            Some(PauseAfter::Minutes(after)) => quiet >= i64::from(after) * MINUTE_MS,
            _ => false,
        };
        let ask = at_rest(s)
            && s.prompts > 0
            && quiet >= MINUTE_MS
            && !seen.held_by_usage
            && self.tried.is_none_or(|tried| now - tried >= RETRY_MS)
            && long_enough();
        if ask {
            self.tried = Some(now);
        }
        ask
    }

    /// `s` and `at`: as of the look that said to ask; `before`: the worklog then.
    pub fn asked(&mut self, s: &ClaudeStatus, at: i64, given: Given, before: Option<String>) {
        if given == Given::Refused {
            return;
        }
        self.pause = Some(Pause {
            session: s.session_id.clone(),
            prompts: s.prompts,
            before: Some(before),
            at: s.at.unwrap_or(0),
            ended_at: None,
            asked_at: at,
            saved: None,
        });
    }

    /// With the pause that another follower asked for.
    pub fn since(pause: Option<Pause>) -> Self {
        Self { pause, tried: None }
    }

    pub fn pause(&self) -> Option<&Pause> {
        self.pause.as_ref()
    }

    /// When it was saved by a pause, with nothing seen to be done since.
    pub fn saved(&self) -> Option<i64> {
        self.pause.as_ref().and_then(|p| p.saved)
    }

    /// What it does now is the pause's.
    pub fn pausing(&self, status: Option<&ClaudeStatus>) -> bool {
        self.pause
            .as_ref()
            .zip(status)
            .is_some_and(|(p, s)| p.stands(s))
    }

    /// Saved, and by the status now nothing was done or typed since: a close has nothing to ask.
    pub fn safe(&self, status: Option<&ClaudeStatus>, last_input: Option<i64>) -> bool {
        self.saved().is_some()
            && self
                .pause
                .as_ref()
                .zip(status)
                .is_some_and(|(p, s)| p.stands(s) && p.untouched(s, last_input))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::table;
    use super::*;
    use crate::pty::cases;

    const CASES: &str = include_str!("idle_pause.cases.json");
    const START: i64 = 1_800_000_000_000;

    fn ms(seconds: i64) -> i64 {
        START + seconds * 1000
    }

    #[test]
    fn a_quiet_project_is_asked_once_to_save_and_is_then_safe_to_close() {
        let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
        for case in &cases {
            let name = case["name"].as_str().unwrap();
            let after = case.get("after").map_or(json!(10), Value::clone);
            let after: Option<PauseAfter> = serde_json::from_value(after).unwrap();
            let mut pause = IdlePause::default();
            let first = json!({"held": false, "written": true, "given": "typed", "lastInput": null, "status": {
                "state": "idle", "event": "Stop", "sessionId": "s1", "backgroundTasks": 0, "scheduled": false,
                "prompts": 3, "at": 0, "unhooked": false,
            }});
            for step in table::steps(case, &first) {
                let status = cases::status(&step["status"]).map(|s| ClaudeStatus {
                    at: s.at.map(ms),
                    ..s
                });
                let seen = Seen {
                    status: status.as_ref(),
                    last_input: step["lastInput"].as_i64().map(ms),
                    after: &|| after,
                    held_by_usage: step["held"].as_bool().unwrap(),
                };
                let now = ms(step["at"].as_i64().unwrap());
                let written = |before: Option<&str>| {
                    assert_eq!(before, Some("before"));
                    step["written"].as_bool().unwrap()
                };
                let asks = !step.contains_key("look") && pause.look(&seen, now, written);
                if asks {
                    let given = table::given(&step["given"]);
                    pause.asked(seen.status.unwrap(), now, given, Some("before".into()));
                }
                let is = json!({
                    "asks": asks,
                    "saved": pause.saved().map(|at| (at - START) / 1000),
                    "safe": pause.safe(seen.status, seen.last_input),
                    "pausing": pause.pausing(seen.status),
                });
                table::check(&step, &is, &json!({ "asks": false }), name);
            }
        }
    }
}
