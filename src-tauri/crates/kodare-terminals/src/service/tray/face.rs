//! What the icon beside the clock says and offers: the state that counts most, a line for each project where something goes on,
//! and the menu.

use std::path::PathBuf;

use crate::service::doing::{by_project, count, name, saves, Doing};
use crate::service::messages::Listed;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Window {
    Main,
    Decisions,
    Tasks,
    Documents,
}

impl Window {
    /// Of `kodare`.
    pub fn option(self) -> Option<&'static str> {
        match self {
            Window::Main => None,
            Window::Decisions => Some("--decisions"),
            Window::Tasks => Some("--tasks"),
            Window::Documents => Some("--documents"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// The project: else the one that is active.
    Open(Window, Option<PathBuf>),
    /// By a window that is open: it is saved in the project that is active there.
    Screenshot,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Item {
    Line,
    /// None: only to be read.
    Entry(String, Option<Action>),
    Menu(String, Vec<Item>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Face {
    pub doing: Doing,
    /// One for each project where something goes on.
    pub lines: Vec<String>,
    pub menu: Vec<Item>,
}

/// More would not fit on a screen.
const MAX_LINES: usize = 12;

const SCREENSHOT: &str = "Take a screenshot";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Now {
    /// Kodare has a window.
    Open,
    Alone,
    /// The end was chosen, and Claude Code saves the worklog first.
    Saving,
}

/// `decisions`: how many wait for an answer in the project.
pub fn face(all: &[Listed], mut decisions: impl FnMut(&Listed) -> usize, now: Now) -> Face {
    let mut doing = Doing::default();
    let (mut entries, mut running) = (Vec::new(), Vec::new());
    for of in by_project(all) {
        // The whole path is too wide for a menu.
        let (name, does) = (name(&of.folder), of.doing());
        let root = of.terminals[0].project.root();
        if does != Doing::Rests {
            let line = format!("{name}: {}", of.said());
            entries.push((line.clone(), Action::Open(Window::Main, root.clone())));
            running.push(line);
        }
        let waiting = decisions(of.terminals[0]);
        if waiting > 0 {
            let text = match waiting {
                1 => "1 decision waits for you".into(),
                n => format!("{n} decisions wait for you"),
            };
            entries.push((
                format!("{name}: {text}"),
                Action::Open(Window::Decisions, root),
            ));
        }
        doing = doing.max(does).max(if waiting > 0 {
            Doing::Waits
        } else {
            Doing::Rests
        });
    }
    let more = entries.len().saturating_sub(MAX_LINES);
    entries.truncate(MAX_LINES);
    let mut lines: Vec<String> = entries.iter().map(|(line, _)| line.clone()).collect();
    let mut menu: Vec<Item> = entries
        .into_iter()
        .map(|(line, action)| Item::Entry(line, Some(action)))
        .collect();
    if more > 0 {
        lines.push(format!("and {more} more"));
        menu.push(Item::Entry(format!("and {more} more"), None));
    }
    if !menu.is_empty() {
        menu.push(Item::Line);
    }
    for (text, window) in [
        ("Open Kodare", Window::Main),
        ("Decision Inbox", Window::Decisions),
        ("Tasks", Window::Tasks),
        ("Documents", Window::Documents),
    ] {
        menu.push(Item::Entry(text.into(), Some(Action::Open(window, None))));
    }
    if now == Now::Open {
        let take = Item::Entry(SCREENSHOT.into(), Some(Action::Screenshot));
        menu.extend([Item::Line, take]);
    }
    menu.push(Item::Line);
    let saves = now == Now::Alone && all.iter().any(saves);
    menu.push(match now {
        Now::Saving => Item::Menu(
            "Ending: the worklog is saved first".into(),
            vec![Item::Entry(
                format!("End {} now", count(all.len())),
                Some(Action::Stop),
            )],
        ),
        _ => stop(all.len(), running, saves),
    });
    Face { doing, lines, menu }
}

/// Says first what would end, when something runs. `saves`: Claude Code saves the worklog before that.
fn stop(terminals: usize, running: Vec<String>, saves: bool) -> Item {
    let now = |text: String| Item::Entry(text, Some(Action::Stop));
    let end = format!("End {}", count(terminals));
    if running.is_empty() {
        return now(if saves {
            format!("Save and end {}", count(terminals))
        } else {
            end
        });
    }
    let then = if saves {
        "Save and end them"
    } else {
        "End them now"
    };
    let mut below: Vec<Item> = running
        .into_iter()
        .take(MAX_LINES)
        .map(|line| Item::Entry(line, None))
        .collect();
    below.extend([Item::Line, now(then.into())]);
    Item::Menu(end, below)
}
