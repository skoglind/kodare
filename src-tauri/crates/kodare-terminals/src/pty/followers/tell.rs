//! What waits to be told to Claude Code: a decision the user answered, a task sent back or moved, a picture judged. Kept until it was
//! told, is over, or the user drops it: several are one line, and none is told twice.

use std::collections::BTreeMap;

use kodare_core::decisions::model::is_decision_id;
use kodare_core::decisions::status::Status as Answering;
use kodare_core::tasks::model::Status;

use super::Given;
use crate::untold::{Moved, Untold};

/// The rest are counted.
const NAMED_MAX: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    Tell,
    Over,
    /// It cannot be seen now, so it waits.
    Hidden,
}

/// `what`: what happened to one of them; `cli` shows them.
fn line(items: &[Untold], what: impl Fn(&Untold) -> String, cli: &str) -> String {
    let mut named: Vec<String> = items.iter().take(NAMED_MAX).map(what).collect();
    if items.len() > NAMED_MAX {
        named.push(format!("{} more ({cli} list)", items.len() - NAMED_MAX));
    }
    let how = match items {
        [one] => format!("read it with `{cli} show {}`", one.id),
        _ => format!("read them with `{cli} show <id>`"),
    };
    format!("Kodare: {} — {how}.", named.join(", "))
}

pub fn answered_line(items: &[Untold]) -> String {
    let what = |a: &Untold| match a.version {
        0 | 1 => format!("{} answered", a.id),
        version => format!("{} answer corrected (version {version})", a.id),
    };
    line(items, what, "kodare-decision")
}

pub fn tasks_line(items: &[Untold]) -> String {
    let what = |t: &Untold| match t.moved {
        None => format!("{} sent back", t.id),
        Some(Moved { to, .. }) => format!("{} moved to {}", t.id, to.as_str()),
    };
    line(items, what, "kodare-task")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Approved,
    Rejected,
    /// Sent with a comment; nothing was judged.
    Sent,
}

/// A picture's verdict from the user.
#[derive(Debug, Clone)]
pub struct Reviewed {
    /// In wire form.
    pub name: String,
    pub version: u32,
    pub verdict: Verdict,
    pub comment: bool,
}

/// A project's, with the newest version given out: a list that is older than that does not have it yet.
#[derive(Debug, Clone)]
pub struct Reviews {
    pub newest: u32,
    pub pictures: Vec<Reviewed>,
}

impl Reviews {
    fn of(&self, u: &Untold) -> Option<&Reviewed> {
        // No version is given twice, and the picture may have been renamed.
        self.pictures.iter().find(|r| r.version == u.version)
    }
}

/// `reviews`: None when they cannot be read.
pub fn picture_stands(reviews: Option<&Reviews>, u: &Untold) -> Standing {
    match reviews {
        Some(all) if all.of(u).is_some() => Standing::Tell,
        // Judged again, taken back, gone or saved anew.
        Some(all) if u.version <= all.newest => Standing::Over,
        _ => Standing::Hidden,
    }
}

const NAME_MAX: usize = 100;

/// A file's name is text that anyone may have written.
fn is_plain(name: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-');
    name.len() <= NAME_MAX
        && name.bytes().all(plain)
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
}

/// The comment is not in it, only where it is.
pub fn reviewed_line(items: &[Untold], reviews: &Reviews) -> String {
    let mut look = items.len() > NAMED_MAX;
    let mut named = Vec::new();
    for u in items.iter().take(NAMED_MAX) {
        let Some(r) = reviews.of(u) else { continue };
        let plain = is_plain(&r.name);
        look |= r.comment || !plain;
        let picture = if plain {
            format!("picture {}", r.name)
        } else {
            format!("a picture (version {})", r.version)
        };
        let verdict = match r.verdict {
            Verdict::Approved => "approved",
            Verdict::Rejected => "rejected",
            Verdict::Sent => "sent to you",
        };
        let comment = if r.comment { " with a comment" } else { "" };
        named.push(format!("{picture} {verdict}{comment}"));
    }
    if items.len() > NAMED_MAX {
        named.push(format!("{} more", items.len() - NAMED_MAX));
    }
    let how = if look {
        " — read \"reviews\" in .kodare/pictures.json"
    } else {
        ""
    };
    format!("Kodare: {}{how}.", named.join(", "))
}

