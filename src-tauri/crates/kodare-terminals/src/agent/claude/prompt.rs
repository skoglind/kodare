//! What Claude Code's screen and prompt look like. White space and lengths are JavaScript's, as in the general rules.

use std::sync::LazyLock;

use regex::Regex;

use crate::agent::prompt::Prompt;
use crate::pty::claude_input::rules::{is_plain, is_space, regex, trimmed};

pub const PROMPT: Prompt = Prompt {
    asks: shows_question,
    is_empty: shows_empty_prompt,
    always_seen: false,
    send: "\r",
    // What its `/terminal-setup` configures for Shift+Enter.
    newline: "\x1b\r",
    // `!` is its shell mode.
    commands: &['/', '!'],
    sendable,
    in_a_turn: true,
};

/// Non-empty lines at the bottom of the screen that are searched for a question of Claude Code's.
const QUESTION_LINES: usize = 20;
/// Those searched for a dialog's "Esc to cancel", in any case.
const FOOTER_LINES: usize = 3;
/// From line to line of the prompt's box.
const BOX_LINES: usize = 12;

static ESC_TO_CANCEL: LazyLock<Regex> =
    LazyLock::new(|| regex(r"(?-u:\b)(?i-u:esc to cancel)(?-u:\b)"));

/// `1. `, wherever the line begins.
fn is_choice(line: &str) -> bool {
    let line = line.trim_start_matches(is_space);
    let rest = line.trim_start_matches(|c: char| c.is_ascii_digit());
    let after = rest.strip_prefix('.').and_then(|r| r.chars().next());
    rest.len() < line.len() && after.is_some_and(is_space)
}

/// Whether one of Claude Code's own questions is near the bottom of the screen: a numbered choice with the cursor on it,
/// or a choice above an "Esc to cancel" footer (the folder-trust and MCP dialogs have no numbers). Words such as "Do you
/// want …" are not enough: Claude's own answers often end so.
fn shows_question(screen: &str) -> bool {
    let mut lines: Vec<&str> = screen
        .split('\n')
        .filter(|l| !trimmed(l).is_empty())
        .collect();
    lines.drain(..lines.len().saturating_sub(QUESTION_LINES));
    let after_cursor = |line: &&str| {
        let line = line.trim_start_matches(is_space);
        line.strip_prefix(['❯', '>']).is_some_and(is_choice)
    };
    // A line with the cursor does not begin with a number, so it is never the other choice.
    if lines.iter().any(after_cursor) && lines.iter().any(|l| is_choice(l)) {
        return true;
    }
    let last = &lines[lines.len().saturating_sub(FOOTER_LINES)..];
    last.iter().any(|l| ESC_TO_CANCEL.is_match(l))
        && lines.iter().any(|l| {
            let rest = l.trim_start_matches(is_space).strip_prefix('❯');
            rest.is_some_and(|r| !trimmed(r).is_empty())
        })
}

/// Whether the prompt box is visibly empty. An Enter on an empty prompt is never confirmed by the hooks, so this is what
/// makes such a prompt clean again. Anything uncertain is "not empty".
fn shows_empty_prompt(screen: &str) -> bool {
    let lines: Vec<&str> = screen.split('\n').collect();
    let is_edge = |l: &&str| {
        let l = trimmed(l);
        l.chars().count() >= 8 && l.chars().all(|c| c == '─')
    };
    let prompt = |l: &&str| l.trim_start_matches(is_space).starts_with('❯');
    let Some(at) = lines.iter().rposition(prompt) else {
        return false;
    };
    let (above, below) = (&lines[..at], &lines[at + 1..]);
    let Some(top) = above.iter().rposition(is_edge) else {
        return false;
    };
    let Some(under) = below.iter().position(is_edge) else {
        return false;
    };
    let line = trimmed(lines[at]);
    at + 1 + under - top <= BOX_LINES
        && line == "❯"
        && above[top + 1..]
            .iter()
            .chain(&below[..under])
            .all(|l| trimmed(l).is_empty())
}

/// A slash command on one line. Using a limit reset is the user's own to do in Claude Code: never typed from here.
fn sendable(line: &str) -> bool {
    let Some(rest) = line.strip_prefix('/') else {
        return false;
    };
    let (name, words) = match rest.split_once(' ') {
        Some((name, words)) => (name, Some(words)),
        None => (rest, None),
    };
    name.starts_with(|c: char| c.is_ascii_lowercase())
        && !name.starts_with("limit-reset")
        && name.chars().all(|c| c.is_ascii_lowercase() || c == '-')
        && words.is_none_or(|w| !w.is_empty() && is_plain(w, 2000))
}
