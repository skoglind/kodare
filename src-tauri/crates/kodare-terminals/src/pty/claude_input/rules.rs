//! The rules without state. White space and lengths are JavaScript's: those the page has too say the same there.

use std::sync::LazyLock;

use regex::Regex;

use crate::agent::prompt::Prompt;
use crate::claude_hooks::{ClaudeState, Last};
use crate::pty::hooks::ClaudeStatus;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Input {
    None,
    Draft,
    Submit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Submitted {
    pub at: i64,
    pub idle: bool,
}

pub const PASTE_START: &str = "\x1b[200~";
pub const PASTE_END: &str = "\x1b[201~";

/// What xterm sends on its own: focus, mouse (X10 and SGR), cursor position, device attributes, modes, OSC and DCS
/// replies.
static REPORTS: LazyLock<Regex> = LazyLock::new(|| {
    regex(concat!(
        r"\x1b\[[IO]|\x1b\[M(?s:.){3}|\x1b\[<[0-9]+;[0-9]+;[0-9]+[Mm]|\x1b\[[0-9]+;[0-9]+R",
        r"|\x1b\[[?>=]?[0-9;]*c|\x1b\[\??[0-9;]*\$y|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\",
    ))
});
#[allow(clippy::expect_used)]
pub(crate) fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a fixed pattern")
}

pub(crate) fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

pub(crate) fn trimmed(line: &str) -> &str {
    line.trim_matches(is_space)
}

/// Without the terminal's own reports and the marks around a paste.
pub fn typed_text(data: &str) -> String {
    let typed = REPORTS.replace_all(data, "");
    typed.replace(PASTE_START, "").replace(PASTE_END, "")
}

/// A paste begun in it goes on.
pub fn ends_in_paste(data: &str) -> bool {
    data.rfind(PASTE_START) > data.rfind(PASTE_END)
}

/// What the input does to the agent's prompt; without one it is not known to send anything. An Enter inside a paste is a new
/// line there. Erasing keys count as a draft too: whether the prompt became empty cannot be known.
pub fn classify_input(prompt: Option<&Prompt>, data: &str) -> Input {
    let typed = REPORTS.replace_all(data, "");
    if typed.is_empty() {
        return Input::None;
    }
    let sends = |p: &Prompt| typed.ends_with(p.send) && !typed.ends_with(p.newline);
    if prompt.is_some_and(sends) && !ends_in_paste(&typed) {
        return Input::Submit;
    }
    Input::Draft
}

fn is_name(part: &str) -> bool {
    let mut chars = part.strip_prefix('.').unwrap_or(part).chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && chars.all(is_in_name)
}

fn is_in_name(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')
}

/// Whether a worklog folder can be typed: plain names, also hidden ones; a relative one may start with `..` or be `.`.
pub fn typeable(dir: &str) -> bool {
    if dir == "." {
        return true;
    }
    if let Some(absolute) = dir.strip_prefix('/') {
        return absolute.split('/').all(is_name);
    }
    dir.split('/').skip_while(|p| *p == "..").all(is_name)
}

/// Without control characters, at most `most` long.
pub(crate) fn is_plain(text: &str, most: usize) -> bool {
    !text.chars().any(char::is_control) && text.encode_utf16().count() <= most
}

/// One line, no control characters, not starting as a command or with a space.
pub fn promptable(prompt: &Prompt, line: &str) -> bool {
    !line.is_empty()
        && !line.starts_with(prompt.commands)
        && !line.starts_with(' ')
        && is_plain(line, 4000)
}

/// How each line Kodare types begins, but for [`CLOSE`].
pub const KODARE: &str = "Kodare: ";
/// Of the line that begins or resumes a session (the app's `worklog::resume_line`).
pub const READ: &str = "Kodare: read ";
/// Of [`save_line`].
pub const CLOSE: &str = "Kodare is about to close: ";
/// Of [`pause_line`].
pub const PAUSE: &str = "Kodare: pause: ";
/// These ask for no work: the usage rules know them by their first words.
pub const NO_WORK: [&str; 3] = [READ, CLOSE, PAUSE];

fn is_kodares(line: &str, most: usize) -> bool {
    let text = line.strip_prefix(KODARE);
    text.is_some_and(|t| !t.is_empty() && is_plain(t, most))
}

pub fn tellable(line: &str) -> bool {
    is_kodares(line, 1000)
}

pub fn resumable(line: &str) -> bool {
    is_kodares(line, 4000)
}

/// The worklog folder `dir` as a Claude Code running in `cwd` finds it; as it is when `cwd` is unknown.
pub fn line_dir(dir: &str, cwd: Option<&str>) -> String {
    let cwd = cwd.unwrap_or_default();
    let from: Vec<&str> = cwd.split('/').filter(|p| !matches!(*p, "" | ".")).collect();
    if dir.starts_with('/') || cwd.is_empty() || cwd.starts_with('/') || from.contains(&"..") {
        return dir.to_owned();
    }
    let target: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    let shared = from.iter().zip(&target).take_while(|(a, b)| a == b).count();
    let mut parts = vec![".."; from.len() - shared];
    parts.extend(&target[shared..]);
    if parts.is_empty() {
        return ".".to_owned();
    }
    parts.join("/")
}

