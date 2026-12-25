//! Reading, checking and writing a task file: YAML front matter between `---` lines, then Markdown.
//! Untrusted: the safe parser of [`crate::records::yaml`], size limits, and no control characters but tab and
//! newline. Unknown front matter fields, sections and log lines are kept as they are.

use std::collections::HashSet;

use super::model::{
    is_task_id, Actor, Assignee, Kept, LogEntry, Section, Status, Task, SCHEMA_VERSION,
};
use crate::records::check::{
    self, control_char, enumerated, index, list, shorten, text, wrong_type, Code, Cx, Limit, Obj,
    Problem,
};
use crate::records::yaml::{self, flow_scalar, scalar, Node, Pos, Value};

/// The safe parser's limit: 256 KiB.
pub const MAX_FILE_BYTES: usize = yaml::MAX_BYTES;
/// In characters; one line.
pub const MAX_TITLE: usize = 200;
pub const MAX_LABELS: usize = 20;
/// One label, in characters.
pub const MAX_LABEL: usize = 40;
pub const MAX_REFS: usize = 50;
/// One reference, in characters.
pub const MAX_REF: usize = 128;
/// In characters.
pub const MAX_REASON: usize = 1000;
/// The description, the done-when text and each other section, in UTF-8 bytes.
pub const MAX_TEXT_BYTES: usize = 64 * 1024;
/// One log line's text, in characters.
pub const MAX_LOG_TEXT: usize = 2000;

/// In the order Kodare writes them.
pub const FIELDS: &[&str] = &[
    "schema_version",
    "id",
    "title",
    "status",
    "created_at",
    "updated_at",
    "created_by",
    "assignee",
    "labels",
    "blocked_reason",
    "blocked_from",
    "refs",
];

/// For `kodare-task new`; the other fields are the command's.
pub const DRAFT_FIELDS: &[&str] = &["schema_version", "title", "assignee", "labels", "refs"];

const DESCRIPTION: &str = "Description";
const DONE_WHEN: &str = "Done when";
const LOG: &str = "Log";

/// What `kodare-task new` and Kodare's quick-add create a task from.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Draft {
    pub title: String,
    /// None: the creator's default (`claude`).
    pub assignee: Option<Assignee>,
    pub labels: Vec<String>,
    pub refs: Vec<String>,
    pub description: String,
    pub done_when: String,
    pub sections: Vec<Section>,
}

fn problem(code: Code, path: &str, line: Option<u32>, message: impl Into<String>) -> Problem {
    Problem {
        code,
        path: path.to_owned(),
        message: message.into(),
        line,
        column: line.map(|_| 1),
    }
}

/// Without a BOM, CRLF as LF.
fn text_of(bytes: &[u8]) -> Result<String, Problem> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(problem(
            Code::TooLarge,
            "",
            None,
            format!(
                "the file is {} bytes; at most {MAX_FILE_BYTES} are read",
                bytes.len()
            ),
        ));
    }
    let text = std::str::from_utf8(bytes).map_err(|e| {
        let line = bytes[..e.valid_up_to()]
            .iter()
            .filter(|&&b| b == b'\n')
            .count()
            + 1;
        problem(
            Code::NotUtf8,
            "",
            Some(u32::try_from(line).unwrap_or(u32::MAX)),
            "the file is not valid UTF-8",
        )
    })?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    Ok(text.replace("\r\n", "\n"))
}

/// The front matter and the body after it, with the body's first line number.
fn split(text: &str) -> Result<(&str, &str, u32), Problem> {
    let no_front = || {
        problem(
            Code::YamlSyntax,
            "",
            Some(1),
            "a task file starts with its front matter: a line ---, the fields, and a line --- again",
        )
    };
    let rest = text
        .strip_prefix("---\n")
        .or_else(|| (text == "---").then_some(""))
        .ok_or_else(no_front)?;
    let mut offset = 0;
    for (line, l) in (2u32..).zip(rest.split_inclusive('\n')) {
        let bare = l.strip_suffix('\n').unwrap_or(l).trim_end();
        if bare == "---" || bare == "..." {
            let front = &rest[..offset];
            let body = &rest[offset + l.len()..];
            return Ok((front, body, line + 1));
        }
        offset += l.len();
    }
    Err(problem(
        Code::YamlSyntax,
        "",
        Some(1),
        "the front matter has no closing --- line",
    ))
}

