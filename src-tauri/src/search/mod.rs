//! Content search, line by line: a text or a regular expression.
//! The files are the Explorer's: its filter and Git's ignore rules ([`crate::fs::walk`]); binary and large files are
//! skipped, other encodings searched decoded, as Documents shows them. One hit per matching line, sent in batches.

pub mod commands;

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use kodare_core::platform::sys::{self, BorrowedFd};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::fs::exclude::Exclude;
use crate::fs::read::{bounded_text, Bounded};
use crate::fs::walk::{walk_within, Visit, MAX_FILES};
use crate::fs::{guard, relpath};

pub const MAX_HITS: usize = 1_000;
/// Larger files are not searched: the editable limit.
pub const MAX_FILE_BYTES: u64 = crate::fs::read::EDITABLE_MAX;
/// Unicode scalar values.
pub const SNIPPET_CHARS: usize = 200;
/// A batch is sent when it has this many hits, or when it is old enough.
const BATCH_HITS: usize = 50;
const BATCH_AGE: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// A wire path relative to the root.
    pub path: String,
    /// From 1.
    pub line: u32,
    /// The first match's `[start, end)` in the line, in UTF-16 code units, CodeMirror's.
    pub column: [u32; 2],
    /// At most [`SNIPPET_CHARS`] characters around the first match.
    pub snippet: String,
    /// Every match in the snippet, `[start, end)` in its UTF-16 code units.
    pub highlights: Vec<[u32; 2]>,
    /// The snippet starts after the line's start; `cut_end`: it ends before the line's end.
    pub cut_start: bool,
    pub cut_end: bool,
}

/// Batches of hits, then `done` once.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchMessage {
    Hits(Vec<Hit>),
    #[serde(rename_all = "camelCase")]
    Done {
        /// At [`MAX_HITS`], or at the walk's file cap.
        limited: bool,
        /// Text files over [`MAX_FILE_BYTES`], not searched.
        too_large: usize,
        /// Stopped, as the regular expression takes too long.
        too_slow: bool,
        /// By a newer search or `search_cancel`.
        cancelled: bool,
    },
}

/// In characters.
pub const MAX_QUERY_CHARS: usize = 200;
/// Of a line, in bytes: how far a regular expression is matched. The slowest there are take seconds for this much, and
/// cannot be stopped within it.
pub const MAX_REGEX_LINE: usize = 64 * 1024;
/// Of matching in all, without the reading; no other search comes near it.
const PATIENCE: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub text: String,
    pub match_case: bool,
    pub whole_word: bool,
    pub regex: bool,
}

/// The text of a file that is open with unsaved changes, searched instead of the file.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct UnsavedText {
    /// A wire path relative to the root.
    pub path: String,
    pub text: String,
}

#[derive(Debug)]
pub struct Pattern {
    re: Regex,
    /// It may match a line break, so each line is searched by itself.
    by_line: bool,
    /// Shorter in the tests.
    pub patience: Duration,
}

/// One that matches an empty string is refused: it would report every line.
pub fn compile(query: &Query) -> AppResult<Pattern> {
    let invalid = |text: String| Err(AppError::Invalid(text));
    if query.text.is_empty() {
        return invalid("the search is empty".into());
    }
    if query.text.chars().count() > MAX_QUERY_CHARS {
        return invalid(format!(
            "the search is longer than {MAX_QUERY_CHARS} characters"
        ));
    }
    let build = |source: &str| {
        RegexBuilder::new(source)
            .case_insensitive(!query.match_case)
            // `^` and `$` are a line's, with CodeMirror's line breaks, which `.` never matches.
            .multi_line(true)
            .crlf(true)
            .build()
            .map_err(|e| {
                AppError::Invalid(match e {
                    regex::Error::CompiledTooBig(_) => {
                        "the regular expression is too large".to_owned()
                    }
                    e => {
                        // Its last line; those before it draw where the fault is.
                        let text = e.to_string();
                        let why = text.lines().last().unwrap_or_default();
                        let why = why.strip_prefix("error: ").unwrap_or(why);
                        format!("not a regular expression: {why}")
                    }
                })
            })
    };
    let source = if query.regex {
        // By itself first: in the brackets below `a)(b` would be a whole one.
        if build(&query.text)?.is_match("") {
            return invalid("the regular expression matches every line".into());
        }
        query.text.clone()
    } else {
        regex::escape(&query.text)
    };
    Ok(Pattern {
        re: build(&if query.whole_word {
            format!(r"\b{{start-half}}(?:{source})\b{{end-half}}")
        } else {
            source
        })?,
        by_line: query.regex,
        patience: PATIENCE,
    })
}

