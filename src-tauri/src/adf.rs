//! Atlassian Document Format to a restricted Markdown. Jira's texts are untrusted: every text is
//! escaped, so only the structure Kodare writes becomes Markdown; links stay only for `https:`,
//! `http:` and `mailto:`; media become a placeholder without a URL, so nothing is fetched; an
//! unknown node becomes a visible placeholder. Depth and size are bounded.

use kodare_core::text;
use serde_json::Value;

/// Deeper content becomes a placeholder.
pub const MAX_DEPTH: usize = 32;
/// In bytes; the rest is cut with a note.
pub const MAX_OUTPUT: usize = 1024 * 1024;

/// Anything but a `{"type":"doc", …}` gives a placeholder.
pub fn to_markdown(doc: &Value) -> String {
    let mut out = String::new();
    if doc["type"] != "doc" {
        return "*[The description is not in a format Kodare can show.]*".into();
    }
    blocks(&mut out, doc, 0, "");
    if out.len() > MAX_OUTPUT {
        let mut end = MAX_OUTPUT;
        while !out.is_char_boundary(end) {
            end -= 1;
        }
        out.truncate(end);
        // An open fence would swallow the note as code.
        if let Some(fence) = open_fence(&out) {
            out.push('\n');
            out.push_str(&fence);
        }
        out.push_str("\n\n*[The description is longer than Kodare shows.]*");
    }
    out.trim_end().to_owned()
}

/// The fence of a code block `md` leaves open at its end. Only one at the start of a line counts: a
/// quote's or a list item's ends with its container. Kodare's fences are longer than any backtick
/// run in their code, and a code span closes on its own line, so an opening line is backticks
/// followed by text without one.
fn open_fence(md: &str) -> Option<String> {
    let mut open: Option<usize> = None;
    for line in md.split('\n') {
        let ticks = line.len() - line.trim_start_matches('`').len();
        match open {
            None if ticks >= 3 && !line[ticks..].contains('`') => open = Some(ticks),
            Some(n) if ticks >= n && line[ticks..].trim().is_empty() => open = None,
            _ => {}
        }
    }
    open.map(|n| "`".repeat(n))
}

/// Markdown punctuation with `\`, HTML's `<`, `>` and `&` as entities.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (c, hidden) in text::marked(text) {
        match c {
            '\\' | '`' | '*' | '_' | '{' | '}' | '[' | ']' | '(' | ')' | '#' | '+' | '-' | '.'
            | '!' | '|' | '~' | '"' | '\'' | '=' | ':' => {
                out.push('\\');
                out.push(c);
            }
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '&' => out.push_str("&amp;"),
            _ if hidden => out.push('\u{fffd}'),
            c => out.push(c),
        }
    }
    out
}

/// Only http(s) and mailto, without spaces or angle brackets.
fn safe_href(href: &str) -> Option<String> {
    let lower = href.trim().to_ascii_lowercase();
    let ok = lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:");
    (ok && !href
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '(' | ')')))
    .then(|| href.trim().to_owned())
}