/// One project's.
#[derive(Default)]
pub struct Queue {
    /// By ID.
    waiting: BTreeMap<String, Untold>,
    kept: Vec<Untold>,
    /// The newest version by ID, of what was told.
    told: BTreeMap<String, u32>,
    /// What the last [`Self::cancel`] left untold.
    left: Vec<Untold>,
}

impl Queue {
    /// With what was left on disk.
    pub fn open(kept: Vec<Untold>) -> Self {
        let waiting = kept.iter().map(|u| (u.id.clone(), u.clone())).collect();
        Self {
            waiting,
            kept,
            ..Self::default()
        }
    }

    pub fn add(&mut self, item: Untold) {
        self.waiting.insert(item.id.clone(), item);
    }

    /// Several moves of one task are one, and none when it is back where Claude Code knows it.
    pub fn moved(&mut self, task: Untold) {
        let Some(Moved { from, to }) = task.moved else {
            return self.add(task);
        };
        let from = self.waiting.get(&task.id).map_or(from, |u| {
            // Only a task in review is sent back.
            u.moved.map_or(Status::InReview, |m| m.from)
        });
        if from == to {
            self.drop(&task.id);
        } else {
            self.add(Untold {
                moved: Some(Moved { from, to }),
                ..task
            });
        }
    }

    /// The user took it back.
    pub fn drop(&mut self, id: &str) {
        self.waiting.remove(id);
    }

    /// What to tell now, in the order of the IDs; what is over is dropped.
    pub fn look(&mut self, standing: impl Fn(&Untold) -> Standing) -> Vec<Untold> {
        let now = self.items();
        let (over, rest): (Vec<_>, Vec<_>) =
            now.into_iter().partition(|u| standing(u) == Standing::Over);
        for u in over {
            self.waiting.remove(&u.id);
        }
        rest.into_iter()
            .filter(|u| standing(u) == Standing::Tell)
            .collect()
    }

    /// A line about `items` is not wanted any more.
    pub fn unwanted(&self, items: &[Untold], standing: impl Fn(&Untold) -> Standing) -> bool {
        items
            .iter()
            .any(|u| !self.has(u) || standing(u) != Standing::Tell)
    }

    pub fn given(&mut self, items: &[Untold], given: Given) {
        if given == Given::Refused {
            return;
        }
        for u in items {
            self.told.insert(u.id.clone(), u.version);
            // One corrected meanwhile still waits.
            if self.has(u) {
                self.waiting.remove(&u.id);
            }
        }
    }

    pub fn told(&self) -> Vec<Untold> {
        let one = |(id, version): (&String, &u32)| Untold::new(id, *version);
        self.told.iter().map(one).collect()
    }

    pub fn cancel(&mut self) {
        self.left = self.items();
        self.waiting.clear();
    }

    /// What [`Self::cancel`] left untold waits again, but not where something newer does.
    pub fn undo_cancel(&mut self) {
        for u in std::mem::take(&mut self.left) {
            self.waiting.entry(u.id.clone()).or_insert(u);
        }
    }

    /// To be written now, when it is another than what is on disk; then tell [`Self::written`].
    pub fn to_keep(&self) -> Option<Vec<Untold>> {
        let items = self.items();
        (items != self.kept).then_some(items)
    }

    pub fn written(&mut self, items: Vec<Untold>) {
        self.kept = items;
    }

    fn has(&self, u: &Untold) -> bool {
        self.waiting.get(&u.id) == Some(u)
    }