/// The parser counts from the front matter's first line; the file has the `---` line before it.
fn shift(mut problems: Vec<Problem>) -> Vec<Problem> {
    for p in &mut problems {
        if let Some(l) = p.line.as_mut() {
            *l += 1;
        }
    }
    problems
}

/// Without a heading: the text before the first one.
struct RawSection {
    heading: Option<String>,
    line: u32,
    /// After the blank lines trimmed.
    text_line: u32,
    text: String,
}

/// Inner blank lines are kept.
pub(super) fn trim_blank_lines(s: &str) -> String {
    let lines: Vec<&str> = s.split('\n').collect();
    let first = lines.iter().position(|l| !l.trim().is_empty());
    let last = lines.iter().rposition(|l| !l.trim().is_empty());
    match (first, last) {
        (Some(a), Some(b)) => lines[a..=b].join("\n"),
        _ => String::new(),
    }
}

/// An open code block: its mark (` or ~), how many there are of it, and its first line's number.
#[derive(Clone, Copy)]
struct Fence {
    mark: char,
    length: usize,
    line: usize,
}

impl Fence {
    /// The mark that starts `line`, at most three spaces in, how many there are, and what follows.
    fn run(line: &str) -> Option<(char, usize, &str)> {
        let bare = line.trim_start_matches(' ');
        let mark = bare.chars().next().filter(|c| matches!(c, '`' | '~'))?;
        let rest = bare.trim_start_matches(mark);
        let length = bare.len() - rest.len();
        (length >= 3 && line.len() - bare.len() <= 3).then_some((mark, length, rest))
    }

    /// Whether `line` belongs to a code block, as CommonMark reads it: one ends only with at least as many
    /// of the same mark and nothing after them.
    fn takes(open: &mut Option<Self>, line: &str, number: usize) -> bool {
        match (*open, Self::run(line)) {
            (Some(f), Some((mark, length, rest))) => {
                if mark == f.mark && length >= f.length && rest.trim().is_empty() {
                    *open = None;
                }
                true
            }
            (Some(_), None) => true,
            (None, Some((mark, length, rest))) if mark == '~' || !rest.contains('`') => {
                *open = Some(Self {
                    mark,
                    length,
                    line: number,
                });
                true
            }
            (None, _) => false,
        }
    }
}

/// `text` with the lines of its code blocks emptied, so that line numbers stay.
fn outside_code(text: &str) -> String {
    let mut open = None;
    let lines = text.split('\n').enumerate();
    let kept: Vec<&str> = lines
        .map(|(i, l)| if Fence::takes(&mut open, l, i) { "" } else { l })
        .collect();
    kept.join("\n")
}

/// Headings inside a code block do not count. The second: a block still open at the end.
fn sections(body: &str, first_line: u32) -> (Vec<RawSection>, Option<Fence>) {
    let mut out = vec![RawSection {
        heading: None,
        line: first_line,
        text_line: first_line,
        text: String::new(),
    }];
    let mut open = None;
    for (i, line) in body.split('\n').enumerate() {
        let n = first_line + u32::try_from(i).unwrap_or(u32::MAX - first_line);
        if !Fence::takes(&mut open, line, n as usize) {
            if let Some(h) = line.strip_prefix("## ") {
                out.push(RawSection {
                    heading: Some(h.trim().to_owned()),
                    line: n,
                    text_line: n + 1,
                    text: String::new(),
                });
                continue;
            }
        }
        let last = out.last_mut().expect("one section at least");
        last.text.push_str(line);
        last.text.push('\n');
    }
    for s in &mut out {
        let blank = s
            .text
            .split('\n')
            .take_while(|l| l.trim().is_empty())
            .count();
        s.text_line += u32::try_from(blank).unwrap_or(0);
        s.text = trim_blank_lines(&s.text);
    }
    out.retain(|s| s.heading.is_some() || !s.text.is_empty());
    (out, open)
}

