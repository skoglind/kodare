//! The control messages between the terminals' service and a window. A new version only adds: a field that is missing has a
//! default, one that is not known is passed over, and a request that is not known is answered with an error. Hello and
//! [`Request::List`] and [`Request::Stop`] never change, so that any Kodare can see and end what
//! another one left running.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::frame::Frame;
use crate::agent::AgentId;
use crate::error::{AppError, AppResult};
use crate::pty::claude_input::state::Typed;
use crate::pty::claude_input::typing::{Given, Kind};
use crate::pty::hooks::ClaudeStatus;
use crate::pty::manager::{Foreground, Role, SpawnResult};
use crate::pty::session::ExitInfo;
use crate::pty::start::{Ask, Resume};
use crate::usage_rules_hook::Agents;
use kodare_core::usage_rules::Limits;

/// Raised when something is added that the other side must know of.
pub const PROTOCOL: u32 = 3;
/// The first in which a terminal has an agent: an earlier service would start Claude Code instead.
pub const WITH_AGENTS: u32 = 3;
/// In the first a window typed Kodare's lines to Claude Code itself; no released Kodare had it.
pub const OLDEST: u32 = 2;

/// The first message of both sides.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    pub protocol: u32,
    pub oldest: u32,
    /// Kodare's version, for the user.
    pub build: String,
}

impl Hello {
    pub fn ours(build: &str) -> Self {
        Hello {
            protocol: PROTOCOL,
            oldest: OLDEST,
            build: build.to_owned(),
        }
    }

    /// The version both speak. None: only the part that never changes.
    pub fn common(&self, other: &Hello) -> Option<u32> {
        let version = self.protocol.min(other.protocol);
        (version >= self.oldest.max(other.oldest)).then_some(version)
    }
}

pub const TURNED_AWAY: &str =
    "the terminals' service turned this process away: is it run in one of Kodare's terminals?";

/// Instead of the service's [`Hello`]: the process is not let in, and is not to try again.
#[derive(Debug, Serialize, Deserialize)]
pub struct Away {
    pub away: String,
}

/// A name of the system's: text, or its bytes when it is not UTF-8.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Name {
    Text(String),
    Bytes(Vec<u8>),
}

impl From<&OsStr> for Name {
    fn from(name: &OsStr) -> Self {
        match name.to_str() {
            Some(text) => Name::Text(text.to_owned()),
            None => Name::Bytes(name.as_encoded_bytes().to_vec()),
        }
    }
}

impl Name {
    /// None where the system has no such name.
    pub fn os(self) -> Option<OsString> {
        match self {
            Name::Text(text) => Some(text.into()),
            #[cfg(unix)]
            Name::Bytes(bytes) => Some(std::os::unix::ffi::OsStringExt::from_vec(bytes)),
            #[cfg(not(unix))]
            Name::Bytes(_) => None,
        }
    }
}

/// The project a terminal is for: a copy of a folder brings its id along, so the root counts too.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRef {
    pub uuid: Uuid,
    /// Canonical.
    pub root: Name,
}

impl ProjectRef {
    pub fn new(uuid: Uuid, root: &Path) -> Self {
        ProjectRef {
            uuid,
            root: root.as_os_str().into(),
        }
    }

    pub fn root(&self) -> Option<PathBuf> {
        self.root.clone().os().map(PathBuf::from)
    }
}

