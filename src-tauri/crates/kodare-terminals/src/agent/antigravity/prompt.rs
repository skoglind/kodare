//! What Antigravity CLI's screen and prompt look like.

use crate::agent::prompt::Prompt;

pub const PROMPT: Prompt = Prompt {
    asks: |screen| seen(screen).is_none_or(|p| p.has_menu),
    is_empty: |screen| seen(screen).is_some_and(|p| p.is_empty && !p.has_menu),
    always_seen: true,
    send: "\r",
    newline: "\n",
    // `!` is its shell mode.
    commands: &['/', '!'],
    sendable: |_| false,
    // It would wait for the turn's end; the hooks are quicker.
    in_a_turn: false,
};

struct Seen {
    is_empty: bool,
    /// Something of its own under the prompt that takes the keys: its models, its settings, its commands.
    has_menu: bool,
}

/// The prompt, between two lines as wide as the terminal. None: it is not on the screen, as while it asks.
fn seen(screen: &str) -> Option<Seen> {
    let lines: Vec<&str> = screen.split('\n').map(str::trim_end).collect();
    let is_edge = |line: &str| line.chars().count() >= 8 && line.chars().all(|c| c == '─');
    let edges: Vec<usize> = (0..lines.len()).filter(|at| is_edge(lines[*at])).collect();
    // What runs in the background stands between such lines too, below it.
    edges.windows(2).rev().find_map(|edges| {
        let (top, bottom) = (edges[0], edges[1]);
        // The one above a prompt that was sent is shorter.
        if lines[top] != lines[bottom] {
            return None;
        }
        let (first, next) = lines[top + 1..bottom].split_first()?;
        let goes_on = |line: &&str| line.is_empty() || line.starts_with(' ');
        if !first.starts_with(['>', '!']) || !next.iter().all(goes_on) {
            return None;
        }
        let names_keys = |line: &&str| line.contains("↑/↓") || line.contains("esc ");
        Some(Seen {
            is_empty: *first == ">" && next.is_empty(),
            has_menu: lines[bottom + 1..].iter().any(names_keys),
        })
    })
}
