//! What the hooks of an agent call its tools, where Kodare goes by them. Agents whose hooks are made after Claude Code's tell
//! of the same events in the same fields ([`super::hook_event`]) and differ in such a table.

#[derive(Debug)]
pub struct Words {
    /// They run a `command`.
    pub shells: &'static [&'static str],
    /// They start agents.
    pub agents: &'static [&'static str],
    /// The one of those that starts many, not known before each of them starts.
    pub workflow: &'static str,
    /// They put a question to the user themselves.
    pub asks: &'static [&'static str],
    /// The one of those whose answer is as good as a prompt.
    pub question: &'static str,
    /// Others that can put one while they run begin so.
    pub may_ask: &'static str,
    /// They only look at something.
    pub looks: &'static [&'static str],
    /// The reasons of a `SessionEnd` after which the session can be gone on with: it was not the user who ended it.
    pub goes_on: &'static [&'static str],
    /// Every end has the same reason: the user's, that of a closed terminal, and one after which another session follows.
    pub ends_alike: bool,
}

pub const CLAUDE: Words = Words {
    shells: &["Bash", "PowerShell"],
    // `Task` is `Agent` before it was renamed.
    agents: &["Agent", "Task", "Workflow"],
    workflow: "Workflow",
    asks: &["AskUserQuestion", "ExitPlanMode", "EnterPlanMode"],
    question: "AskUserQuestion",
    // An MCP server's form.
    may_ask: "mcp__",
    looks: &[
        "Read",
        "Grep",
        "Glob",
        "LS",
        "WebFetch",
        "WebSearch",
        "ToolSearch",
        "AskUserQuestion",
    ],
    // A signal, or a terminal that went away; after the others another session follows, whose first event says so.
    goes_on: &["other", "clear", "resume"],
    ends_alike: false,
};