/// Cut at line breaks; cancellation is checked between chunks and between hits.
const CHUNK_BYTES: usize = 256 * 1024;

/// The folder `wire` names, empty for the whole root: an existing one inside `root`, reached
/// through real folders only, as the walk enters no link.
pub fn scope_in(root: &Path, wire: &str) -> AppResult<PathBuf> {
    let rel = relpath::decode(wire)?;
    let mut scope = PathBuf::new();
    for c in rel.components() {
        match c {
            Component::Normal(name) => scope.push(name),
            Component::CurDir => {}
            _ => return Err(AppError::OutsideRoot(guard::shown(&rel))),
        }
    }
    if scope.as_os_str().is_empty() {
        return Ok(scope);
    }
    let canonical = guard::resolve_in_root(root, &scope)?;
    if !canonical.is_dir() {
        return Err(AppError::NotADirectory(guard::shown(&scope)));
    }
    if canonical != root.join(&scope) {
        return Err(AppError::Invalid(format!(
            "{} is a link: search in the folder it leads to instead",
            guard::shown(&scope)
        )));
    }
    Ok(scope)
}

/// The hits on their way to the page.
struct Hits<'a> {
    pattern: &'a Pattern,
    cancel: &'a AtomicBool,
    send: &'a mut dyn FnMut(SearchMessage),
    batch: Vec<Hit>,
    batch_started: Instant,
    total: usize,
    capped: bool,
    spent: Duration,
}

impl Hits<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// When the batch is full or old enough, or by `force`.
    fn flush(&mut self, force: bool) {
        if !self.batch.is_empty()
            && (force
                || self.batch.len() >= BATCH_HITS
                || self.batch_started.elapsed() >= BATCH_AGE)
        {
            (self.send)(SearchMessage::Hits(std::mem::take(&mut self.batch)));
        }
    }

    fn too_slow(&self) -> bool {
        self.spent >= self.pattern.patience
    }

    fn search(&mut self, path: &str, text: &str) -> Visit {
        let (started, before) = (Instant::now(), self.spent);
        self.search_lines(path, text, &mut |hits| {
            hits.spent = before + started.elapsed();
            hits.cancelled() || hits.too_slow()
        })
    }

    fn search_lines(
        &mut self,
        path: &str,
        text: &str,
        stop: &mut dyn FnMut(&mut Self) -> bool,
    ) -> Visit {
        let mut lines = LineCounter::new(text);
        for (offset, chunk) in chunks(text, CHUNK_BYTES) {
            let mut at = 0;
            while at < chunk.len() {
                if stop(self) {
                    return Visit::Stop;
                }
                if !self.pattern.by_line {
                    match self.pattern.re.find_at(chunk, at) {
                        Some(m) => at = m.start(),
                        None => break,
                    }
                }
                let (start, end) = line_bounds(text, offset + at);
                at = end + 1 - offset;
                let line = &text[start..end];
                let read = if self.pattern.by_line {
                    line.floor_char_boundary(MAX_REGEX_LINE)
                } else {
                    line.len()
                };
                let Some(mut hit) = hit_in_line(&self.pattern.re, path, line, read) else {
                    continue;
                };
                if self.total == MAX_HITS {
                    self.capped = true;
                    return Visit::Stop;
                }
                self.total += 1;
                hit.line = lines.line_of(start) as u32 + 1;
                if self.batch.is_empty() {
                    self.batch_started = Instant::now();
                }
                self.batch.push(hit);
                self.flush(false);
            }
        }
        Visit::Continue
    }
}

