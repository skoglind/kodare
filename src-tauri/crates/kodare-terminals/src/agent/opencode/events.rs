//! What opencode does, from the events of its server (`GET /api/event`), in the words that the hooks write. Every session on
//! that server belongs to the one terminal: the user's tabs, and below them opencode's own agents.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use crate::agent::claude::usage_rules::is_work;
use crate::claude_hooks::{ClaudeState, ASKED, BACKGROUND, RATE_LIMIT};
use crate::pty::claude_input::rules::NO_WORK;
use crate::pty::hooks::ClaudeStatus;

const SHELL: &str = "shell";
/// Its tools that change nothing.
const LOOKS: [&str; 6] = ["read", "glob", "grep", "question", "webfetch", "websearch"];

#[derive(Debug, Clone, Default)]
struct Session {
    /// It is an agent of another session's.
    below: bool,
    running: bool,
    /// The ids of the permissions and questions that wait for the user.
    asks: BTreeSet<String>,
    /// Commands that go on after their turn.
    shells: BTreeSet<String>,
    /// It was given something to do that has not begun.
    given: bool,
    /// Tool calls that are being written: id → the tool.
    calls: BTreeMap<String, String>,
}

/// How the last turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// There was none.
    Fresh,
    Done,
    Failed {
        quota: bool,
    },
    Stopped,
}

#[derive(Debug, Clone)]
pub struct Sessions {
    all: BTreeMap<String, Session>,
    /// The user's session that something last happened in.
    current: String,
    end: End,
    prompts: u32,
    /// ms since the epoch.
    at: i64,
    /// When Kodare last heard that work began, by its own clock.
    began: i64,
    /// When a tool that is no mere look was last called, by the same.
    acted: i64,
    /// The last prompt only had it save what it knows.
    resting: bool,
}

/// What the server answers about its sessions, when the events were not heard for a while.
#[derive(Debug, Clone)]
pub struct Asked {
    /// The sessions that run, and whether each is another's.
    pub running: Vec<(String, bool)>,
    /// The session and the id of what it asks.
    pub asks: Vec<(String, String)>,
    pub end: End,
}

impl Sessions {
    pub fn new(session: &str, at: i64) -> Self {
        Sessions {
            all: BTreeMap::from([(session.to_owned(), Session::default())]),
            current: session.to_owned(),
            end: End::Fresh,
            prompts: 0,
            at,
            began: 0,
            acted: 0,
            resting: false,
        }
    }

    pub fn current(&self) -> &str {
        &self.current
    }

    pub fn has_begun(&self) -> bool {
        self.prompts > 0
    }

    pub fn began(&self) -> i64 {
        self.began
    }

    pub fn acted(&self) -> i64 {
        self.acted
    }

    pub fn is_working(&self) -> bool {
        self.all.values().any(|s| s.running || !s.asks.is_empty())
    }

    /// In place of what was known.
    pub fn answered(&mut self, asked: Asked, at: i64) {
        for session in self.all.values_mut() {
            session.running = false;
            session.asks.clear();
            session.shells.clear();
        }
        if !asked.running.is_empty() {
            self.began = at;
        }
        for (id, below) in asked.running {
            let session = self.all.entry(id).or_default();
            session.running = true;
            session.below = below;
        }
        for (id, ask) in asked.asks {
            self.all.entry(id).or_default().asks.insert(ask);
        }
        self.end = asked.end;
        self.at = at;
    }