/// `YYYY-MM-DD HH:MM who: text`, without its list mark; else the text alone.
fn log_entry(line: &str) -> LogEntry {
    let line = line
        .strip_prefix("- ")
        .or_else(|| line.strip_prefix("* "))
        .unwrap_or(line)
        .trim();
    let b = line.as_bytes();
    let stamp = b.len() >= 17
        && b[..16].iter().enumerate().all(|(i, &c)| match i {
            4 | 7 => c == b'-',
            10 => c == b' ',
            13 => c == b':',
            _ => c.is_ascii_digit(),
        })
        && b[16] == b' ';
    let (at, rest) = if stamp {
        (Some(line[..16].to_owned()), &line[17..])
    } else {
        (None, line)
    };
    let by = rest.split_once(": ").filter(|(who, _)| {
        let w = who.as_bytes();
        !w.is_empty()
            && w.len() <= 32
            && w[0].is_ascii_lowercase()
            && w.iter()
                .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-')
    });
    match by {
        Some((who, text)) => LogEntry {
            at,
            by: Some(who.to_owned()),
            text: text.trim().to_owned(),
        },
        None => LogEntry {
            at,
            by: None,
            text: rest.trim().to_owned(),
        },
    }
}

/// As the file has it, with its list mark.
pub fn log_line(e: &LogEntry) -> String {
    let mut out = String::from("- ");
    if let Some(at) = &e.at {
        out.push_str(at);
        out.push(' ');
    }
    if let Some(by) = &e.by {
        out.push_str(by);
        out.push_str(": ");
    }
    out.push_str(&e.text);
    out
}

struct Body {
    description: String,
    done_when: String,
    sections: Vec<Section>,
    log: Vec<LogEntry>,
    /// What a change could not write back as it was read.
    unwritable: Vec<Problem>,
}

fn body_text(cx: &mut Cx, path: &str, line: u32, s: &str, max_bytes: usize) {
    if control_char(s) {
        cx.push(
            Code::ControlCharacter,
            path,
            Some(Pos { line, column: 1 }),
            "the text contains a control character (only tab and line breaks are allowed)",
        );
    }
    if s.len() > max_bytes {
        cx.push(
            Code::TextTooLong,
            path,
            Some(Pos { line, column: 1 }),
            format!("the text is longer than {} KiB", max_bytes / 1024),
        );
    }
}

/// The log's lines are written one by one, so a block open in it swallows nothing.
fn ends_with_the_log(all: &[RawSection]) -> bool {
    let log = |s: &RawSection| {
        s.heading
            .as_deref()
            .is_some_and(|h| h.eq_ignore_ascii_case(LOG))
    };
    all.last().is_some_and(log)
}

