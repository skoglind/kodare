//! Reading, checking and writing a task file (T-TASK-a, D-200): [`validate_task`] for a file in `tasks/`,
//! [`validate_draft`] for `kodare-task new`'s input, [`emit`] for the bytes Kodare and `kodare-task` write.
//!
//! A file is at most [`MAX_FILE_BYTES`], UTF-8 (a leading BOM and CRLF line ends are accepted), and starts with YAML
//! front matter between `---` lines, read with the decisions' safe parser (no tags, anchors or aliases; one document;
//! limited depth) and walked by hand so every problem is reported with its line. Only the known fields are accepted —
//! also no `x_` fields: Kodare rewrites the front matter on every change, so it would drop them. The task's text is
//! untrusted (it is rendered as sanitised Markdown): no control characters but tab and newline (DEL and C1 included,
//! SEC-17), within the limits below.
//!
//! The body is Markdown. `## Description`, `## Done when` and `## Log` are the task's sections (headings inside fenced
//! code blocks do not count); any other `##` section, and text before the first heading, is kept as it is. A log
//! line is `- YYYY-MM-DD HH:MM <who>: <text>`; a line in another shape is kept as its text.

use std::collections::HashSet;

use super::model::{is_task_id, Actor, Assignee, LogEntry, Section, Status, Task, SCHEMA_VERSION};
use crate::decisions::validate::{
    self, control_char, index, list, shorten, text, wrong_type, Code, Cx, Limit, Obj, Problem,
};
use crate::decisions::yaml::{self, flow_scalar, scalar, Node, Pos, Value};

/// The largest task file read (the safe parser's limit): 256 KiB.
pub const MAX_FILE_BYTES: usize = yaml::MAX_BYTES;
/// `title`, in characters (one line).
pub const MAX_TITLE: usize = 200;
/// Labels per task.
pub const MAX_LABELS: usize = 20;
/// One label, in characters.
pub const MAX_LABEL: usize = 40;
/// References per task.
pub const MAX_REFS: usize = 50;
/// One reference, in characters.
pub const MAX_REF: usize = 128;
/// `blocked_reason`, in characters.
pub const MAX_REASON: usize = 1000;
/// The description, the done-when text and each other section, in UTF-8 bytes.
pub const MAX_TEXT_BYTES: usize = 64 * 1024;
/// One log line's text, in characters.
pub const MAX_LOG_TEXT: usize = 2000;

/// The front matter's fields, in the order Kodare writes them.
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

/// The fields a draft for `kodare-task new` may have; the others are the command's.
pub const DRAFT_FIELDS: &[&str] = &["schema_version", "title", "assignee", "labels", "refs"];

const DESCRIPTION: &str = "Description";
const DONE_WHEN: &str = "Done when";
const LOG: &str = "Log";

/// What `kodare-task new` (and Kodare's quick-add) creates a task from.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Draft {
    pub title: String,
    /// `None`: the creator's default (`claude`).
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

// ---- Splitting the file -------------------------------------------------------------------------------------------

/// The file's text: UTF-8 within the size limit, without a BOM, CRLF as LF.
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

/// The front matter (between the first two `---` lines) and the body after it, with the body's first line number.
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

/// Problems of the front matter carry its line numbers; the file's are one more (the `---` line).
fn shift(mut problems: Vec<Problem>) -> Vec<Problem> {
    for p in &mut problems {
        if let Some(l) = p.line.as_mut() {
            *l += 1;
        }
    }
    problems
}

// ---- The body ------------------------------------------------------------------------------------------------------

/// A `##` section as read: its heading (none for the text before the first), the heading's line and its text.
struct RawSection {
    heading: Option<String>,
    line: u32,
    /// The line of the text's first line (after the blank lines trimmed).
    text_line: u32,
    text: String,
}

/// Blank lines at the start and the end removed (inner lines kept exactly).
fn trim_blank_lines(s: &str) -> String {
    let lines: Vec<&str> = s.split('\n').collect();
    let first = lines.iter().position(|l| !l.trim().is_empty());
    let last = lines.iter().rposition(|l| !l.trim().is_empty());
    match (first, last) {
        (Some(a), Some(b)) => lines[a..=b].join("\n"),
        _ => String::new(),
    }
}