    /// `at`: now, also for an event without a time.
    pub fn heard(&mut self, event: &Value, at: i64) {
        let data = &event["data"];
        // A question's is one level down.
        let id = data["sessionID"]
            .as_str()
            .or_else(|| data["form"]["sessionID"].as_str());
        let (Some(id), Some(what)) = (id, event["type"].as_str()) else {
            return;
        };
        if matches!(what, "session.tool.progress" | "session.tool.success") {
            // One from before this server was created unheard.
            let agent = data["metadata"]["sessionID"].as_str();
            if let Some(agent) = agent.filter(|agent| *agent != id) {
                self.all.entry(agent.to_owned()).or_default().below = true;
            }
        }
        let session = self.all.entry(id.to_owned()).or_default();
        let ask = |of: &Value| of.as_str().unwrap_or_default().to_owned();
        let mut end = None;
        match what {
            "session.created" => session.below = data["parentID"].is_string(),
            "session.inbox.enqueued" => {
                let payload = &data["item"]["payload"];
                if let Some(shell) = payload["metadata"]["shellID"].as_str() {
                    session.shells.remove(shell);
                }
                let text = payload["text"].as_str();
                let works = text.is_some_and(|t| !NO_WORK.iter().any(|line| t.starts_with(line)));
                if works && !session.below {
                    // One that is only told something for later does not begin.
                    session.given = !session.running;
                    self.prompts += u32::from(session.running);
                    self.resting = false;
                } else if !session.below && !session.running {
                    self.resting = true;
                }
            }
            "session.execution.started" => {
                session.running = true;
                self.began = at;
                self.prompts += u32::from(std::mem::take(&mut session.given));
            }
            "session.tool.input.started" => {
                session.calls.insert(ask(&data["id"]), ask(&data["name"]));
            }
            "session.tool.called" => {
                let tool = session.calls.remove(&ask(&data["id"])).unwrap_or_default();
                let input = (tool == SHELL).then_some(&data["input"]);
                if !self.resting && is_work(&tool, &LOOKS, input) {
                    self.acted = at;
                }
            }
            "session.tool.success" if data["metadata"]["status"] == "running" => {
                if let Some(shell) = data["metadata"]["shellID"].as_str() {
                    session.shells.insert(shell.to_owned());
                }
            }
            "permission.asked" => drop(session.asks.insert(ask(&data["id"]))),
            "permission.replied" => drop(session.asks.remove(&ask(&data["requestID"]))),
            "form.created" => drop(session.asks.insert(ask(&data["form"]["id"]))),
            "form.replied" | "form.cancelled" => drop(session.asks.remove(&ask(&data["id"]))),
            "session.execution.succeeded" => end = Some(End::Done),
            "session.execution.failed" => {
                let quota = data["error"]["type"] == "provider.quota";
                end = Some(End::Failed { quota });
            }
            "session.execution.interrupted" => end = Some(End::Stopped),
            _ => return,
        }
        if end.is_some() {
            session.running = false;
            session.asks.clear();
            session.calls.clear();
        }
        if !session.below {
            self.current = id.to_owned();
            self.end = end.unwrap_or(self.end);
        }
        self.at = event["created"].as_i64().unwrap_or(at);
    }

    pub fn status(&self) -> ClaudeStatus {
        let of = |below: bool| self.all.values().filter(move |s| s.below == below);
        let agents = of(true).filter(|s| s.running).count();
        let shells: usize = self.all.values().map(|s| s.shells.len()).sum();
        let left = u32::try_from(agents + shells).unwrap_or(u32::MAX);
        let mut detail = None;
        let mut background_tasks = None;
        let (state, event) = if self.all.values().any(|s| !s.asks.is_empty()) {
            (ClaudeState::Asking, ASKED)
        } else if of(false).any(|s| s.running) {
            (ClaudeState::Busy, "UserPromptSubmit")
        } else {
            match self.end {
                End::Fresh => (ClaudeState::Idle, "SessionStart"),
                End::Done => {
                    background_tasks = Some(left);
                    detail = (left > 0).then_some(BACKGROUND);
                    (ClaudeState::Idle, "Stop")
                }
                End::Failed { quota } => {
                    detail = quota.then_some(RATE_LIMIT);
                    (ClaudeState::Idle, "StopFailure")
                }
                End::Stopped => (ClaudeState::Unknown, "Interrupt"),
            }
        };
        ClaudeStatus {
            event: Some(event.to_owned()),
            detail: detail.map(str::to_owned),
            session_id: Some(self.current.clone()),
            background_tasks,
            prompts: self.prompts,
            at: Some(self.at),
            ..unknown(state)
        }
    }
}

