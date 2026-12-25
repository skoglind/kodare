//! Tells Claude Code that a file of the AI workspace grew over its limit; it compacts. Once per file until it is under
//! its limit again, and only at a quiet moment: the line asks for work. Without Kodare's hooks nothing is known, so
//! nothing is told.

use std::collections::BTreeSet;

use super::{at_rest, Given};
use crate::pty::hooks::ClaudeStatus;
use kodare_core::aiws::resolve::plain_path;
use serde::Serialize;

pub const KB: u64 = 1024;

const MEASURE_MS: i64 = 30_000;
const RETRY_MS: i64 = 5000;
/// The rest are counted.
const NAMED_MAX: usize = 3;
/// In bytes, of a path that is named.
const PATH_MAX: usize = 200;

/// A file over its limit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Oversize {
    /// Under the AI workspace, `/` separated; `CHANGELOG.md` is the project's own.
    pub path: String,
    pub bytes: u64,
    pub limit: u64,
    /// Its old text stays in Git's history; else a copy is kept before it is compacted.
    pub in_git: bool,
}

/// A repository chooses its file names, and Claude Code acts on the line: only a plain path is named, else its folder.
fn named(path: &str) -> String {
    let plain = |path: &str| path.len() <= PATH_MAX && plain_path(path);
    if plain(path) {
        return path.to_owned();
    }
    match path.split_once('/') {
        Some((folder, _)) if plain(folder) => format!("a file in {folder}/"),
        _ => "a file in the AI workspace".to_owned(),
    }
}

/// A file Git does not track says so: a copy is kept first, since its old text is nowhere else.
fn line(files: &[&Oversize]) -> String {
    let told = files.iter().take(NAMED_MAX).map(|f| {
        let (size, limit) = (f.bytes.div_ceil(KB), f.limit.div_ceil(KB));
        let copy = if f.in_git {
            ""
        } else {
            ", not in Git: keep a copy of it first"
        };
        format!("{} is {size} kB (limit {limit}{copy})", named(&f.path))
    });
    let mut told: Vec<String> = told.collect();
    if let Some(more) = files.len().checked_sub(NAMED_MAX).filter(|n| *n > 0) {
        told.push(format!("{more} more"));
    }
    format!(
        "Kodare: compact: {}; follow the worklog README",
        told.join(", ")
    )
}

/// What to tell, and the files it is about.
pub struct Notice {
    pub line: String,
    paths: Vec<String>,
}

#[derive(Default)]
pub struct Compact {
    /// The files told about, while over their limit.
    told: BTreeSet<String>,
    measured: Option<(i64, Vec<Oversize>)>,
    tried: Option<i64>,
}

impl Compact {
    /// With the files that another follower told of.
    pub fn since(told: BTreeSet<String>) -> Self {
        Self {
            told,
            ..Self::default()
        }
    }

    pub fn told(&self) -> &BTreeSet<String> {
        &self.told
    }

    /// Give the notice now, and tell [`Self::given`]. `now` only ever rises; `measure` may take a while.
    pub fn look(
        &mut self,
        status: Option<&ClaudeStatus>,
        held_by_usage: bool,
        now: i64,
        measure: impl FnOnce() -> Vec<Oversize>,
    ) -> Option<Notice> {
        let s = status?;
        if s.unhooked || !at_rest(s) || s.prompts == 0 || held_by_usage {
            return None;
        }
        if self.tried.is_some_and(|tried| now - tried < RETRY_MS) {
            return None;
        }
        let fresh = |(at, _): &(i64, Vec<Oversize>)| now - at < MEASURE_MS;
        let (_, over) = match self.measured.take().filter(fresh) {
            Some(measured) => self.measured.insert(measured),
            None => self.measured.insert((now, measure())),
        };
        self.told
            .retain(|path| over.iter().any(|f| f.path == *path));
        let fresh: Vec<&Oversize> = over
            .iter()
            .filter(|f| !self.told.contains(&f.path))
            .collect();
        if fresh.is_empty() {
            return None;
        }
        self.tried = Some(now);
        Some(Notice {
            line: line(&fresh),
            paths: fresh.iter().map(|f| f.path.clone()).collect(),
        })
    }

    pub fn given(&mut self, notice: Notice, given: Given) {
        if given != Given::Refused {
            self.told.extend(notice.paths);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::pty::cases;

    #[test]
    fn a_file_is_told_once_and_never_by_a_name_that_is_more_than_a_plain_path() {
        let quiet = cases::status(&json!({ "state": "idle", "prompts": 1 })).unwrap();
        for (path, plain) in [
            ("worklog/old-1.md", true),
            ("x`id`.md", false),
            ("a\n/clear", false),
        ] {
            let mut compact = Compact::default();
            let mut look = |at: i64| {
                let over = || {
                    vec![Oversize {
                        path: path.into(),
                        bytes: 4 * KB,
                        limit: KB,
                        in_git: true,
                    }]
                };
                let notice = compact.look(Some(&quiet), false, at, over)?;
                let line = notice.line.clone();
                compact.given(notice, Given::Sent);
                Some(line)
            };
            let line = look(0).unwrap();
            assert_eq!(line.contains(path), plain, "{line}");
            assert_eq!(look(10 * MEASURE_MS), None);
        }
    }
}