pub type Variable = (Name, Name);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Request {
    /// The terminals, as [`Listed`].
    List,
    /// Ends the terminals and then the service. `asked`: the user closes Kodare, so its sessions are gone on in without a
    /// question.
    Stop {
        asked: bool,
    },

    /// This window now leads: only it types. The one before is told. `free`: only if no other one leads.
    Lead {
        #[serde(default)]
        free: bool,
    },
    /// A terminal of the project, which goes to `channel`. `resume`: the worklog's line, which only the app can make.
    Start {
        project: ProjectRef,
        ask: Ask,
        #[serde(default)]
        resume: Resume,
        /// The window's own environment: the terminal gets that, not the service's.
        environment: Vec<Variable>,
        /// The user has started the terminals of this folder, which Kodare does not know.
        #[serde(default)]
        started: bool,
        channel: u32,
    },
    /// The running terminal of the project to `channel`: its screen, then what follows.
    Attach {
        project: ProjectRef,
        role: Role,
        channel: u32,
    },
    /// No terminal goes to this window any more.
    Detach,
    CloseProject {
        project: ProjectRef,
    },
    /// The user closes this window: all terminals end, and the service, but for those of the projects in `keep` and of
    /// those kept before that no window has had since.
    Close {
        keep: Vec<ProjectRef>,
    },
    Kill {
        session: String,
    },
    Clear {
        session: String,
    },
    Resize {
        session: String,
        cols: u16,
        rows: u16,
    },
    /// The page has written so much more of the terminal's output.
    Ack {
        session: String,
        bytes: u64,
    },
    /// A line of Kodare's for the Claude Code there, answered when it has it or cannot get it. `name`: the window's own.
    Give {
        session: String,
        name: String,
        line: String,
        kind: Kind,
    },
    /// Such a line is not wanted any more; asked again until it is answered.
    CallOff {
        name: String,
    },
    SetLimits {
        session: String,
        limits: Box<Limits>,
    },
}

/// `{ "id": 7, "do": "list" }`. The id is the window's; the answer has the same.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Asked {
    pub id: u64,
    #[serde(flatten)]
    pub request: Request,
}

/// Why a message is not a request.
#[derive(Debug, PartialEq, Eq)]
pub enum NoRequest {
    /// It is answered: of a later version, or with something missing.
    Unknown { id: u64, why: String },
    /// Not one of ours: the end of the connection.
    Broken(String),
}

impl Asked {
    pub fn read(json: &[u8]) -> Result<Self, NoRequest> {
        let value: Value =
            serde_json::from_slice(json).map_err(|e| NoRequest::Broken(e.to_string()))?;
        let id = value
            .get("id")
            .and_then(Value::as_u64)
            .ok_or_else(|| NoRequest::Broken("a request without its number".into()))?;
        serde_json::from_value(value)
            .map(|request| Asked { id, request })
            .map_err(|e| NoRequest::Unknown {
                id,
                why: e.to_string(),
            })
    }
}

/// Of a later version, or something is missing: as if it were not told.
fn or_nothing<'de, T, D>(from: D) -> Result<T, D::Error>
where
    T: serde::de::DeserializeOwned + Default,
    D: Deserializer<'de>,
{
    Value::deserialize(from).map(|value| serde_json::from_value(value).unwrap_or_default())
}

/// A role of a later version is at least a terminal that can be seen and ended.
fn or_personal<'de, D: Deserializer<'de>>(from: D) -> Result<Role, D::Error> {
    Value::deserialize(from).map(|value| serde_json::from_value(value).unwrap_or(Role::Personal))
}

/// A terminal, for a Kodare of any version: one new word in it does not hide the others.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    pub session: String,
    pub project: ProjectRef,
    #[serde(deserialize_with = "or_personal")]
    pub role: Role,
    #[serde(default)]
    pub agent: AgentId,
    /// The shell's.
    pub pid: i32,
    /// The agent's server's, where Kodare started it one. Left out without: an older Kodare passes over it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<i32>,
    pub foreground: Foreground,
    /// The shell's folder.
    #[serde(default)]
    pub dir: Option<Name>,
    /// The shell's file name.
    #[serde(default)]
    pub program: String,
    /// What Kodare's hooks say, where Claude Code was started with them.
    #[serde(default, deserialize_with = "or_nothing")]
    pub claude: Option<ClaudeStatus>,
    #[serde(default, deserialize_with = "or_nothing")]
    pub typed: Option<Typed>,
    #[serde(default, deserialize_with = "or_nothing")]
    pub agents: Agents,
    /// Since its last output.
    #[serde(default, deserialize_with = "or_nothing")]
    pub quiet_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    Done,
    Terminals(Vec<Listed>),
    /// Of a start; also of an attach that found one.
    Started(SpawnResult),
    /// An attach that found none.
    None,
    /// The window that asked leads.
    Leads,
    /// A close left nothing, so the service ends.
    Ended,
    /// A line's.
    Given(Given),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Failure {
    pub kind: String,
    pub message: String,
}

