//! What the programs in a terminal say they are doing: the Program Status Protocol (OSC 7501), revision 0.4. Only the state and
//! what is waited for are kept, not the program's texts.

/// The least recently updated one goes first.
const RECORDS: usize = 256;
/// Of a path's segments, and of characters in each.
const SEGMENTS: usize = 8;
const SEGMENT: usize = 32;

/// The question whether the terminal knows the protocol is answered with all it takes.
pub(super) const ANSWER: &str =
    "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

/// In the order of what matters most to the user, the least first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Status {
    /// At rest, also when the user has stopped it.
    Idle,
    /// It has finished, with a result.
    Done,
    Working,
    Error,
    /// It cannot go on before the user acts.
    Blocked(Option<Asks>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Asks {
    Permission,
    Question,
    /// A login or a password.
    Auth,
}

#[derive(Default)]
pub(super) struct Records {
    /// By path, the last updated last; the root's is empty.
    all: Vec<(String, Status)>,
}

impl Records {
    /// What follows `7501;`. A report that is not right is passed over whole.
    pub(super) fn report(&mut self, text: &str) {
        let (mut state, mut kind, mut id) = ("", "", "");
        for (key, value) in text.split(':').filter_map(|pair| pair.split_once('=')) {
            match key.trim() {
                "state" => state = value.trim(),
                "kind" => kind = value.trim(),
                "id" => id = value.trim(),
                _ => {}
            }
        }
        if !is_path(id) {
            return;
        }
        let status = match state {
            "idle" => Status::Idle,
            "working" => Status::Working,
            "done" => Status::Done,
            "error" => Status::Error,
            "blocked" => Status::Blocked(match kind {
                "permission" => Some(Asks::Permission),
                "question" => Some(Asks::Question),
                "auth" => Some(Asks::Auth),
                _ => None,
            }),
            "clear" => return self.all.retain(|(path, _)| !is_within(path, id)),
            _ => return,
        };
        self.all.retain(|(path, _)| path != id);
        if self.all.len() == RECORDS {
            self.all.remove(0);
        }
        self.all.push((id.to_owned(), status));
    }

    /// At a new prompt of the shell: what was under way is no more, what was finished stays.
    pub(super) fn prompt(&mut self) {
        self.all
            .retain(|(_, s)| !matches!(s, Status::Working | Status::Blocked(_)));
    }

    /// Of several, the one that matters most.
    pub(super) fn most(&self) -> Option<Status> {
        self.all.iter().map(|(_, status)| *status).max()
    }
}

/// An empty one is the root's.
fn is_path(id: &str) -> bool {
    let allowed = |b: u8| b.is_ascii_alphanumeric() || b"_.+-".contains(&b);
    id.is_empty()
        || id.split('/').count() <= SEGMENTS
            && id
                .split('/')
                .all(|s| (1..=SEGMENT).contains(&s.len()) && s.bytes().all(allowed))
}

fn is_within(path: &str, id: &str) -> bool {
    let rest = path.strip_prefix(id);
    id.is_empty() || rest.is_some_and(|r| r.is_empty() || r.starts_with('/'))
}