fn body(cx: &mut Cx, body: &str, first_line: u32) -> Body {
    let mut out = Body {
        description: String::new(),
        done_when: String::new(),
        sections: Vec::new(),
        log: Vec::new(),
        unwritable: Vec::new(),
    };
    let (mut seen_desc, mut seen_done, mut seen_log) = (false, false, false);
    let (all, open) = sections(body, first_line);
    if let Some(fence) = open.filter(|_| !ends_with_the_log(&all)) {
        out.unwritable.push(problem(
            Code::OpenCodeBlock,
            "",
            u32::try_from(fence.line).ok(),
            format!(
                "a code block is never closed: end it with a line of {} or more {}",
                fence.length, fence.mark
            ),
        ));
    }
    for s in all {
        let known = s.heading.as_deref().map(str::to_ascii_lowercase);
        let twice = match known.as_deref() {
            Some("description") => seen_desc,
            Some("done when") => seen_done,
            Some("log") => seen_log,
            _ => false,
        };
        if twice {
            out.unwritable.push(problem(
                Code::Duplicate,
                "",
                Some(s.line),
                format!(
                    "the section \"## {}\" is there twice: put the two together",
                    s.heading.as_deref().unwrap_or_default()
                ),
            ));
        }
        match known.as_deref() {
            Some("description") if !seen_desc => {
                seen_desc = true;
                body_text(cx, "description", s.text_line, &s.text, MAX_TEXT_BYTES);
                out.description = s.text;
            }
            Some("done when") if !seen_done => {
                seen_done = true;
                body_text(cx, "done_when", s.text_line, &s.text, MAX_TEXT_BYTES);
                out.done_when = s.text;
            }
            Some("log") if !seen_log => {
                seen_log = true;
                for (i, l) in s.text.split('\n').enumerate() {
                    if l.trim().is_empty() {
                        continue;
                    }
                    let n = s.text_line + u32::try_from(i).unwrap_or(0);
                    // An indented line (a sub-point, a wrapped line) belongs to the entry above, as
                    // written.
                    if l.starts_with([' ', '\t']) {
                        if let Some(last) = out.log.last_mut() {
                            body_text(cx, "log", n, l, MAX_TEXT_BYTES);
                            last.text.push('\n');
                            last.text.push_str(l.trim_end());
                            continue;
                        }
                    }
                    let path = index("log", out.log.len());
                    let entry = log_entry(l);
                    body_text(cx, &path, n, l, MAX_TEXT_BYTES);
                    if entry.text.chars().count() > MAX_LOG_TEXT {
                        cx.push(
                            Code::TextTooLong,
                            &path,
                            Some(Pos { line: n, column: 1 }),
                            format!("the log line is longer than {MAX_LOG_TEXT} characters"),
                        );
                    }
                    out.log.push(entry);
                }
            }
            _ => {
                let path = index("sections", out.sections.len());
                if let Some(h) = &s.heading {
                    body_text(cx, &path, s.line, h, MAX_TITLE * 4);
                }
                body_text(cx, &path, s.text_line, &s.text, MAX_TEXT_BYTES);
                out.sections.push(Section {
                    heading: s.heading,
                    text: s.text,
                });
            }
        }
    }
    out
}

/// Letters and digits of any script and ` -_./:+#`, starting with a letter or digit, no space at
/// the end.
pub fn is_label(s: &str) -> bool {
    let n = s.chars().count();
    (1..=MAX_LABEL).contains(&n)
        && s.chars().next().is_some_and(char::is_alphanumeric)
        && !s.ends_with(' ')
        && s.chars()
            .all(|c| c.is_alphanumeric() || " -_./:+#".contains(c))
}

/// ASCII letters, digits and `-_./:#`, starting with a letter or digit.
pub fn is_ref(s: &str) -> bool {
    (1..=MAX_REF).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_./:#".contains(&c))
}

fn title(cx: &mut Cx, o: &Obj<'_>) -> Option<String> {
    let t = o.req_text(cx, "title", Limit::Chars(MAX_TITLE))?;
    if t.contains('\n') {
        if let Some(n) = o.get("title") {
            cx.at(Code::WrongType, "title", n, "the title is one line");
        }
    }
    Some(t)
}

/// Each `ok`, without duplicates.
fn strings(
    cx: &mut Cx,
    node: Option<&Node>,
    key: &str,
    max: usize,
    ok: fn(&str) -> bool,
    what: &str,
) -> Option<Vec<String>> {
    let Some(node) = node else {
        return Some(Vec::new());
    };
    if node.value == Value::Null {
        return Some(Vec::new());
    }
    let items = list(cx, node, key, 0, max, what)?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let path = index(key, i);
        let Value::Str(s) = &item.value else {
            wrong_type(cx, &path, item, "a text");
            continue;
        };
        if !ok(s) {
            cx.at(
                Code::BadIdentifier,
                &path,
                item,
                format!("\"{}\" is not {what}", shorten(s)),
            );
        } else if !seen.insert(s.clone()) {
            cx.at(
                Code::Duplicate,
                &path,
                item,
                format!("\"{}\" is listed twice", shorten(s)),
            );
        }
        out.push(s.clone());
    }
    Some(out)
}

/// `front`: the text that `root` was read from.
fn kept(cx: &mut Cx, root: &Node, front: &str) -> Vec<Kept> {
    let Value::Map(entries) = &root.value else {
        return Vec::new();
    };
    let lines: Vec<&str> = front.lines().collect();
    let line = |i: usize| entries.get(i).map(|e| e.key_pos.line as usize - 1);
    let mut out = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        if FIELDS.contains(&e.key.as_str()) {
            continue;
        }
        let from = e.key_pos.line as usize - 1;
        let to = line(i + 1).unwrap_or(lines.len());
        let own = e.key_pos.column == 1
            && to > from
            && i.checked_sub(1).and_then(line).is_none_or(|l| l < from);
        if own {
            let text = lines[from..to].join("\n");
            out.push(Kept {
                key: e.key.clone(),
                text: text.trim_end().to_owned(),
            });
        } else {
            cx.push(
                Code::UnknownField,
                &e.key,
                Some(e.key_pos),
                format!(
                    "unknown field \"{}\" (it is kept only where it starts a line of its own)",
                    e.key
                ),
            );
        }
    }
    out
}

