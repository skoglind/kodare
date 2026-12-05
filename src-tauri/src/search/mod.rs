//! Content search (AC-M3-31, REQ-SRCH-02/-03/-06, ADR-0015, D-040).
//!
//! The query is literal text except `*` (any run of characters within a line) and `?` (one character); matching is
//! case-insensitive (Unicode) and per line. Files come from the breadth-first walk ([`crate::fs::walk`]) under the
//! Explorer filter and Git's ignore rules ([`crate::fs::walk::Filter`]); binary files (as Documents judges them,
//! [`crate::fs::read::bounded_text`]) and files over 5 MiB are skipped; text in another encoding is searched as
//! Documents shows it, decoded (T-INV-63). One hit per matching line, at most [`MAX_HITS`]. Results are handed out in batches; a search stops when its cancel flag is
//! set (a new search in the same project, or `search_cancel`). A search may be limited to one folder of the project,
//! its scope ([`scope_in`], [`run_within`]; TASK-000102).

pub mod commands;

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use kodare_core::platform::sys::{self, BorrowedFd};
use regex::{Regex, RegexBuilder};
use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::fs::read::{bounded_text, Bounded};
use crate::fs::walk::{walk_within, Filter, Visit, MAX_FILES};
use crate::fs::{guard, relpath};

/// At most this many hits per search.
pub const MAX_HITS: usize = 1_000;
/// Files larger than this are not searched (REQ-SRCH-06: "5 MB", MiB as everywhere, D-028): the editable limit.
pub const MAX_FILE_BYTES: u64 = crate::fs::read::EDITABLE_MAX;
/// Snippets are at most this many characters (Unicode scalar values).
pub const SNIPPET_CHARS: usize = 200;
/// A batch is sent when it has this many hits or is this old.
const BATCH_HITS: usize = 50;
const BATCH_AGE: Duration = Duration::from_millis(50);

/// One matching line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// Wire path relative to the root.
    pub path: String,
    /// 1-based line number.
    pub line: u32,
    /// The first match's `[start, end)` within the line, in UTF-16 code units (CodeMirror's unit).
    pub column: [u32; 2],
    /// At most [`SNIPPET_CHARS`] characters of the line around the first match.
    pub snippet: String,
    /// Every match within the snippet, `[start, end)` in UTF-16 code units of `snippet`.
    pub highlights: Vec<[u32; 2]>,
    /// The snippet starts after / ends before the line's start / end.
    pub cut_start: bool,
    pub cut_end: bool,
}

/// What a search sends over its channel: batches of hits, then `done` once.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchMessage {
    Hits(Vec<Hit>),
    #[serde(rename_all = "camelCase")]
    Done {
        /// Stopped at [`MAX_HITS`] hits or at the walk's file cap.
        limited: bool,
        /// Stopped by a newer search or `search_cancel`.
        cancelled: bool,
        files_searched: u32,
    },
}

/// The regex for a query: every character literal except `*` and `?` (AC-M3-31).
pub fn wildcard_regex(query: &str) -> String {
    let mut out = String::with_capacity(query.len() * 2);
    let mut buf = [0u8; 4];
    for ch in query.chars() {
        match ch {
            '*' => out.push_str(".*?"),
            '?' => out.push('.'),
            c => out.push_str(&regex::escape(c.encode_utf8(&mut buf))),
        }
    }
    out
}

/// Longest accepted query (characters).
pub const MAX_QUERY_CHARS: usize = 200;

/// The compiled, case-insensitive matcher. A query that can match an empty string (empty, or only `*`) is refused:
/// it would report every line.
pub fn compile(query: &str) -> AppResult<Regex> {
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err(AppError::Invalid(format!(
            "the search is longer than {MAX_QUERY_CHARS} characters"
        )));
    }
    let re = RegexBuilder::new(&wildcard_regex(query))
        .case_insensitive(true)
        .unicode(true)
        // `.` (from `?` and `*`) never matches `\r` or `\n`: a match stays within one line, as CodeMirror splits them.
        .crlf(true)
        .size_limit(1 << 20)
        .build()
        .map_err(|e| AppError::Invalid(format!("the search cannot be used: {e}")))?;
    if re.is_match("") {
        return Err(AppError::Invalid(
            "the search needs at least one character besides * ".into(),
        ));
    }
    Ok(re)
}

/// Matching is done over chunks of about this size, cut at line breaks; cancellation is checked between chunks
/// and between hits (F-T-M3-04-01).
const CHUNK_BYTES: usize = 256 * 1024;

/// The search scope (TASK-000102): the folder wire path `wire` names (empty = the whole root), as a relative path of
/// plain names. The guard checks it: no `..` or absolute path, and an existing folder inside `root` (canonical)
/// reached through real folders only, as the walk enters no link (so a scope is always inside the project).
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

/// Runs a search over `root` (canonical) and sends batches to `send`; returns when done or cancelled.
pub fn run(
    root: &Path,
    re: &Regex,
    filter: Filter<'_>,
    cancel: &AtomicBool,
    send: &mut dyn FnMut(SearchMessage),
) {
    run_within(root, Path::new(""), re, filter, cancel, send);
}