/// Only the files under `scope` (from [`scope_in`]; empty: all), chosen as a search of the whole root would. Those in
/// `unsaved` are searched in that text, first. `root`: canonical. Returns when done or cancelled.
pub fn run(
    root: &Path,
    scope: &Path,
    pattern: &Pattern,
    exclude: &Exclude,
    unsaved: &[UnsavedText],
    cancel: &AtomicBool,
    send: &mut dyn FnMut(SearchMessage),
) {
    let mut hits = Hits {
        pattern,
        cancel,
        send,
        batch: Vec::new(),
        batch_started: Instant::now(),
        total: 0,
        capped: false,
        spent: Duration::ZERO,
    };
    let mut too_large = 0usize;
    for file in unsaved {
        if matches!(hits.search(&file.path, &file.text), Visit::Stop) {
            break;
        }
    }
    let stop = || cancel.load(Ordering::Relaxed);
    let walk_limited = !hits.capped
        && !hits.too_slow()
        && walk_within(root, scope, exclude, MAX_FILES, &stop, &mut |found| {
            hits.flush(false);
            // Links are listed for Ctrl+P but not searched: their targets inside the root are searched
            // themselves.
            if found.link {
                return Visit::Continue;
            }
            let path = relpath::encode(found.rel);
            if unsaved.iter().any(|u| u.path == path) {
                return Visit::Continue;
            }
            match searchable_text(found.dir, found.name) {
                Searchable::Text(text) => hits.search(&path, &text),
                Searchable::TooLarge => {
                    too_large += 1;
                    Visit::Continue
                }
                Searchable::No => Visit::Continue,
            }
        });
    let cancelled = hits.cancelled();
    if !cancelled {
        hits.flush(true);
    }
    let limited = hits.capped || walk_limited;
    let too_slow = hits.too_slow();
    send(SearchMessage::Done {
        limited,
        too_large,
        too_slow,
        cancelled,
    });
}

/// Pieces of about `size` bytes, each ending at a line break or the end, with their offsets.
fn chunks(text: &str, size: usize) -> impl Iterator<Item = (usize, &str)> {
    let mut start = 0;
    std::iter::from_fn(move || {
        if start >= text.len() {
            return None;
        }
        let mut end = (start + size).min(text.len());
        if end < text.len() {
            end = text.as_bytes()[end..]
                .iter()
                .position(|&b| b == b'\n' || b == b'\r')
                .map_or(text.len(), |i| end + i + 1);
        }
        let piece = (start, &text[start..end]);
        start = end;
        Some(piece)
    })
}

/// By byte offset, with CodeMirror's line breaks (`\r\n`, `\r`, `\n`). Ask in increasing order.
struct LineCounter<'a> {
    bytes: &'a [u8],
    pos: usize,
    line: usize,
}

impl<'a> LineCounter<'a> {
    fn new(text: &'a str) -> Self {
        LineCounter {
            bytes: text.as_bytes(),
            pos: 0,
            line: 0,
        }
    }

    fn line_of(&mut self, offset: usize) -> usize {
        while self.pos < offset {
            match self.bytes[self.pos] {
                b'\n' => self.line += 1,
                b'\r' if self.bytes.get(self.pos + 1) != Some(&b'\n') => self.line += 1,
                _ => {}
            }
            self.pos += 1;
        }
        self.line
    }
}

/// The line around byte `at`, without its breaks.
fn line_bounds(text: &str, at: usize) -> (usize, usize) {
    let bytes = text.as_bytes();
    let is_break = |b: &u8| *b == b'\n' || *b == b'\r';
    let start = bytes[..at].iter().rposition(is_break).map_or(0, |i| i + 1);
    let end = bytes[at..]
        .iter()
        .position(is_break)
        .map_or(bytes.len(), |i| at + i);
    (start, end)
}