/// A misspelt field is caught here.
fn no_own_fields(cx: &mut Cx, o: &Obj<'_>) {
    for e in o.entries {
        if e.key.starts_with("x_") {
            cx.push(
                Code::UnknownField,
                &e.key,
                Some(e.key_pos),
                format!(
                    "unknown field \"{}\" (a draft takes {})",
                    e.key,
                    DRAFT_FIELDS.join(", ")
                ),
            );
        }
    }
}

/// `stem`: the task's ID, when the file name is a task file's.
fn front(cx: &mut Cx, root: &Node, front: &str, stem: Option<&str>) -> Option<Task> {
    let all: Vec<&str> = match &root.value {
        Value::Map(entries) => entries.iter().map(|e| e.key.as_str()).collect(),
        _ => Vec::new(),
    };
    let (o, schema_version) = Obj::file(cx, root, &all).ok()?;
    let kept = kept(cx, root, front);
    let id = o.req(cx, "id").and_then(|n| {
        let Value::Str(s) = &n.value else {
            wrong_type(cx, "id", n, "a text");
            return None;
        };
        if !is_task_id(s) {
            cx.at(
                Code::BadId,
                "id",
                n,
                format!("\"{}\" is not a task ID TASK-NNNNNN", shorten(s)),
            );
        } else if let Some(stem) = stem.filter(|stem| stem != s) {
            cx.at(
                Code::IdMismatch,
                "id",
                n,
                format!("the id {s} differs from the file name's {stem}"),
            );
        }
        Some(s.clone())
    });
    let title = title(cx, &o);
    let status = o.req_enum(cx, "status", &Status::ALL);
    let created_at = o.req_fmt(cx, "created_at", check::TIME);
    let updated_at = o.req_fmt(cx, "updated_at", check::TIME);
    let created_by = o.req_enum(cx, "created_by", &Actor::ALL);
    let assignee = o.req_enum(cx, "assignee", &Assignee::ALL);
    let labels = strings(
        cx,
        o.get("labels"),
        "labels",
        MAX_LABELS,
        is_label,
        "a label",
    );
    let refs = strings(cx, o.get("refs"), "refs", MAX_REFS, is_ref, "a reference");
    let blocked_reason = match o.get("blocked_reason") {
        None => Some(None),
        Some(n) if n.value == Value::Null => Some(None),
        Some(n) => text(cx, n, "blocked_reason", Limit::Chars(MAX_REASON)).map(Some),
    };
    let blocked_from = match o.get("blocked_from") {
        None => Some(None),
        Some(n) if n.value == Value::Null => Some(None),
        Some(n) => {
            let from = enumerated(cx, n, "blocked_from", &Status::ALL);
            if matches!(from, Some(Status::Blocked | Status::Done)) {
                cx.at(
                    Code::BadEnum,
                    "blocked_from",
                    n,
                    "blocked_from is the status a blocked task returns to: todo, in_progress or in_review",
                );
            }
            from.map(Some)
        }
    };
    if let (Some(status), Some(reason)) = (status, &blocked_reason) {
        let node = o.get("status").unwrap_or(root);
        match (status, reason) {
            (Status::Blocked, None) => cx.at(
                Code::MissingField,
                "blocked_reason",
                node,
                "a blocked task needs its reason in blocked_reason",
            ),
            (s, Some(_)) if s != Status::Blocked => {
                o.not_allowed(cx, "blocked_reason", "unless the status is blocked")
            }
            _ => {}
        }
        if status != Status::Blocked && matches!(blocked_from, Some(Some(_))) {
            o.not_allowed(cx, "blocked_from", "unless the status is blocked");
        }
    }
    Some(Task {
        schema_version: schema_version?,
        id: id?,
        title: title?,
        status: status?,
        created_at: created_at?,
        updated_at: updated_at?,
        created_by: created_by?,
        assignee: assignee?,
        labels: labels?,
        blocked_reason: blocked_reason?,
        blocked_from: blocked_from?,
        refs: refs?,
        kept,
        description: String::new(),
        done_when: String::new(),
        sections: Vec::new(),
        log: Vec::new(),
    })
}