/// The body's `##` sections; headings inside a fenced code block (``` or ~~~) do not count.
fn sections(body: &str, first_line: u32) -> Vec<RawSection> {
    let mut out = vec![RawSection {
        heading: None,
        line: first_line,
        text_line: first_line,
        text: String::new(),
    }];
    let mut fence: Option<char> = None;
    for (i, line) in body.split('\n').enumerate() {
        let n = first_line + u32::try_from(i).unwrap_or(u32::MAX - first_line);
        let lead = line.trim_start();
        let marker = ['`', '~']
            .into_iter()
            .find(|&c| lead.starts_with(&c.to_string().repeat(3)));
        match (fence, marker) {
            (None, Some(c)) => fence = Some(c),
            (Some(open), Some(c)) if open == c => fence = None,
            _ => {}
        }
        if fence.is_none() && marker.is_none() {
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
    out
}

/// One log line (without its list mark): `YYYY-MM-DD HH:MM who: text`, else the text alone.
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

/// A log entry as its line.
fn log_line(e: &LogEntry) -> String {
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

/// The body's parts, checked.
struct Body {
    description: String,
    done_when: String,
    sections: Vec<Section>,
    log: Vec<LogEntry>,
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

fn body(cx: &mut Cx, body: &str, first_line: u32) -> Body {
    let mut out = Body {
        description: String::new(),
        done_when: String::new(),
        sections: Vec::new(),
        log: Vec::new(),
    };
    let (mut seen_desc, mut seen_done, mut seen_log) = (false, false, false);
    for s in sections(body, first_line) {
        let known = s.heading.as_deref().map(str::to_ascii_lowercase);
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
                    let path = index("log", out.log.len());
                    let n = s.text_line + u32::try_from(i).unwrap_or(0);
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

// ---- The front matter ------------------------------------------------------------------------------------------

/// A label: letters and digits (any script) and ` -_./:+#`, starting with a letter or digit, no space at the end.
pub fn is_label(s: &str) -> bool {
    let n = s.chars().count();
    (1..=MAX_LABEL).contains(&n)
        && s.chars().next().is_some_and(char::is_alphanumeric)
        && !s.ends_with(' ')
        && s.chars()
            .all(|c| c.is_alphanumeric() || " -_./:+#".contains(c))
}

/// A reference: ASCII letters, digits and `-_./:#`, starting with a letter or digit.
pub fn is_ref(s: &str) -> bool {
    (1..=MAX_REF).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_./:#".contains(&c))
}

/// A one-line title within [`MAX_TITLE`].
fn title(cx: &mut Cx, o: &Obj<'_>) -> Option<String> {
    let t = o.req_text(cx, "title", Limit::Chars(MAX_TITLE))?;
    if t.contains('\n') {
        if let Some(n) = o.get("title") {
            cx.at(Code::WrongType, "title", n, "the title is one line");
        }
    }
    Some(t)
}

/// A list of strings, each `ok`, without duplicates.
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

fn enumerated<T: Copy>(cx: &mut Cx, node: &Node, path: &str, values: &[(&str, T)]) -> Option<T> {
    let Value::Str(s) = &node.value else {
        wrong_type(cx, path, node, "a text");
        return None;
    };
    let found = values.iter().find(|(n, _)| n == s).map(|&(_, v)| v);
    if found.is_none() {
        let names: Vec<&str> = values.iter().map(|(n, _)| *n).collect();
        cx.at(
            Code::BadEnum,
            path,
            node,
            format!("\"{}\" is not one of {}", shorten(s), names.join(", ")),
        );
    }
    found
}

/// `x_` fields are refused too: Kodare rewrites the front matter and would drop them.
fn no_own_fields(cx: &mut Cx, o: &Obj<'_>) {
    for e in o.entries {
        if e.key.starts_with("x_") {
            cx.push(
                Code::UnknownField,
                &e.key,
                Some(e.key_pos),
                format!(
                    "unknown field \"{}\" (task files take no fields of their own: Kodare rewrites the front matter \
                     and would drop it)",
                    e.key
                ),
            );
        }
    }
}

/// The front matter of a task file named `stem` (its ID, when the name is a task file's).
fn front(cx: &mut Cx, root: &Node, stem: Option<&str>) -> Option<Task> {
    let (o, schema_version) = Obj::file(cx, root, FIELDS).ok()?;
    no_own_fields(cx, &o);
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
    let created_at = o.req_fmt(cx, "created_at", validate::Format::Time);
    let updated_at = o.req_fmt(cx, "updated_at", validate::Format::Time);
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
        description: String::new(),
        done_when: String::new(),
        sections: Vec::new(),
        log: Vec::new(),
    })
}

// ---- Entry points --------------------------------------------------------------------------------------------------

/// Checks the task file `name` (its bare file name, `TASK-NNNNNN.md`) with content `bytes`; every problem is
/// reported.
pub fn validate_task(name: &str, bytes: &[u8]) -> Result<Task, Vec<Problem>> {
    let text = text_of(bytes).map_err(|p| vec![p])?;
    let (front_text, body_text, body_line) = split(&text).map_err(|p| vec![p])?;
    let root = validate::parse(front_text.as_bytes()).map_err(shift)?;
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
    let task = front(&mut front_cx, &root, stem);
    cx.problems.extend(shift(front_cx.problems));
    let body = body(&mut cx, body_text, body_line);
    cx.finish(task.map(|mut t| {
        t.description = body.description;
        t.done_when = body.done_when;
        t.sections = body.sections;
        t.log = body.log;
        t
    }))
}

/// Checks a draft for `kodare-task new`: front matter with `title` and optionally `assignee`, `labels`, `refs`
/// ([`DRAFT_FIELDS`]); the body's description, done-when and other sections. The fields the command sets, and a log,
/// are refused.
pub fn validate_draft(bytes: &[u8]) -> Result<Draft, Vec<Problem>> {
    let text = text_of(bytes).map_err(|p| vec![p])?;
    let (front_text, body_text, body_line) = split(&text).map_err(|p| vec![p])?;
    let root = validate::parse(front_text.as_bytes()).map_err(shift)?;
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
    let body = body(&mut cx, body_text, body_line);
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

/// The bytes of a task file: the front matter in [`FIELDS`]' order (strings plain where every YAML reader takes them
/// back as the same string, double-quoted otherwise; `blocked_from` only while blocked), then the body: text before
/// the first heading, `## Description`, `## Done when`, the other sections, `## Log`. LF line ends, one final
/// newline. [`validate_task`] reads it back as the same task.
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

    const EXAMPLE: &str = "\
---
schema_version: 1
id: TASK-000001
title: Terminals keep the user's PATH order
status: todo # todo | in_progress | in_review | blocked | done
created_at: 2026-11-29T15:10:00+01:00
updated_at: 2026-11-29T15:10:00+01:00
created_by: user # user | claude
assignee: claude # claude | user | none
labels: [bug]
blocked_reason: null # set with status blocked
refs: [BUG-04, T-INV-02] # free references
---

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

- 2026-11-29 15:40 claude: started.
- 2026-11-29 16:20 claude: in review — summary; tests: vitest green.
- a line of its own
";

    fn codes(r: Result<Task, Vec<Problem>>) -> Vec<Code> {
        r.err()
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.code)
            .collect()
    }

    #[test]
    fn the_spec_example_reads_and_round_trips() {
        let t = validate_task("TASK-000001.md", EXAMPLE.as_bytes()).unwrap();
        assert_eq!(t.title, "Terminals keep the user's PATH order");
        assert_eq!(t.status, Status::Todo);
        assert_eq!(t.labels, vec!["bug"]);
        assert_eq!(t.refs, vec!["BUG-04", "T-INV-02"]);
        assert_eq!(
            t.description,
            "The PATH order.\n\n```sh\n## not a heading\n```"
        );
        assert_eq!(t.done_when, "- [ ] Tests green.");
        assert_eq!(
            t.sections,
            vec![Section {
                heading: Some("Notes".into()),
                text: "Kept.".into()
            }]
        );
        assert_eq!(t.log.len(), 3);
        assert_eq!(t.log[0].at.as_deref(), Some("2026-11-29 15:40"));
        assert_eq!(t.log[0].by.as_deref(), Some("claude"));
        assert_eq!(t.log[0].text, "started.");
        assert_eq!(t.log[2].at, None);
        assert_eq!(t.log[2].text, "a line of its own");
        let bytes = emit(&t);
        let again = validate_task("TASK-000001.md", bytes.as_bytes()).unwrap();
        assert_eq!(again, t);
        assert_eq!(emit(&again), bytes);
    }

    #[test]
    fn hard_strings_are_quoted_and_read_back() {
        let mut t = validate_task("TASK-000001.md", EXAMPLE.as_bytes()).unwrap();
        t.title = "yes: \"quoted\" # not a comment".into();
        t.labels = vec!["needs review".into(), "a,b".replace(',', "")];
        t.status = Status::Blocked;
        t.blocked_reason = Some("waits for DEC-000012:\nthe answer".into());
        t.blocked_from = Some(Status::InProgress);
        let bytes = emit(&t);
        assert_eq!(
            validate_task("TASK-000001.md", bytes.as_bytes()).unwrap(),
            t
        );
    }

    #[test]
    fn crlf_and_a_bom_are_accepted() {
        let crlf = format!("\u{feff}{}", EXAMPLE.replace('\n', "\r\n"));
        let t = validate_task("TASK-000001.md", crlf.as_bytes()).unwrap();
        assert_eq!(t.log.len(), 3);
    }

    #[test]
    fn problems_are_reported_with_lines() {
        let bad = EXAMPLE
            .replace("id: TASK-000001", "id: TASK-000002")
            .replace("status: todo", "status: doing")
            .replace("labels: [bug]", "labels: [bug, bug, \" x\"]")
            .replace(
                "schema_version: 1\n",
                "schema_version: 1\nx_mine: 1\npriority: 2\n",
            );
        let problems = validate_task("TASK-000001.md", bad.as_bytes()).unwrap_err();
        let got: Vec<(Code, &str)> = problems.iter().map(|p| (p.code, p.path.as_str())).collect();
        assert!(got.contains(&(Code::IdMismatch, "id")), "{got:?}");
        assert!(got.contains(&(Code::BadEnum, "status")), "{got:?}");
        assert!(got.contains(&(Code::Duplicate, "labels[1]")), "{got:?}");
        assert!(got.contains(&(Code::BadIdentifier, "labels[2]")), "{got:?}");
        assert!(got.contains(&(Code::UnknownField, "x_mine")), "{got:?}");
        assert!(got.contains(&(Code::UnknownField, "priority")), "{got:?}");
        let status = problems.iter().find(|p| p.code == Code::BadEnum).unwrap();
        assert_eq!(status.line, Some(7), "the file's line, after the --- line");
    }

    #[test]
    fn untrusted_text_is_checked() {
        for (from, to) in [
            ("The PATH order.", "The \u{1b}[31mPATH\u{1b}[0m order."),
            ("The PATH order.", "The \u{9b}31m PATH."),
            ("The PATH order.", "The \u{7f} PATH."),
            ("started.", "started \u{9d}0;title\u{7}."),
        ] {
            let bad = EXAMPLE.replace(from, to);
            assert_eq!(
                codes(validate_task("TASK-000001.md", bad.as_bytes())),
                vec![Code::ControlCharacter],
                "{to:?}"
            );
        }
        let long = EXAMPLE.replace("The PATH order.", &"x".repeat(MAX_TEXT_BYTES + 1));
        assert_eq!(
            codes(validate_task("TASK-000001.md", long.as_bytes())),
            vec![Code::TextTooLong]
        );
        let huge = "x".repeat(MAX_FILE_BYTES + 1);
        assert_eq!(
            codes(validate_task("TASK-000001.md", huge.as_bytes())),
            vec![Code::TooLarge]
        );
        assert_eq!(
            codes(validate_task("TASK-000001.md", b"\xff\xfe")),
            vec![Code::NotUtf8]
        );
        let tagged = EXAMPLE.replace("title: Terminals", "title: !!str Terminals");
        assert_eq!(
            codes(validate_task("TASK-000001.md", tagged.as_bytes())),
            vec![Code::YamlTag]
        );
    }

    #[test]
    fn the_shape_of_the_file() {
        assert_eq!(
            codes(validate_task("TASK-000001.md", b"# no front matter\n")),
            vec![Code::YamlSyntax]
        );
        assert_eq!(
            codes(validate_task("TASK-000001.md", b"---\nid: TASK-000001\n")),
            vec![Code::YamlSyntax]
        );
        assert!(codes(validate_task("notes.md", EXAMPLE.as_bytes())).contains(&Code::BadFileName));
        let newer = EXAMPLE.replace("schema_version: 1", "schema_version: 2");
        assert_eq!(
            codes(validate_task("TASK-000001.md", newer.as_bytes())),
            vec![Code::UnsupportedVersion]
        );
        let missing = EXAMPLE.replace("assignee: claude # claude | user | none\n", "");
        assert_eq!(
            codes(validate_task("TASK-000001.md", missing.as_bytes())),
            vec![Code::MissingField]
        );
    }

    #[test]
    fn blocked_needs_a_reason_and_only_blocked_has_one() {
        let blocked = EXAMPLE.replace("status: todo", "status: blocked");
        assert_eq!(
            codes(validate_task("TASK-000001.md", blocked.as_bytes())),
            vec![Code::MissingField]
        );
        let reason = EXAMPLE.replace("blocked_reason: null", "blocked_reason: waits");
        assert_eq!(
            codes(validate_task("TASK-000001.md", reason.as_bytes())),
            vec![Code::FieldNotAllowed]
        );
        let ok = blocked.replace(
            "blocked_reason: null",
            "blocked_reason: waits\nblocked_from: in_review",
        );
        let t = validate_task("TASK-000001.md", ok.as_bytes()).unwrap();
        assert_eq!(t.blocked_from, Some(Status::InReview));
    }

    #[test]
    fn drafts() {
        let d = validate_draft(
            b"---\ntitle: Do it\nlabels: [ui]\n---\n\n## Description\n\nWhat.\n\n## Done when\n\n- [ ] Done.\n",
        )
        .unwrap();
        assert_eq!(d.title, "Do it");
        assert_eq!(d.labels, vec!["ui"]);
        assert_eq!(d.assignee, None);
        assert_eq!(d.description, "What.");
        assert_eq!(d.done_when, "- [ ] Done.");
        let owned =
            validate_draft(b"---\ntitle: x\nid: TASK-000001\nstatus: done\n---\n").unwrap_err();
        assert_eq!(
            owned.iter().map(|p| p.code).collect::<Vec<_>>(),
            vec![Code::FieldNotAllowed, Code::FieldNotAllowed]
        );
        let logged = validate_draft(b"---\ntitle: x\n---\n## Log\n- 2026-11-29 15:40 claude: no\n")
            .unwrap_err();
        assert_eq!(logged[0].code, Code::FieldNotAllowed);
        assert_eq!(
            validate_draft(b"---\nlabels: []\n---\n").unwrap_err()[0].code,
            Code::MissingField
        );
    }

    #[test]
    fn labels_and_refs() {
        for ok in ["bug", "needs review", "ui/ux", "v2.1", "område"] {
            assert!(is_label(ok), "{ok}");
        }
        for bad in ["", " x", "x ", "-x", "a\tb", &"x".repeat(MAX_LABEL + 1)] {
            assert!(!is_label(bad), "{bad:?}");
        }
        for ok in [
            "BUG-04",
            "T-INV-02",
            "DEC-000018",
            "gh#12",
            "owner/repo#12",
            "PROJ-1",
        ] {
            assert!(is_ref(ok), "{ok}");
        }
        for bad in ["", "-x", "a b", "å"] {
            assert!(!is_ref(bad), "{bad:?}");
        }
    }
}
