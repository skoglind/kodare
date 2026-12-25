//! A message of Claude Code's to its hooks, read once for all that Kodare does with it.

use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::Value;

use super::words::{Words, CLAUDE};

/// In bytes. Of a larger message neither the state nor the rules are taken, and its `tool_input` is not kept; the tool
/// calls under way and the kept session still are, or a call would seem to go on for ever.
pub const MAX_MESSAGE: usize = 1024 * 1024;

macro_rules! names {
    ($($name:ident),* $(,)?) => {
        /// An event of Claude Code's.
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Name {
            $($name,)*
            /// One that Kodare does not register.
            Other,
        }

        /// Not `MessageDisplay` (one call per streamed chunk). `SubagentStart` and `SubagentStop` only count the running
        /// agents (`super::usage_rules`): the prompt-suggestion helper ends after `Stop` and is not the user's work.
        /// Not `PreCompact` or `PostCompact`: a manual `/compact` fires `PostCompact` after its `SessionStart`.
        /// `PreModelSwitch` answers Claude Code's question about a switch the usage rules make. `Interrupt` is the main
        /// session's turn, not an agent's. A new one may raise [`crate::agent::claude::OLDEST`].
        pub const EVENTS: &[Name] = &[$(Name::$name),*];

        impl Name {
            pub fn of(event: &str) -> Self {
                match event {
                    $(stringify!($name) => Self::$name,)*
                    _ => Self::Other,
                }
            }

            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$name => stringify!($name),)*
                    Self::Other => "",
                }
            }
        }
    };
}

names!(
    SessionStart,
    UserPromptSubmit,
    PreToolUse,
    PermissionRequest,
    PermissionDenied,
    PostToolUse,
    PostToolUseFailure,
    Notification,
    Elicitation,
    ElicitationResult,
    Stop,
    StopFailure,
    Interrupt,
    SessionEnd,
    SubagentStart,
    SubagentStop,
    PreModelSwitch,
);

/// A field that is absent, null or not of its type is None.
#[derive(Debug, Clone)]
pub struct HookEvent {
    pub name: Name,
    /// Of the agent that says it.
    pub words: &'static Words,
    /// More than [`MAX_MESSAGE`].
    pub too_large: bool,
    pub session_id: Option<String>,
    pub transcript_path: Option<PathBuf>,
    pub cwd: Option<PathBuf>,
    /// None: the main session.
    pub agent_id: Option<String>,
    pub agent_type: Option<String>,
    pub tool_name: Option<String>,
    pub tool_use_id: Option<String>,
    /// None too when the message is [`Self::too_large`].
    pub tool_input: Option<Value>,
    pub prompt: Option<String>,
    pub source: Option<String>,
    pub reason: Option<String>,
    pub error: Option<String>,
    pub notification_type: Option<String>,
    pub requested_model: Option<String>,
    pub background_tasks: Option<Vec<Task>>,
    /// A wake-up or a schedule of the session's own is left.
    pub scheduled: bool,
    wrong: Vec<Field>,
}

/// The kind of a [`Task`] that is listed whole: agents may run in it that are not.
pub const WORKFLOW: &str = "workflow";

/// One that goes on after the turn.
#[derive(Debug, Clone, Default)]
pub struct Task {
    pub id: Option<String>,
    pub kind: Option<String>,
    pub agent_type: Option<String>,
    pub description: Option<String>,
}

/// The fields whose absence and whose wrong type are not the same: see [`HookEvent::garbles`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    SessionId,
    TranscriptPath,
    Cwd,
    AgentId,
    AgentType,
    ToolName,
    ToolUseId,
    Prompt,
    Source,
    Reason,
    BackgroundTasks,
}

/// Everything else in a message is skipped, however large.
#[derive(Deserialize)]
struct Raw<'a> {
    hook_event_name: String,
    #[serde(borrow, default)]
    session_id: Option<&'a RawValue>,
    #[serde(borrow, default)]
    transcript_path: Option<&'a RawValue>,
    #[serde(borrow, default)]
    cwd: Option<&'a RawValue>,
    #[serde(borrow, default)]
    agent_id: Option<&'a RawValue>,
    #[serde(borrow, default)]
    agent_type: Option<&'a RawValue>,
    #[serde(borrow, default)]
    tool_name: Option<&'a RawValue>,
    #[serde(borrow, default)]
    tool_use_id: Option<&'a RawValue>,
    #[serde(borrow, default)]
    tool_input: Option<&'a RawValue>,
    #[serde(borrow, default)]
    prompt: Option<&'a RawValue>,
    #[serde(borrow, default)]
    source: Option<&'a RawValue>,
    #[serde(borrow, default)]
    reason: Option<&'a RawValue>,
    #[serde(borrow, default)]
    error: Option<&'a RawValue>,
    #[serde(borrow, default)]
    notification_type: Option<&'a RawValue>,
    #[serde(borrow, default)]
    requested_model: Option<&'a RawValue>,
    #[serde(borrow, default)]
    background_tasks: Option<&'a RawValue>,
    #[serde(borrow, default)]
    session_crons: Option<&'a RawValue>,
}