/// [`run`] over the files under `scope` only (from [`scope_in`]; empty = the whole root): hits, the hit cap and
/// `files_searched` count that folder's files, chosen as a search of the whole root would (TASK-000102).
pub fn run_within(
    root: &Path,
    scope: &Path,
    re: &Regex,
    filter: Filter<'_>,
    cancel: &AtomicBool,
    send: &mut dyn FnMut(SearchMessage),
) {
    let stop = || cancel.load(Ordering::Relaxed);
    let mut batch: Vec<Hit> = Vec::new();
    let mut batch_started = Instant::now();
    let mut total = 0usize;
    let mut files = 0u32;
    let mut hit_cap = false;
    // Sends the pending batch when it is full or old enough (also while files are skipped, F-T-M3-04-04).
    let mut flush = |batch: &mut Vec<Hit>, started: Instant, force: bool| {
        if !batch.is_empty()
            && (force || batch.len() >= BATCH_HITS || started.elapsed() >= BATCH_AGE)
        {
            send(SearchMessage::Hits(std::mem::take(batch)));
        }
    };
    let walk_limited = walk_within(root, scope, filter, MAX_FILES, &stop, &mut |found| {
        flush(&mut batch, batch_started, false);
        // Links are listed for Ctrl+P but not searched: their targets inside the root are searched themselves.
        if found.link {
            return Visit::Continue;
        }
        let Some(text) = searchable_text(found.dir, found.name) else {
            return Visit::Continue;
        };
        files += 1;
        let path = relpath::encode(found.rel);
        let mut lines = LineCounter::new(&text);
        let mut last_line = usize::MAX;
        for (offset, chunk) in chunks(&text, CHUNK_BYTES) {
            if stop() {
                return Visit::Stop;
            }
            for m in re.find_iter(chunk) {
                let start = offset + m.start();
                let index = lines.line_of(start);
                if index == last_line {
                    continue; // one hit per line: the first match
                }
                last_line = index;
                if total == MAX_HITS {
                    hit_cap = true;
                    return Visit::Stop;
                }
                let (line_start, line_end) = line_bounds(&text, start);
                let line = &text[line_start..line_end];
                let Some(hit) = hit_in_line(re, &path, index, line) else {
                    continue;
                };
                total += 1;
                if batch.is_empty() {
                    batch_started = Instant::now();
                }
                batch.push(hit);
                flush(&mut batch, batch_started, false);
                if stop() {
                    return Visit::Stop;
                }
            }
        }
        Visit::Continue
    });
    let cancelled = stop();
    if !cancelled {
        flush(&mut batch, batch_started, true);
    }
    send(SearchMessage::Done {
        limited: hit_cap || walk_limited,
        cancelled,
        files_searched: files,
    });
}

/// `text` in pieces of about `size` bytes, each ending at a line break (or the end), with their offsets. A match never
/// spans lines, so none is cut.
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

/// Line numbers by byte offset, with CodeMirror's line breaks: `\r\n`, `\r` and `\n` (F-T-M3-04-09). Offsets must
/// be asked for in increasing order.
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

/// The line around byte `at`: from after the previous line break to before the next one.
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

/// The file's text, or `None` when it is not searched (not a regular file, too large, binary, unreadable). The same
/// bounded read as Documents (`fs::read::bounded_text`): the first 8 KiB decide "binary" before the rest is read
/// (F-T-M3-04-03, F-M3-A-07). Opened as `name` in the walk's directory descriptor (beneath the root, J16, D-146),
/// never through a link, so a directory swapped meanwhile cannot hand search a file from outside the root.
fn searchable_text(dir: BorrowedFd, name: &OsStr) -> Option<String> {
    let mut file = std::fs::File::from(
        crate::fs::beneath::open_child(dir, name, sys::O_RDONLY | sys::O_NONBLOCK).ok()?,
    );
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    match bounded_text(&mut file, MAX_FILE_BYTES).ok()? {
        Bounded::Text(text) | Bounded::Decoded { text, .. } => Some(text),
        Bounded::Binary | Bounded::TooLarge => None,
    }
}

fn utf16_len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// Byte offset `n` characters before `at` in `s` (or 0), and how many characters that was.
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

/// Byte offset `n` characters after `at` in `s` (or its end), and how many characters that was.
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

/// The hit for `line` (0-based `index`), if the query matches it. Only the snippet window is examined beyond the
/// first match, so a long line costs little (F-T-M3-04-01).
pub fn hit_in_line(re: &Regex, path: &str, index: usize, line: &str) -> Option<Hit> {
    let first = re.find(line)?;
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
    let highlights = re
        .find_iter(snippet)
        .filter(|m| m.start() < m.end())
        .map(|m| {
            [
                utf16_len(&snippet[..m.start()]),
                utf16_len(&snippet[..m.end()]),
            ]
        })
        .collect();
    Some(Hit {
        path: path.to_owned(),
        line: index as u32 + 1,
        column,
        snippet: snippet.to_owned(),
        highlights,
        cut_start: from > 0,
        cut_end: to < line.len(),
    })
}