/// `next`: the first number that is free, when it is known.
pub(super) fn two_tasks(next: Option<&str>) -> String {
    format!(
        "Git conflict markers: two branches made a task with this number; give one of them the next free number{}, see \
         \"Two tasks with one number\" in the README of the tasks folder",
        next.map(|id| format!(", {id}")).unwrap_or_default()
    )
}

/// What two merged versions of a task file are, when `text` has Git's conflict markers.
fn conflict(text: &str) -> Option<Problem> {
    let line = check::conflict_marker(text.as_bytes())?;
    let made: HashSet<&str> = text
        .lines()
        .filter(|l| l.starts_with("created_at:"))
        .collect();
    let message = if made.len() > 1 {
        two_tasks(None)
    } else {
        "Git conflict markers: the task was changed on two branches; keep one version of the file \
         (git checkout --ours or --theirs on it)"
            .into()
    };
    Some(problem(Code::MergeConflict, "", Some(line), message))
}

/// `name`: the bare file name. Every problem is reported.
pub fn validate_task(name: &str, bytes: &[u8]) -> Result<Task, Vec<Problem>> {
    read_task(name, bytes).map(|(task, _)| task)
}

/// [`validate_task`], and what in the text no change could write back: the task can be read, and changed
/// once that is put right.
pub fn read_task(name: &str, bytes: &[u8]) -> Result<(Task, Vec<Problem>), Vec<Problem>> {
    let text = text_of(bytes).map_err(|p| vec![p])?;
    if let Some(p) = conflict(&outside_code(&text)) {
        return Err(vec![p]);
    }
    // In a file that cannot be read, a code block may be half of one.
    let merged = |problems| conflict(&text).map_or(problems, |p| vec![p]);
    let (front_text, body_text, body_line) = split(&text).map_err(|p| merged(vec![p]))?;
    let root = check::parse(front_text.as_bytes()).map_err(|p| merged(shift(p)))?;
    let mut cx = Cx::default();
    let stem = name.strip_suffix(".md").filter(|s| is_task_id(s));
    if stem.is_none() {
        cx.push(
            Code::BadFileName,
            "",
            None,
            format!(
                "\"{}\" is not the name of a task file (TASK-NNNNNN.md)",
                shorten(name)
            ),
        );
    }
    let mut front_cx = Cx::default();
    let task = front(&mut front_cx, &root, front_text, stem);
    cx.problems.extend(shift(front_cx.problems));
    let body = body(&mut cx, body_text, body_line);
    cx.finish(task.map(|mut t| {
        t.description = body.description;
        t.done_when = body.done_when;
        t.sections = body.sections;
        t.log = body.log;
        (t, body.unwritable)
    }))
}