fn children(node: &Value) -> &[Value] {
    node["content"].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn placeholder(what: &str) -> String {
    format!("*\\[{}\\]*", escape(what))
}

/// Each line of `node`'s blocks after `prefix` (quotes, list indentation).
fn blocks(out: &mut String, node: &Value, depth: usize, prefix: &str) {
    for child in children(node) {
        if out.len() > MAX_OUTPUT {
            return;
        }
        let text = block(child, depth + 1);
        for line in text.lines() {
            out.push_str(prefix);
            out.push_str(line);
            out.push('\n');
        }
        out.push_str(prefix.trim_end());
        out.push('\n');
    }
}

fn block(node: &Value, depth: usize) -> String {
    if depth > MAX_DEPTH {
        return placeholder("nested too deeply");
    }
    let kind = node["type"].as_str().unwrap_or("");
    match kind {
        "paragraph" => inline(node, depth),
        "heading" => {
            let level = node["attrs"]["level"].as_u64().unwrap_or(1).clamp(1, 6) as usize;
            format!("{} {}", "#".repeat(level), inline(node, depth))
        }
        "bulletList" | "orderedList" => list(node, depth, kind == "orderedList"),
        "taskList" => task_list(node, depth),
        "decisionList" => decision_list(node, depth),
        "expand" | "nestedExpand" => {
            let title = node["attrs"]["title"].as_str().unwrap_or("").trim();
            let title = if title.is_empty() {
                "Details".to_owned()
            } else {
                escape(title)
            };
            let mut inner = format!("> **{title}**\n>\n");
            blocks(&mut inner, node, depth, "> ");
            inner.trim_end().to_owned()
        }
        // One after the other: a pane has no room for them side by side.
        "layoutSection" | "layoutColumn" => {
            let mut inner = String::new();
            blocks(&mut inner, node, depth, "");
            inner.trim_end().to_owned()
        }
        "codeBlock" => code_block(node),
        "blockquote" => {
            let mut inner = String::new();
            blocks(&mut inner, node, depth, "> ");
            inner.trim_end().to_owned()
        }
        "panel" => {
            let label = match node["attrs"]["panelType"].as_str().unwrap_or("info") {
                "warning" => "Warning",
                "error" => "Error",
                "success" => "Success",
                "note" => "Note",
                _ => "Info",
            };
            let mut inner = format!("> **{label}:**\n>\n");
            blocks(&mut inner, node, depth, "> ");
            inner.trim_end().to_owned()
        }
        "rule" => "---".into(),
        "table" => table(node, depth),
        "mediaSingle" | "mediaGroup" | "media" => placeholder("image or attachment, not loaded"),
        "" => placeholder("content without a type"),
        other => placeholder(&format!("unsupported content: {other}")),
    }
}

fn list(node: &Value, depth: usize, ordered: bool) -> String {
    let mut out = String::new();
    // Markdown takes the start number from the first item.
    let start = node["attrs"]["order"]
        .as_u64()
        .unwrap_or(1)
        .min(999_999_000) as usize;
    for (i, item) in children(node).iter().enumerate() {
        let marker = if ordered {
            format!("{}. ", start + i)
        } else {
            "- ".into()
        };
        let pad = " ".repeat(marker.len());
        let mut first = true;
        for child in children(item) {
            let text = block(child, depth + 1);
            for line in text.lines() {
                out.push_str(if first { &marker } else { &pad });
                out.push_str(line);
                out.push('\n');
                first = false;
            }
        }
        if first {
            out.push_str(marker.trim_end());
            out.push('\n');
        }
    }
    out.trim_end().to_owned()
}

fn task_list(node: &Value, depth: usize) -> String {
    marked_items(node, depth, "taskList", |item| {
        if item["attrs"]["state"].as_str() == Some("DONE") {
            "- [x] "
        } else {
            "- [ ] "
        }
    })
}

fn decision_list(node: &Value, depth: usize) -> String {
    marked_items(node, depth, "decisionList", |item| {
        if item["attrs"]["state"].as_str() == Some("DECIDED") {
            "- **Decided:** "
        } else {
            "- **Undecided:** "
        }
    })
}

/// Each item's inline content after `marker`; a nested list of the same `kind` is indented under
/// the item before it.
fn marked_items(
    node: &Value,
    depth: usize,
    kind: &str,
    marker: impl Fn(&Value) -> &'static str,
) -> String {
    let mut out = String::new();
    for item in children(node) {
        if item["type"] == kind {
            for line in block(item, depth + 1).lines() {
                out.push_str("  ");
                out.push_str(line);
                out.push('\n');
            }
            continue;
        }
        let text = if depth + 1 > MAX_DEPTH {
            placeholder("nested too deeply")
        } else {
            inline(item, depth + 1)
        };
        for (i, line) in text.lines().enumerate() {
            out.push_str(if i == 0 { marker(item) } else { "  " });
            out.push_str(line);
            out.push('\n');
        }
        if text.lines().next().is_none() {
            out.push_str(marker(item).trim_end());
            out.push('\n');
        }
    }
    out.trim_end().to_owned()
}

/// Its line breaks as `\n`: a `\r` is one for the preview too.
fn code_text(node: &Value) -> String {
    let text: String = children(node)
        .iter()
        .filter_map(|t| t["text"].as_str())
        .collect();
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// With backticks longer than any run inside, on one line.
fn code_span(text: &str) -> String {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let tick = "`".repeat(longest + 1);
    // Not escaped: nothing is interpreted inside a code span, and markdown-it escapes HTML there.
    format!("{tick} {} {tick}", text.replace(['\r', '\n'], " "))
}

fn code_block(node: &Value) -> String {
    let text = code_text(node);
    // Longer than any backtick run inside, so the code cannot end it.
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat((longest + 1).max(3));
    let lang: String = node["attrs"]["language"]
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '#'))
        .take(30)
        .collect();
    // Others' diagrams are never run through Mermaid.
    let lang = if lang.eq_ignore_ascii_case("mermaid") {
        String::new()
    } else {
        lang
    };
    format!("{fence}{lang}\n{}\n{fence}", text.trim_end_matches('\n'))
}

/// Columns and rows; the rest is cut with a note, as rows are padded to the widest one.
const MAX_TABLE_COLUMNS: usize = 100;
const MAX_TABLE_ROWS: usize = 1000;