    pub fn items(&self) -> Vec<Untold> {
        self.waiting.values().cloned().collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Pending,
    Answered,
    /// Superseded or withdrawn.
    Closed,
}

impl From<Answering> for State {
    fn from(status: Answering) -> Self {
        match status {
            Answering::Answered => State::Answered,
            Answering::Superseded | Answering::Withdrawn => State::Closed,
            Answering::Pending | Answering::Invalid => State::Pending,
        }
    }
}

/// As much of a decision as is needed here.
#[derive(Debug, Clone)]
pub struct Decision {
    pub id: String,
    pub state: State,
    /// Of its active answer; 0: none.
    pub version: u32,
    /// The answer was written by Kodare on this machine: Claude Code reads others in the files, and recorded those from
    /// the chat itself.
    pub by_kodare: bool,
    pub used: bool,
}

/// `decisions`: None when they cannot be read.
pub fn answer_stands(decisions: Option<&[Decision]>, u: &Untold) -> Standing {
    let Some(d) = decisions.and_then(|all| all.iter().find(|d| d.id == u.id)) else {
        return Standing::Hidden;
    };
    if d.used || d.state == State::Closed || d.version > u.version {
        Standing::Over
    } else if d.state == State::Answered && d.by_kodare && d.version == u.version {
        Standing::Tell
    } else {
        Standing::Hidden
    }
}

/// The user's answer in Kodare. None: not a decision's ID, which goes into a line.
pub fn answer(id: &str, version: u32) -> Option<Untold> {
    is_decision_id(id).then(|| Untold::new(id, version))
}

/// `now`: its status; None when it is not there or cannot be read.
pub fn task_stands(now: Option<Status>, u: &Untold) -> Standing {
    let set = u.moved.map_or(Status::InProgress, |m| m.to);
    match now {
        Some(now) if now == set => Standing::Tell,
        Some(_) => Standing::Over,
        None => Standing::Hidden,
    }
}

/// `moved`: None when it was sent back. None: not a task's ID, which goes into a line.
pub fn task(id: &str, moved: Option<Moved>) -> Option<Untold> {
    let digits = id.strip_prefix("TASK-")?;
    let six = digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit());
    six.then(|| Untold {
        moved,
        ..Untold::new(id, 1)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_told_only_while_it_is_the_users_newest_and_unused() {
        type Change = fn(&mut Decision);
        let cases: [(Change, Standing); 6] = [
            (|_| (), Standing::Tell),
            (|d| d.used = true, Standing::Over),
            (|d| d.state = State::Closed, Standing::Over),
            (|d| d.version = 2, Standing::Over),
            (|d| d.state = State::Pending, Standing::Hidden),
            // Written into the file by someone else.
            (|d| d.by_kodare = false, Standing::Hidden),
        ];
        for (n, (change, stands)) in cases.into_iter().enumerate() {
            let mut decision = Decision {
                id: "DEC-000001".into(),
                state: State::Answered,
                version: 1,
                by_kodare: true,
                used: false,
            };
            change(&mut decision);
            let item = answer("DEC-000001", 1).unwrap();
            assert_eq!(answer_stands(Some(&[decision]), &item), stands, "{n}");
        }
    }

    #[test]
    fn only_an_id_and_a_plain_name_go_into_a_line() {
        for id in [
            "TASK-1",
            "TASK-000001; rm",
            "TASK-00000\u{0661}",
            "DEC-000001",
        ] {
            assert_eq!(task(id, None), None, "{id}");
        }
        assert_eq!(answer("DEC-000001\r/clear", 1), None);
        for name in ["a b.png", "x`id`.png", "-rf", "../x", "a\n", ""] {
            let picture = Reviewed {
                name: name.into(),
                version: 3,
                verdict: Verdict::Approved,
                comment: false,
            };
            let reviews = Reviews {
                newest: 3,
                pictures: vec![picture],
            };
            let line = reviewed_line(&[Untold::new("x", 3)], &reviews);
            assert!(line.contains("a picture (version 3) approved"), "{line}");
        }
    }

    #[test]
    fn what_was_left_untold_waits_again_after_an_undo() {
        let one = Untold::new;
        let mut queue = Queue::open(vec![one("DEC-000001", 1), one("DEC-000002", 1)]);
        queue.cancel();
        // Corrected meanwhile: the newer one stays.
        queue.add(one("DEC-000002", 2));
        queue.undo_cancel();
        let both = [one("DEC-000001", 1), one("DEC-000002", 2)];
        assert_eq!(queue.items(), both);
        queue.given(&both, Given::Sent);
        queue.undo_cancel();
        assert_eq!(queue.items(), []);
    }

    #[test]
    fn what_could_not_be_written_is_written_with_the_next_look() {
        let item = task("TASK-000001", None).unwrap();
        let mut queue = Queue::default();
        assert_eq!(queue.to_keep(), None);
        queue.add(item.clone());
        assert_eq!(queue.to_keep(), Some(vec![item.clone()]));
        assert_eq!(queue.to_keep(), Some(vec![item.clone()]));
        queue.written(vec![item]);
        assert_eq!(queue.to_keep(), None);
    }
}