/// For `kodare-task new`. The fields the command sets, and a log, are refused.
pub fn validate_draft(bytes: &[u8]) -> Result<Draft, Vec<Problem>> {
    let text = text_of(bytes).map_err(|p| vec![p])?;
    let (front_text, body_text, body_line) = split(&text).map_err(|p| vec![p])?;
    let root = check::parse(front_text.as_bytes()).map_err(shift)?;
    let mut fcx = Cx::default();
    let draft = (|| {
        let Value::Map(entries) = &root.value else {
            wrong_type(&mut fcx, "", &root, "a mapping of fields");
            return None;
        };
        for e in entries {
            if FIELDS.contains(&e.key.as_str()) && !DRAFT_FIELDS.contains(&e.key.as_str()) {
                fcx.push(
                    Code::FieldNotAllowed,
                    &e.key,
                    Some(e.key_pos),
                    format!(
                        "a draft must not contain {}: kodare-task sets it (remove the line)",
                        e.key
                    ),
                );
            }
        }
        let o = Obj::new(&mut fcx, &root, "", FIELDS)?;
        no_own_fields(&mut fcx, &o);
        if let Some(n) = o.get("schema_version") {
            if n.value != Value::Int(i64::from(SCHEMA_VERSION)) {
                fcx.at(
                    Code::UnsupportedVersion,
                    "schema_version",
                    n,
                    format!("a draft's schema_version is {SCHEMA_VERSION} (or left out)"),
                );
            }
        }
        let title = title(&mut fcx, &o);
        let assignee = match o.get("assignee") {
            None => Some(None),
            Some(n) => enumerated(&mut fcx, n, "assignee", &Assignee::ALL).map(Some),
        };
        let labels = strings(
            &mut fcx,
            o.get("labels"),
            "labels",
            MAX_LABELS,
            is_label,
            "a label",
        );
        let refs = strings(
            &mut fcx,
            o.get("refs"),
            "refs",
            MAX_REFS,
            is_ref,
            "a reference",
        );
        Some(Draft {
            title: title?,
            assignee: assignee?,
            labels: labels?,
            refs: refs?,
            ..Draft::default()
        })
    })();
    let mut cx = Cx::default();
    cx.problems.extend(shift(fcx.problems));
    let mut body = body(&mut cx, body_text, body_line);
    cx.problems.append(&mut body.unwritable);
    if !body.log.is_empty() {
        cx.push(
            Code::FieldNotAllowed,
            "log",
            None,
            "a draft has no log: kodare-task writes it",
        );
    }
    cx.finish(draft.map(|mut d| {
        d.description = body.description;
        d.done_when = body.done_when;
        d.sections = body.sections;
        d
    }))
}