fn table(node: &Value, depth: usize) -> String {
    let cut = children(node).len() > MAX_TABLE_ROWS
        || children(node)
            .iter()
            .any(|r| children(r).len() > MAX_TABLE_COLUMNS);
    let rows: Vec<Vec<String>> = children(node)
        .iter()
        .take(MAX_TABLE_ROWS)
        .map(|row| {
            children(row)
                .iter()
                .take(MAX_TABLE_COLUMNS)
                .map(|cell| escape_cell_pipes(&cell_line(cell, depth)))
                .collect()
        })
        .collect();
    let width = rows.iter().map(Vec::len).max().unwrap_or(0);
    if width == 0 {
        return String::new();
    }
    let line = |cells: &[String]| {
        let mut l = String::from("|");
        for i in 0..width {
            l.push(' ');
            l.push_str(cells.get(i).map(String::as_str).unwrap_or(""));
            l.push_str(" |");
        }
        l
    };
    let header_row = children(node)
        .first()
        .is_some_and(|r| children(r).iter().all(|c| c["type"] == "tableHeader"));
    let mut out = Vec::new();
    let mut rest = rows.as_slice();
    if header_row {
        out.push(line(&rows[0]));
        rest = &rows[1..];
    } else {
        out.push(line(&vec![String::new(); width]));
    }
    out.push(format!("|{}", " --- |".repeat(width)));
    for r in rest {
        out.push(line(r));
    }
    if cut {
        out.push(String::new());
        out.push("*[The table is longer than Kodare shows.]*".into());
    }
    out.join("\n")
}

/// On one line, as a table row is: a code block becomes a code span, a hard break a space.
fn cell_line(cell: &Value, depth: usize) -> String {
    children(cell)
        .iter()
        .map(|b| {
            if b["type"] == "codeBlock" && depth < MAX_DEPTH {
                code_span(&code_text(b))
            } else {
                one_line(&block(b, depth + 1))
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Its line breaks as spaces; a hard break (an unescaped `\` before the break) loses its `\`.
fn one_line(md: &str) -> String {
    let mut out = String::with_capacity(md.len());
    let mut backslashes = 0usize;
    for c in md.chars() {
        if c == '\n' || c == '\r' {
            if backslashes % 2 == 1 {
                out.pop();
            }
            out.push(' ');
            backslashes = 0;
            continue;
        }
        backslashes = if c == '\\' { backslashes + 1 } else { 0 };
        out.push(c);
    }
    out
}

/// Every `|` that would end the cell: escaped text has `\|` already, code spans and link targets
/// have theirs raw.
fn escape_cell_pipes(cell: &str) -> String {
    let mut out = String::with_capacity(cell.len());
    let mut backslashes = 0usize;
    for c in cell.chars() {
        if c == '|' && backslashes.is_multiple_of(2) {
            out.push('\\');
        }
        backslashes = if c == '\\' { backslashes + 1 } else { 0 };
        out.push(c);
    }
    out
}

fn inline(node: &Value, depth: usize) -> String {
    let mut out = String::new();
    for child in children(node) {
        if depth > MAX_DEPTH {
            out.push_str(&placeholder("nested too deeply"));
            break;
        }
        match child["type"].as_str().unwrap_or("") {
            "text" => out.push_str(&marked(child)),
            "hardBreak" => out.push_str("\\\n"),
            "mention" => {
                let name = child["attrs"]["text"].as_str().unwrap_or("someone");
                let name = if name.starts_with('@') {
                    name.to_owned()
                } else {
                    format!("@{name}")
                };
                out.push_str(&escape(&name));
            }
            "emoji" => {
                let e = child["attrs"]["text"]
                    .as_str()
                    .or_else(|| child["attrs"]["shortName"].as_str())
                    .unwrap_or("");
                out.push_str(&escape(e));
            }
            "inlineCard" | "blockCard" => {
                match child["attrs"]["url"].as_str().and_then(safe_href) {
                    Some(url) => out.push_str(&format!("<{url}>")),
                    None => out.push_str(&placeholder("link")),
                }
            }
            "status" => {
                let t = child["attrs"]["text"].as_str().unwrap_or("");
                out.push_str(&format!("**{}**", escape(t)));
            }
            "date" => {
                // Milliseconds since the epoch, as a string or a number.
                let ts = &child["attrs"]["timestamp"];
                let ms = ts
                    .as_str()
                    .and_then(|t| t.trim().parse::<i64>().ok())
                    .or_else(|| ts.as_i64());
                match ms.and_then(crate::iso_time::date_of_ms) {
                    Some(date) => out.push_str(&escape(&date)),
                    None => out.push_str(&placeholder("date")),
                }
            }
            "mediaInline" | "media" => out.push_str(&placeholder("attachment, not loaded")),
            other => out.push_str(&placeholder(&format!("unsupported content: {other}"))),
        }
    }
    out
}

fn marked(node: &Value) -> String {
    let raw = node["text"].as_str().unwrap_or("");
    let marks = node["marks"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let has = |m: &str| marks.iter().any(|x| x["type"] == m);
    if has("code") {
        return code_span(raw);
    }
    let mut text = escape(raw);
    if text.trim().is_empty() {
        return text;
    }
    if has("strong") {
        text = format!("**{text}**");
    }
    if has("em") {
        text = format!("*{text}*");
    }
    if has("strike") {
        text = format!("~~{text}~~");
    }
    if let Some(link) = marks.iter().find(|m| m["type"] == "link") {
        if let Some(href) = link["attrs"]["href"].as_str().and_then(safe_href) {
            text = format!("[{text}](<{href}>)");
        }
    }
    text
}