/// Whether the hooks report on this Claude Code. Some never fire (managed settings): no Enter may wait for those.
pub fn hooks_live(claude: Option<&ClaudeStatus>) -> bool {
    claude.is_some_and(|c| c.event.is_some() && c.state != ClaudeState::Ended && !c.unhooked)
}

/// Whether `claude` confirms an Enter as a submitted prompt: an event only a new prompt brings, or any event when the
/// hooks said idle as it was typed (a turn may begin and end between two polls).
pub fn submit_confirmed(submitted: Submitted, claude: Option<&ClaudeStatus>) -> bool {
    let Some(claude) = claude.filter(|c| !c.unhooked) else {
        return false;
    };
    let (Some(event), Some(at)) = (claude.last(), claude.at) else {
        return false;
    };
    let is_new_prompt = matches!(event, Last::Prompted | Last::Started);
    at > submitted.at && (is_new_prompt || (submitted.idle && event != Last::Ended))
}

/// [`save_line`], of any folder that can be typed.
pub fn is_save_line(line: &str) -> bool {
    let after = line.strip_prefix(CLOSE);
    let dir = after
        .and_then(|l| l.strip_prefix("bring "))
        .and_then(|l| l.split_once("/worklog.md"))
        .map(|l| l.0);
    dir.is_some_and(|dir| typeable(dir) && line == save_line(dir))
}

pub fn save_line(dir: &str) -> String {
    format!(
        "{CLOSE}bring {dir}/worklog.md up to date now (rewrite \"Current state\", append an entry \
         saying how to resume), then stop and wait."
    )
}

/// For an idle project. It asks for no work ([`NO_WORK`]).
pub fn pause_line(dir: &str) -> String {
    format!(
        "{PAUSE}this project has been idle, and the user's setting asks for its status to be saved on disk now, so \
         that Kodare can be closed safely: bring {dir}/worklog.md up to date (rewrite \"Current state\"; append an entry \
         saying how to resume and what is not committed) and the status of the task in progress. Do not commit or push, \
         also when the project's rules say so. Then stop and wait; start no other work."
    )
}

#[cfg(test)]
mod tests {
    use super::super::table::{agent, status};
    use super::*;
    use crate::agent::prompt::prompt;
    use serde_json::{json, Value};

    const CASES: &str = include_str!("rules.json");

    fn check(rule: &str, prompt: Option<&Prompt>, input: &Value) -> Value {
        let text = input.as_str().unwrap_or_default();
        match rule {
            "screens" => json!({
                "asks": prompt.map(|p| (p.asks)(text)),
                "empty": prompt.map(|p| (p.is_empty)(text)),
            }),
            "classifyInput" => json!(match classify_input(prompt, text) {
                Input::None => "none",
                Input::Draft => "draft",
                Input::Submit => "submit",
            }),
            "typeable" => json!(typeable(text)),
            "sendable" => json!(prompt.map(|p| (p.sendable)(text))),
            "promptable" => json!(prompt.map(|p| promptable(p, text))),
            "tellable" => json!(tellable(text)),
            "lineDir" => json!(line_dir(
                input["dir"].as_str().unwrap_or("workspace/worklog"),
                input["cwd"].as_str()
            )),
            "submitConfirmed" => {
                // What is not said to be earlier comes a moment after it.
                let submitted = Submitted {
                    at: 0,
                    idle: input["idle"].as_bool().unwrap(),
                };
                json!(submit_confirmed(
                    submitted,
                    status(&input["claude"]).as_ref()
                ))
            }
            _ => panic!("no rule {rule}"),
        }
    }

    #[test]
    fn the_rules_say_what_the_tables_say() {
        let table: Value = serde_json::from_str(CASES).unwrap();
        for (rule, cases) in table.as_object().unwrap() {
            for case in cases.as_array().unwrap() {
                let mut input = case["in"].clone();
                if let Some(times) = case["repeat"].as_u64() {
                    let more = "x".repeat(usize::try_from(times).unwrap());
                    input = json!(format!("{}{more}", input.as_str().unwrap()));
                }
                let said = check(rule, prompt(agent(&case["agent"])), &input);
                // A screen's case says one of two things, or both.
                let right = match said.as_object() {
                    Some(all) => all.iter().all(|(k, v)| case.get(k).is_none_or(|c| c == v)),
                    None => said == case["out"],
                };
                let name = case.get("name").unwrap_or(&input);
                assert!(right, "{rule}, {name}: {said}");
            }
        }
    }
}