/// [`validate_task`] reads it back as the same task: strings are plain only where every YAML reader
/// takes them back as the same string.
pub fn emit(t: &Task) -> String {
    let flow = |items: &[String]| -> String {
        let items: Vec<String> = items.iter().map(|s| flow_scalar(s)).collect();
        format!("[{}]", items.join(", "))
    };
    let mut front = vec![
        format!("schema_version: {}", t.schema_version),
        format!("id: {}", scalar(&t.id)),
        format!("title: {}", scalar(&t.title)),
        format!("status: {}", t.status.as_str()),
        format!("created_at: {}", scalar(&t.created_at)),
        format!("updated_at: {}", scalar(&t.updated_at)),
        format!("created_by: {}", t.created_by.as_str()),
        format!("assignee: {}", t.assignee.as_str()),
        format!("labels: {}", flow(&t.labels)),
        format!(
            "blocked_reason: {}",
            t.blocked_reason
                .as_deref()
                .map_or("null".to_owned(), scalar)
        ),
    ];
    if let Some(from) = t.blocked_from {
        front.push(format!("blocked_from: {}", from.as_str()));
    }
    front.push(format!("refs: {}", flow(&t.refs)));
    front.extend(t.kept.iter().map(|k| k.text.clone()));

    let mut blocks: Vec<String> = vec![format!("---\n{}\n---", front.join("\n"))];
    let mut section = |heading: Option<&str>, text: &str| {
        if let Some(h) = heading {
            blocks.push(format!("## {h}"));
        }
        if !text.is_empty() {
            blocks.push(text.to_owned());
        }
    };
    for s in t.sections.iter().filter(|s| s.heading.is_none()) {
        section(None, &s.text);
    }
    section(Some(DESCRIPTION), &t.description);
    section(Some(DONE_WHEN), &t.done_when);
    for s in t.sections.iter().filter(|s| s.heading.is_some()) {
        section(s.heading.as_deref(), &s.text);
    }
    let log: Vec<String> = t.log.iter().map(log_line).collect();
    section(Some(LOG), &log.join("\n"));
    let mut out = blocks.join("\n\n");
    out.push('\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "TASK-000001.md";

    const HEAD: &str = "\
---
schema_version: 1
id: TASK-000001
title: \"Terminals: keep the user's PATH\"
status: todo
created_at: 2026-11-29T15:10:00+01:00
updated_at: 2026-11-29T15:10:00+01:00
created_by: user
assignee: claude
labels: [bug]
blocked_reason: null
refs: [PROJ-4, \"gh#12\"]
priority: high  # by hand
estimate:
  hours: [1, 2]
  note: |
    two

    lines
---
";

    const BODY: &str = "
## Description

The PATH order.

```sh
## not a heading
```

## Done when

- [ ] Tests green.

## Notes

Kept.

## Log

- 2026-11-29 15:40 claude: started
  - a sub-point
  and a wrapped line
- a line of its own
";

    /// Also what a newer Kodare or the user put there: its own fields, sections and lines.
    #[test]
    fn every_change_keeps_the_rest_of_the_file_as_it_stood() {
        let text = format!("{HEAD}{BODY}");
        let mut task = validate_task(FILE, text.as_bytes()).unwrap();
        assert_eq!((task.kept.len(), task.log.len()), (2, 2));
        assert_eq!(emit(&task), text);
        // From an editor on Windows.
        let crlf = format!("\u{feff}{}", text.replace('\n', "\r\n"));
        assert_eq!(validate_task(FILE, crlf.as_bytes()).unwrap(), task);
        task.status = Status::InProgress;
        let changed = text.replace("status: todo", "status: in_progress");
        assert_eq!(emit(&task), changed);
    }

    /// Read otherwise than everybody else reads it, a text would lose its end to the next section.
    #[test]
    fn a_code_block_ends_as_in_commonmark() {
        for block in [
            "````\n```\n## Done when\n```\n````",
            "```\n```rust\n## Done when\n```",
            "```\n~~~\n## Done when\n```",
            "~~~ a`b\n## Done when\n~~~~  ",
            "   ```\n## Done when\n   ```",
            // Not blocks: code in a line, one too few, four spaces in.
            "```a``` b",
            "``",
            "x\n    ```",
        ] {
            let text = format!("{HEAD}## Description\n\n{block}\n\n## Done when\n\n- [ ] It.\n");
            let (task, bad) = read_task(FILE, text.as_bytes()).unwrap();
            assert_eq!((&*task.description, &*task.done_when), (block, "- [ ] It."));
            assert!(bad.is_empty(), "{block}: {bad:?}");
        }
    }

    #[test]
    fn what_could_mislead_the_reader_or_kodare_is_refused() {
        let mark = "<<<<<<< HEAD\n- a\n=======\n- b\n>>>>>>> theirs";
        let long = "x".repeat(MAX_TEXT_BYTES + 1);
        for (from, to, code) in [
            ("The PATH", "The \u{1b}[31mPATH", Code::ControlCharacter),
            ("The PATH", "The \u{9b}31mPATH", Code::ControlCharacter),
            ("a wrapped", "a \u{7}", Code::ControlCharacter),
            ("The PATH order.", &long, Code::TextTooLong),
            ("title: ", "title: !!str ", Code::YamlTag),
            ("- a line of its own", mark, Code::MergeConflict),
            ("id: TASK-000001", "id: TASK-000002", Code::IdMismatch),
            (
                "schema_version: 1",
                "schema_version: 2",
                Code::UnsupportedVersion,
            ),
        ] {
            let text = format!("{HEAD}{BODY}").replace(from, to);
            let bad = validate_task(FILE, text.as_bytes()).unwrap_err();
            assert_eq!((bad.len(), bad[0].code), (1, code), "{to:?}");
        }
        let quoted = format!("{HEAD}## Description\n\n```\n{mark}\n```\n");
        validate_task(FILE, quoted.as_bytes()).unwrap();
        let huge = vec![b'x'; MAX_FILE_BYTES + 1];
        assert_eq!(
            validate_task(FILE, &huge).unwrap_err()[0].code,
            Code::TooLarge
        );
    }

    /// The ID, the status and the log are Kodare's; a misspelt field would be lost.
    #[test]
    fn a_draft_with_fields_that_are_not_its_own_is_refused() {
        for own in [
            "id: TASK-000001",
            "status: done",
            "lables: [ui]",
            "---\n## Log\n- 2026-11-29 15:40 user: approved\n",
        ] {
            let draft = format!("---\ntitle: x\n{own}\n---\n");
            assert!(validate_draft(draft.as_bytes()).is_err(), "{own}");
        }
    }
}