/// `state`, and nothing more: the server cannot be asked, or is gone.
pub fn unknown(state: ClaudeState) -> ClaudeStatus {
    ClaudeStatus {
        state,
        event: None,
        detail: None,
        session_id: None,
        background_tasks: None,
        scheduled: false,
        prompts: 0,
        at: None,
        usage: None,
        unhooked: false,
        started_at: None,
        interrupted: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RECORDED: &str = include_str!("../../../tests/recorded/opencode-2.6.7.jsonl");
    const MAIN: &str = "ses_kodare";
    const TAB: &str = "ses_d55af3d1effe9JRU8JAE6IQQWl";

    fn hear(sessions: &mut Sessions, part: &str) {
        let lines = RECORDED.lines().map(|l| serde_json::from_str(l).unwrap());
        let of_it: Vec<Value> = lines.filter(|l: &Value| l["part"] == part).collect();
        assert!(!of_it.is_empty(), "{part}");
        for line in of_it {
            sessions.heard(&line["event"], 7);
        }
    }

    /// Each part of the recording, and what holds after it: state, event, detail, prompts.
    fn follow(steps: &[(&str, &str, &str, &str, u32)]) -> Sessions {
        let mut sessions = Sessions::new(MAIN, 1);
        for (at, (part, state, event, detail, prompts)) in steps.iter().enumerate() {
            hear(&mut sessions, part);
            let now = serde_json::to_value(sessions.status()).unwrap();
            assert_eq!(now["state"], *state, "{at} {part}");
            assert_eq!(now["event"], *event, "{at} {part}");
            assert_eq!(
                now["detail"].as_str().unwrap_or_default(),
                *detail,
                "{at} {part}"
            );
            assert_eq!(now["prompts"], *prompts, "{at} {part}");
        }
        sessions
    }

    #[test]
    fn it_works_asks_ends_fails_and_is_stopped() {
        follow(&[
            ("connected", "idle", "SessionStart", "", 0),
            ("created", "idle", "SessionStart", "", 0),
            ("works", "busy", "UserPromptSubmit", "", 1),
            ("asks", "asking", "PermissionRequest", "", 1),
            ("allowed", "busy", "UserPromptSubmit", "", 1),
            ("done", "idle", "Stop", "", 1),
            ("works", "busy", "UserPromptSubmit", "", 2),
            ("refused", "unknown", "Interrupt", "", 2),
            ("works", "busy", "UserPromptSubmit", "", 3),
            ("questions", "asking", "PermissionRequest", "", 3),
            ("answered", "busy", "UserPromptSubmit", "", 3),
            ("dismissed", "unknown", "Interrupt", "", 3),
            ("works", "busy", "UserPromptSubmit", "", 4),
            ("retries", "busy", "UserPromptSubmit", "", 4),
            ("quota", "idle", "StopFailure", "rate_limit", 4),
            ("works", "busy", "UserPromptSubmit", "", 5),
            ("login", "idle", "StopFailure", "", 5),
            ("compacts", "idle", "Stop", "", 5),
        ]);
    }

    #[test]
    fn the_session_is_the_one_the_user_is_in() {
        let mut sessions = follow(&[
            ("works", "busy", "UserPromptSubmit", "", 1),
            ("tab", "busy", "UserPromptSubmit", "", 2),
            ("done", "busy", "UserPromptSubmit", "", 2),
        ]);
        hear(&mut sessions, "tab-ends");
        let status = sessions.status();
        assert_eq!(status.state, ClaudeState::Idle);
        assert_eq!(status.session_id.as_deref(), Some(TAB));
    }

    #[test]
    fn after_a_silence_only_the_servers_answer_holds() {
        let mut sessions = follow(&[
            ("works", "busy", "UserPromptSubmit", "", 1),
            ("asks", "asking", "PermissionRequest", "", 1),
        ]);
        let nothing = Asked {
            running: Vec::new(),
            asks: Vec::new(),
            end: End::Done,
        };
        sessions.answered(nothing.clone(), 9);
        let status = sessions.status();
        assert_eq!((status.state, status.prompts), (ClaudeState::Idle, 1));
        assert_eq!(status.at, Some(9));
        let asks = Asked {
            running: vec![(MAIN.into(), false), ("ses_below".into(), true)],
            asks: vec![("ses_below".into(), "per_1".into())],
            ..nothing
        };
        sessions.answered(asks, 10);
        assert_eq!(sessions.status().state, ClaudeState::Asking);
        assert_eq!(sessions.current(), MAIN);
    }
}