enum Searchable {
    Text(String),
    TooLarge,
    /// Not a regular file, binary or unreadable.
    No,
}

/// Opened as `name` in the walk's own directory descriptor, never through a link, so a folder
/// swapped meanwhile cannot hand search a file from outside the root.
fn searchable_text(dir: BorrowedFd, name: &OsStr) -> Searchable {
    let read = || -> std::io::Result<Searchable> {
        let mut file = std::fs::File::from(crate::fs::beneath::open_child(
            dir,
            name,
            sys::O_RDONLY | sys::O_NONBLOCK,
        )?);
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Ok(Searchable::No);
        }
        // Of a large file only the start is read.
        let max = if meta.len() > MAX_FILE_BYTES {
            0
        } else {
            MAX_FILE_BYTES
        };
        Ok(match bounded_text(&mut file, max)? {
            Bounded::Text(text) | Bounded::Decoded { text, .. } => Searchable::Text(text),
            Bounded::TooLarge => Searchable::TooLarge,
            Bounded::Binary => Searchable::No,
        })
    };
    read().unwrap_or(Searchable::No)
}

fn utf16_len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// The byte offset `n` characters before `at` (or 0), and how many characters that was.
fn back_chars(s: &str, at: usize, n: usize) -> (usize, usize) {
    let mut taken = 0;
    let mut pos = at;
    for (i, _) in s[..at].char_indices().rev() {
        if taken == n {
            break;
        }
        pos = i;
        taken += 1;
    }
    (pos, taken)
}

/// The byte offset `n` characters after `at` (or the end), and how many characters that was.
fn forward_chars(s: &str, at: usize, n: usize) -> (usize, usize) {
    let mut taken = 0;
    let mut end = at;
    for (i, c) in s[at..].char_indices() {
        if taken == n {
            break;
        }
        end = at + i + c.len_utf8();
        taken += 1;
    }
    (end, taken)
}

/// Without the line's number; the match is looked for in its first `read` bytes. Only the snippet is examined beyond
/// the first match, so a long line costs little.
fn hit_in_line(re: &Regex, path: &str, line: &str, read: usize) -> Option<Hit> {
    let first = re.find(&line[..read])?;
    let column = [
        utf16_len(&line[..first.start()]),
        utf16_len(&line[..first.end()]),
    ];
    let match_chars = first.as_str().chars().take(SNIPPET_CHARS).count();
    let (from, to) = if match_chars == SNIPPET_CHARS {
        // The match alone fills the snippet.
        (
            first.start(),
            forward_chars(line, first.start(), SNIPPET_CHARS).0,
        )
    } else {
        let budget = SNIPPET_CHARS - match_chars;
        let (_, before) = back_chars(line, first.start(), budget);
        let (_, after) = forward_chars(line, first.end(), budget);
        let take_before = before.min(budget / 2).max(budget.saturating_sub(after));
        let take_before = take_before.min(before);
        let take_after = (budget - take_before).min(after);
        (
            back_chars(line, first.start(), take_before).0,
            forward_chars(line, first.end(), take_after).0,
        )
    };
    let snippet = &line[from..to];
    // From the line's start, so that a cut does not count as one; `$` may be the cut.
    let shown = &line[..to];
    let whole = line.len() == to;
    let mut highlights = Vec::new();
    let mut next = Some((first.start(), first.end().min(to)));
    while let Some((start, end)) = next {
        highlights.push([utf16_len(&line[from..start]), utf16_len(&line[from..end])]);
        next = re
            .find_at(shown, end)
            .filter(|m| m.start() < m.end() && (whole || m.end() < to))
            .map(|m| (m.start(), m.end()));
    }
    Some(Hit {
        path: path.to_owned(),
        line: 0,
        column,
        snippet: snippet.to_owned(),
        highlights,
        cut_start: from > 0,
        cut_end: to < line.len(),
    })
}