/// Err: not of the type. Null is as absent.
fn typed<T: DeserializeOwned>(raw: Option<&RawValue>) -> Result<Option<T>, ()> {
    raw.map_or(Ok(None), |r| serde_json::from_str(r.get()).map_err(|_| ()))
}

/// None for one that is not of the type.
fn plain<T: DeserializeOwned>(raw: Option<&RawValue>) -> Option<T> {
    typed(raw).ok().flatten()
}

/// The task, and whether all of it was of its type.
fn task(v: &Value) -> (Task, bool) {
    let mut clean = v.is_object();
    let mut text = |name: &str| {
        let field = v.get(name).filter(|f| !f.is_null())?;
        clean &= field.is_string();
        field.as_str().map(str::to_owned)
    };
    let task = Task {
        id: text("id"),
        kind: text("type"),
        agent_type: text("agent_type"),
        description: text("description"),
    };
    (task, clean)
}

impl HookEvent {
    /// Claude Code's. None for what is no message.
    pub fn read(input: &[u8]) -> Option<Self> {
        Self::read_of(&CLAUDE, input)
    }

    /// [`Self::read`] for the agent with these words.
    pub fn read_of(words: &'static Words, input: &[u8]) -> Option<Self> {
        let raw: Raw = serde_json::from_slice(input).ok()?;
        let too_large = input.len() > MAX_MESSAGE;
        let mut wrong = Vec::new();
        fn noting<T: DeserializeOwned>(
            field: Field,
            raw: Option<&RawValue>,
            wrong: &mut Vec<Field>,
        ) -> Option<T> {
            typed(raw).unwrap_or_else(|()| {
                wrong.push(field);
                None
            })
        }
        let tasks: Option<Vec<Value>> =
            noting(Field::BackgroundTasks, raw.background_tasks, &mut wrong);
        let background_tasks = tasks.map(|tasks| {
            let (tasks, clean): (Vec<Task>, Vec<bool>) = tasks.iter().map(task).unzip();
            if clean.contains(&false) {
                wrong.push(Field::BackgroundTasks);
            }
            tasks
        });
        Some(Self {
            name: Name::of(&raw.hook_event_name),
            words,
            too_large,
            session_id: noting(Field::SessionId, raw.session_id, &mut wrong),
            transcript_path: noting(Field::TranscriptPath, raw.transcript_path, &mut wrong),
            cwd: noting(Field::Cwd, raw.cwd, &mut wrong),
            agent_id: noting(Field::AgentId, raw.agent_id, &mut wrong),
            agent_type: noting(Field::AgentType, raw.agent_type, &mut wrong),
            tool_name: noting(Field::ToolName, raw.tool_name, &mut wrong),
            tool_use_id: noting(Field::ToolUseId, raw.tool_use_id, &mut wrong),
            tool_input: raw
                .tool_input
                .filter(|_| !too_large)
                .and_then(|r| plain(Some(r))),
            prompt: noting(Field::Prompt, raw.prompt, &mut wrong),
            source: noting(Field::Source, raw.source, &mut wrong),
            reason: noting(Field::Reason, raw.reason, &mut wrong),
            error: plain(raw.error),
            notification_type: plain(raw.notification_type),
            requested_model: plain(raw.requested_model),
            background_tasks,
            scheduled: plain::<Vec<Value>>(raw.session_crons).is_some_and(|c| !c.is_empty()),
            wrong,
        })
    }

    /// As Claude Code tells of the end of this call when it was denied.
    pub fn denied(&self) -> Self {
        Self {
            name: Name::PermissionDenied,
            ..self.clone()
        }
    }

    /// Whether one of `fields` was there but not of its type. What such a field would have said matters to the parts that
    /// ask this (whose agent it was, which call ended): they leave the event alone, and the others still act on it.
    pub fn garbles(&self, fields: &[Field]) -> bool {
        self.wrong.iter().any(|w| fields.contains(w))
    }
}
