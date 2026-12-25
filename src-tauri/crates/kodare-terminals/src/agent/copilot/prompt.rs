//! What Copilot CLI's screen and prompt look like. White space is JavaScript's, as in the general rules.

use crate::agent::prompt::Prompt;
use crate::pty::claude_input::rules::is_space;

pub const PROMPT: Prompt = Prompt {
    // Its questions, about a folder too, look different from each other but take the prompt's place, and Enter approves them.
    asks: |screen| draft(screen).is_none(),
    is_empty: |screen| draft(screen).is_some_and(|lines| lines.chars().all(is_space)),
    always_seen: true,
    send: "\r",
    newline: "\n",
    // `!` is its shell mode.
    commands: &['/', '!'],
    sendable: |_| false,
    // Enter would move the command that runs to the background.
    in_a_turn: false,
};

/// How the prompt's box begins: its upper edge, its first line, the lines below, its lower edge.
struct Edges {
    top: &'static str,
    first: &'static [char],
    next: char,
    bottom: &'static str,
}

const COLOURED: Edges = Edges {
    top: "╻▄▄▄▄▄▄▄▄",
    first: &['┃'],
    next: '┃',
    bottom: "╹▀▀▀▀▀▀▀▀",
};
/// With `NO_COLOR`, or a terminal that has few. `!` is its shell mode.
const PLAIN: Edges = Edges {
    top: "────────",
    first: &['❯', '!'],
    next: ' ',
    bottom: "────────",
};

/// What is in the prompt's box. None: it is not on the screen.
fn draft(screen: &str) -> Option<String> {
    let lines: Vec<&str> = screen.split('\n').collect();
    [COLOURED, PLAIN]
        .iter()
        .find_map(|edges| inside(&lines, edges))
}

/// In the lowest box on the screen. The sidebar can stand to the left of it.
fn inside(lines: &[&str], edges: &Edges) -> Option<String> {
    let corner = |line: &str, edge| Some(line[..line.find(edge)?].chars().count());
    let (bottom, column) = lines
        .iter()
        .enumerate()
        .rev()
        .find_map(|(at, line)| Some((at, corner(line, edges.bottom)?)))?;
    let above = &lines[..bottom];
    let top = above
        .iter()
        .rposition(|line| corner(line, edges.top) == Some(column))?;
    let mut inside = String::new();
    for (at, line) in above[top + 1..].iter().enumerate() {
        let mut rest = line.chars().skip(column);
        // The screen's lines end with their last character.
        let begins = rest.next().unwrap_or(' ');
        let right = match at {
            0 => edges.first.contains(&begins),
            _ => begins == edges.next,
        };
        if !right {
            return None;
        }
        inside.extend(rest);
    }
    (bottom > top + 1).then_some(inside)
}