impl From<&AppError> for Failure {
    fn from(e: &AppError) -> Self {
        Failure {
            kind: e.kind().into(),
            message: e.to_string(),
        }
    }
}

/// From the service, after its hello.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Said {
    Answer {
        id: u64,
        answer: Answer,
    },
    Failed {
        id: u64,
        error: Failure,
    },
    /// The next `bytes` of the channel draw the screen in a terminal of this size (0: as the page's is).
    Screen {
        channel: u32,
        cols: usize,
        rows: usize,
        bytes: usize,
    },
    /// The last of the channel.
    Exit {
        channel: u32,
        exit: ExitInfo,
    },
    /// What was typed on the channel did not reach the terminal.
    Refused {
        channel: u32,
        error: Failure,
    },
    /// Another window leads now, the process `by`; this one only looks.
    Led {
        by: u32,
    },
    MemoryKill {
        session: String,
        project: ProjectRef,
        role: Role,
        programs: Vec<String>,
    },
    /// For Kodare's log, which the window writes.
    Warning {
        source: String,
        text: String,
    },
    /// Of a later version.
    #[serde(other)]
    Unknown,
}

impl Said {
    /// One that cannot be read is of a later version; an answer still belongs to whoever asked.
    pub fn read(json: &[u8]) -> Self {
        #[derive(Deserialize)]
        #[serde(tag = "say", rename_all = "camelCase")]
        enum Whose {
            Answer {
                id: u64,
            },
            #[serde(other)]
            Other,
        }
        serde_json::from_slice(json).unwrap_or_else(|_| match serde_json::from_slice(json) {
            Ok(Whose::Answer { id }) => Said::answer(
                id,
                Err(AppError::Unavailable(
                    "the terminals' service gave an answer that this Kodare does not know".into(),
                )),
            ),
            _ => Said::Unknown,
        })
    }

    pub fn answer(id: u64, result: AppResult<Answer>) -> Self {
        match result {
            Ok(answer) => Said::Answer { id, answer },
            Err(e) => Said::Failed {
                id,
                error: (&e).into(),
            },
        }
    }
}

impl From<Failure> for AppError {
    fn from(f: Failure) -> Self {
        AppError::read_back(&f.kind, &f.message)
    }
}

pub fn control(message: &impl Serialize) -> AppResult<Frame> {
    serde_json::to_vec(message)
        .map(Frame::Control)
        .map_err(|e| AppError::Invalid(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hello(protocol: u32, oldest: u32) -> Hello {
        Hello {
            protocol,
            oldest,
            build: "26.4.1".into(),
        }
    }

    #[test]
    fn the_newest_version_both_speak_is_taken() {
        for (ours, theirs, common) in [
            ((1, 1), (1, 1), Some(1)),
            ((3, 2), (2, 1), Some(2)),
            ((2, 1), (3, 2), Some(2)),
            // Two apart: only the part that never changes.
            ((3, 2), (1, 1), None),
            ((1, 1), (3, 2), None),
        ] {
            let (ours, theirs) = (hello(ours.0, ours.1), hello(theirs.0, theirs.1));
            assert_eq!(ours.common(&theirs), common, "{ours:?} {theirs:?}");
        }
    }

    #[test]
    fn a_request_of_a_later_version_is_answered_and_a_broken_one_is_not() {
        let known = Asked::read(br#"{"id":7,"do":"stop","asked":true,"later":[1]}"#).unwrap();
        assert_eq!(
            (known.id, known.request),
            (7, Request::Stop { asked: true })
        );
        for json in [
            r#"{"id":8,"do":"dance"}"#,
            r#"{"id":8,"do":"stop"}"#,
            r#"{"id":8}"#,
        ] {
            assert!(
                matches!(
                    Asked::read(json.as_bytes()),
                    Err(NoRequest::Unknown { id: 8, .. })
                ),
                "{json}"
            );
        }
        for json in [
            r#"{"do":"list"}"#,
            r#"{"id":-1,"do":"list"}"#,
            "[]",
            "x",
            "",
        ] {
            assert!(
                matches!(Asked::read(json.as_bytes()), Err(NoRequest::Broken(_))),
                "{json}"
            );
        }
    }
}
