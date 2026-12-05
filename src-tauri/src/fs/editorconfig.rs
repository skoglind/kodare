//! The `.editorconfig` rules for a document (T-INV-77, DOC-07, DEC-000015 `formatting`, D-285): Kodare changes text
//! the user did not type only where the project's `.editorconfig` asks for it, and only when the user saves or presses
//! Format. Nothing is applied by default.
//!
//! The files are untrusted project input. Each is read through the guard (beneath the root, no link out of it), at
//! most [`FILE_MAX`] bytes, with at most [`SECTIONS_MAX`] sections ([`SECTIONS_TOTAL_MAX`] over all the files of one
//! lookup); a section name longer than [`GLOB_MAX`] is skipped. Section globs become `regex` patterns, whose matching
//! is linear in the path and whose compiled size is bounded, so no file can make a lookup slow. Only the properties
//! Kodare supports are returned: `indent_style`, `indent_size`, `tab_width`, `end_of_line`, `insert_final_newline`,
//! `trim_trailing_whitespace`, and `charset` as a check (Kodare saves UTF-8 and never converts).
//!
//! The lookup goes from the document's folder up to the root it is given (the project, or the AI workspace outside
//! it) and stops at a file with `root = true`; a `.editorconfig` above the root is not read (D-285). Nearer files win
//! over farther ones, later sections over earlier ones, and `unset` removes a property.

use std::collections::HashMap;
use std::path::{Component, Path};

use regex::{Regex, RegexBuilder};
use serde::Serialize;

use super::guard::shown;
use super::read::read_regular;
use super::relpath;
use crate::error::{AppError, AppResult};

/// The largest `.editorconfig` read; a larger one is skipped (and named in `problems`).
pub const FILE_MAX: u64 = 64 * 1024;
/// Sections read from one file; the rest are ignored (and named in `problems`).
pub const SECTIONS_MAX: usize = 256;
/// Sections matched over all the files of one lookup.
pub const SECTIONS_TOTAL_MAX: usize = 1024;
/// The longest section name (glob) that is matched.
pub const GLOB_MAX: usize = 1024;
/// Folders looked at above a document (a deeper path stops there).
const LEVELS_MAX: usize = 64;
/// The compiled size of one glob's pattern.
const REGEX_SIZE_MAX: usize = 1 << 20;
/// Numeric ranges (`{1..9}`) in one glob.
const RANGES_MAX: usize = 16;
/// The longest property value read (the EditorConfig specification's limit).
const VALUE_MAX: usize = 255;
/// Indentation and tab widths outside 1..=16 are ignored (as `documents.tabWidth`'s range, T-INV-61).
pub const WIDTH_MAX: u8 = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum IndentStyle {
    Tab,
    Space,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EndOfLine {
    Lf,
    Crlf,
    Cr,
}

/// What the project's `.editorconfig` files say about one document. An absent field: not set (or `unset`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_style: Option<IndentStyle>,
    /// Columns per indentation level (`indent_size = tab`, or `indent_style = tab` alone, gives the tab width).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_size: Option<u8>,
    /// Columns a tab is shown as (`indent_size` when only that is set).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_width: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_of_line: Option<EndOfLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub insert_final_newline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trim_trailing_whitespace: Option<bool>,
    /// As written, lower case: a check only (Kodare saves UTF-8 and never converts).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charset: Option<String>,
    /// The `.editorconfig` files that set something for the document (wire paths relative to the root), the farthest
    /// first.
    pub files: Vec<String>,
    /// Files or sections skipped for the limits above, said in words.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub problems: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Key {
    IndentStyle,
    IndentSize,
    TabWidth,
    EndOfLine,
    InsertFinalNewline,
    TrimTrailingWhitespace,
    Charset,
}

impl Key {
    fn of(name: &str) -> Option<Key> {
        Some(match name {
            "indent_style" => Key::IndentStyle,
            "indent_size" => Key::IndentSize,
            "tab_width" => Key::TabWidth,
            "end_of_line" => Key::EndOfLine,
            "insert_final_newline" => Key::InsertFinalNewline,
            "trim_trailing_whitespace" => Key::TrimTrailingWhitespace,
            "charset" => Key::Charset,
            _ => return None,
        })
    }

    /// Whether `value` (lower case) is one this property takes; `unset` always is. Another value is ignored, so a
    /// farther file's valid value stays.
    fn accepts(self, value: &str) -> bool {
        value == "unset"
            || match self {
                Key::IndentStyle => matches!(value, "tab" | "space"),
                Key::IndentSize => value == "tab" || width(value).is_some(),
                Key::TabWidth => width(value).is_some(),
                Key::EndOfLine => matches!(value, "lf" | "crlf" | "cr"),
                Key::InsertFinalNewline | Key::TrimTrailingWhitespace => {
                    matches!(value, "true" | "false")
                }
                Key::Charset => {
                    !value.is_empty()
                        && value.len() <= 32
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                }
            }
    }
}

fn width(value: &str) -> Option<u8> {
    value
        .parse::<u8>()
        .ok()
        .filter(|n| (1..=WIDTH_MAX).contains(n))
}

#[derive(Debug, Default)]
struct Section {
    glob: String,
    pairs: Vec<(Key, String)>,
}

#[derive(Debug, Default)]
struct Parsed {
    root: bool,
    sections: Vec<Section>,
    /// More than [`SECTIONS_MAX`] sections: the rest were not read.
    truncated: bool,
}

/// One `.editorconfig`'s preamble `root` and its sections with the supported properties. Lines are trimmed; `#` and
/// `;` start a comment line (not an inline comment, as the specification says); keys and values are compared in
/// lower case; other lines are ignored.
fn parse(text: &str) -> Parsed {
    let mut parsed = Parsed::default();
    let mut current: Option<Section> = None;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.len() >= 2 && line.starts_with('[') && line.ends_with(']') {
            let count = parsed.sections.len() + usize::from(current.is_some());
            if count >= SECTIONS_MAX {
                parsed.truncated = true;
                break;
            }
            parsed.sections.extend(current.take());
            current = Some(Section {
                glob: line[1..line.len() - 1].to_string(),
                pairs: Vec::new(),
            });
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim();
        if value.len() > VALUE_MAX {
            continue;
        }
        let value = value.to_ascii_lowercase();
        match &mut current {
            None => {
                if key == "root" {
                    parsed.root = value == "true";
                }
            }
            Some(section) => {
                if let Some(k) = Key::of(&key).filter(|k| k.accepts(&value)) {
                    section.pairs.push((k, value));
                }
            }
        }
    }
    parsed.sections.extend(current);
    parsed
}

/// A section's glob, compiled: `ranges` are the bounds of its `{n1..n2}` groups, in the order of the pattern's capture
/// groups (the only capturing groups it has).
struct Glob {
    regex: Regex,
    ranges: Vec<(i64, i64)>,
}

impl Glob {
    /// EditorConfig's globs: `*` (not `/`), `**`, `?`, `[abc]` / `[!abc]`, `{a,b}` (nested too), `{n1..n2}` and `\`
    /// escapes. A glob with a `/` is relative to the `.editorconfig`'s folder (a leading `/` is dropped); one without
    /// matches a file at any depth below it. None for a glob too long or that does not compile within the limits.
    fn compile(glob: &str) -> Option<Glob> {
        if glob.is_empty() || glob.len() > GLOB_MAX {
            return None;
        }
        let chars: Vec<char> = glob.chars().collect();
        let anchored = has_slash(&chars);
        let body = chars.strip_prefix(&['/']).unwrap_or(&chars);
        let mut pattern = String::from("^");
        if !anchored {
            pattern.push_str("(?:.*/)?");
        }
        let mut ranges = Vec::new();
        translate(body, &mut pattern, &mut ranges)?;
        pattern.push('$');
        let regex = RegexBuilder::new(&pattern)
            .size_limit(REGEX_SIZE_MAX)
            .dfa_size_limit(REGEX_SIZE_MAX)
            .build()
            .ok()?;
        Some(Glob { regex, ranges })
    }

    /// Whether `path` (relative to the `.editorconfig`'s folder, `/`-separated) matches. A number in a `{n1..n2}`
    /// group must lie in its range.
    fn matches(&self, path: &str) -> bool {
        if self.ranges.is_empty() {
            return self.regex.is_match(path);
        }
        let Some(caps) = self.regex.captures(path) else {
            return false;
        };
        self.ranges.iter().enumerate().all(|(n, &(lo, hi))| {
            caps.get(n + 1)
                .is_none_or(|m| m.as_str().parse::<i64>().is_ok_and(|v| lo <= v && v <= hi))
        })
    }
}

/// A `/` outside brackets: the glob is relative to the file's folder.
fn has_slash(chars: &[char]) -> bool {
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 2,
            '[' => match class_end(chars, i) {
                Some(end) => i = end + 1,
                None => i += 1,
            },
            '/' => return true,
            _ => i += 1,
        }
    }
    false
}

/// The `]` closing the class that starts at `start`, or None (then `[` is a literal). A class holding `/` is no class.
fn class_end(p: &[char], start: usize) -> Option<usize> {
    let mut i = start + 1;
    while i < p.len() {
        match p[i] {
            '\\' => i += 2,
            '/' => return None,
            ']' if i > start + 1 => return Some(i),
            _ => i += 1,
        }
    }
    None
}

/// The `}` matching the `{` at `start` (nested braces counted), or None (then `{` is a literal).
fn brace_end(p: &[char], start: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut i = start;
    while i < p.len() {
        match p[i] {
            '\\' => i += 1,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// The parts of a brace's content split at its own commas (not at those of nested braces).
fn split_commas(p: &[char]) -> Vec<&[char]> {
    let mut parts = Vec::new();
    let mut depth = 0usize;
    let mut from = 0;
    let mut i = 0;
    while i < p.len() {
        match p[i] {
            '\\' => i += 1,
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                parts.push(&p[from..i]);
                from = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    parts.push(&p[from..]);
    parts
}

/// `{n1..n2}`'s bounds, the lower first.
fn numeric_range(p: &[char]) -> Option<(i64, i64)> {
    let s: String = p.iter().collect();
    let (a, b) = s.split_once("..")?;
    let number = |t: &str| {
        let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
        (!digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit()))
            .then(|| t.parse::<i64>().ok())
            .flatten()
    };
    let (a, b) = (number(a)?, number(b)?);
    Some((a.min(b), a.max(b)))
}

fn literal(out: &mut String, c: char) {
    let mut buf = [0u8; 4];
    out.push_str(&regex::escape(c.encode_utf8(&mut buf)));
}

/// Appends the pattern of glob `p` to `out`; None when it has too many ranges.
fn translate(p: &[char], out: &mut String, ranges: &mut Vec<(i64, i64)>) -> Option<()> {
    let mut i = 0;
    while i < p.len() {
        match p[i] {
            '\\' => {
                literal(out, p.get(i + 1).copied().unwrap_or('\\'));
                i += 2;
            }
            // `**/`: any number of folders, none too.
            '*' if p.get(i + 1) == Some(&'*') && p.get(i + 2) == Some(&'/') => {
                out.push_str("(?:.*/)?");
                i += 3;
            }
            '*' if p.get(i + 1) == Some(&'*') => {
                out.push_str(".*");
                i += 2;
            }
            '*' => {
                out.push_str("[^/]*");
                i += 1;
            }
            '?' => {
                out.push_str("[^/]");
                i += 1;
            }
            '[' => match class_end(p, i) {
                Some(end) => {
                    class(out, &p[i + 1..end]);
                    i = end + 1;
                }
                None => {
                    literal(out, '[');
                    i += 1;
                }
            },
            '{' => match brace_end(p, i) {
                Some(end) => {
                    let inner = &p[i + 1..end];
                    if let Some(range) = numeric_range(inner) {
                        if ranges.len() >= RANGES_MAX {
                            return None;
                        }
                        out.push_str("([+-]?[0-9]+)");
                        ranges.push(range);
                    } else {
                        let parts = split_commas(inner);
                        if parts.len() < 2 {
                            // `{single}` is literal braces around a glob (the specification's tests).
                            literal(out, '{');
                            translate(inner, out, ranges)?;
                            literal(out, '}');
                        } else {
                            out.push_str("(?:");
                            for (n, part) in parts.iter().enumerate() {
                                if n > 0 {
                                    out.push('|');
                                }
                                translate(part, out, ranges)?;
                            }
                            out.push(')');
                        }
                    }
                    i = end + 1;
                }
                None => {
                    literal(out, '{');
                    i += 1;
                }
            },
            c => {
                literal(out, c);
                i += 1;
            }
        }
    }
    Some(())
}

/// A bracket class: `!` (or `^`) first negates it (never matching `/`); `a-z` is a range; everything else is literal.
fn class(out: &mut String, p: &[char]) {
    let (negated, body) = match p.first() {
        Some('!' | '^') if p.len() > 1 => (true, &p[1..]),
        _ => (false, p),
    };
    // Each character and whether it was escaped.
    let mut items = Vec::with_capacity(body.len());
    let mut i = 0;
    while i < body.len() {
        if body[i] == '\\' && i + 1 < body.len() {
            items.push((body[i + 1], true));
            i += 2;
        } else {
            items.push((body[i], false));
            i += 1;
        }
    }
    out.push('[');
    if negated {
        out.push_str("^/");
    }
    for (n, &(c, escaped)) in items.iter().enumerate() {
        if c == '-' && !escaped && n > 0 && n + 1 < items.len() {
            out.push('-');
        } else if c.is_ascii_alphanumeric() || !c.is_ascii() {
            out.push(c);
        } else {
            out.push('\\');
            out.push(c);
        }
    }
    out.push(']');
}

/// `rel` as `/`-separated text for matching (a name that is not UTF-8 lossily).
fn match_text(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// The rules for document `rel` (relative to `root`, which need not exist yet: a Save as target). A file that cannot
/// be read is treated as missing; the limits above say what was skipped in `problems`.
pub fn for_file(root: &Path, rel: &Path) -> AppResult<EditorConfig> {
    if rel.as_os_str().is_empty() || rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(AppError::Invalid(format!(
            "{} is not a document path",
            shown(rel)
        )));
    }
    let mut problems = Vec::new();
    // Nearest first while reading; applied farthest first.
    let mut found = Vec::new();
    for dir in rel.ancestors().skip(1).take(LEVELS_MAX) {
        let file = dir.join(".editorconfig");
        match read_regular(root, &file, FILE_MAX) {
            Ok(bytes) => {
                let parsed = parse(&String::from_utf8_lossy(&bytes));
                if parsed.truncated {
                    problems.push(format!(
                        "{} has more than {SECTIONS_MAX} sections: the rest are ignored",
                        shown(&file)
                    ));
                }
                let stop = parsed.root;
                found.push((dir, file, parsed));
                if stop {
                    break;
                }
            }
            Err(AppError::TooLarge(_)) => problems.push(format!(
                "{} is larger than {} KiB: not read",
                shown(&file),
                FILE_MAX / 1024
            )),
            // Missing, a folder, unreadable, or a link out of the root: as if it were not there.
            Err(_) => {}
        }
    }
    let mut values: HashMap<Key, String> = HashMap::new();
    let mut files = Vec::new();
    let mut budget = SECTIONS_TOTAL_MAX;
    'files: for (dir, file, parsed) in found.iter().rev() {
        let Ok(below) = rel.strip_prefix(dir) else {
            continue;
        };
        let path = match_text(below);
        let mut used = false;
        for section in &parsed.sections {
            if section.pairs.is_empty() {
                continue;
            }
            if budget == 0 {
                problems.push(format!(
                    "more than {SECTIONS_TOTAL_MAX} sections apply: the rest are ignored"
                ));
                break 'files;
            }
            budget -= 1;
            if section.glob.len() > GLOB_MAX {
                problems.push(format!(
                    "{}: a section name is longer than {GLOB_MAX} characters: it is ignored",
                    shown(file)
                ));
                continue;
            }
            if !Glob::compile(&section.glob).is_some_and(|g| g.matches(&path)) {
                continue;
            }
            for (key, value) in &section.pairs {
                values.insert(*key, value.clone());
            }
            used = true;
        }
        if used {
            files.push(relpath::encode(file));
        }
    }
    Ok(resolve(&values, files, problems))
}

fn resolve(
    values: &HashMap<Key, String>,
    files: Vec<String>,
    problems: Vec<String>,
) -> EditorConfig {
    let get = |k: Key| values.get(&k).map(String::as_str).filter(|v| *v != "unset");
    let indent_style = get(Key::IndentStyle).and_then(|v| match v {
        "tab" => Some(IndentStyle::Tab),
        "space" => Some(IndentStyle::Space),
        _ => None,
    });
    let size = get(Key::IndentSize);
    let tab_width = get(Key::TabWidth)
        .and_then(width)
        .or_else(|| size.and_then(width));
    let indent_size = match size {
        Some("tab") => tab_width,
        Some(n) => width(n),
        None if indent_style == Some(IndentStyle::Tab) => tab_width,
        None => None,
    };
    let flag = |k: Key| get(k).map(|v| v == "true");
    EditorConfig {
        indent_style,
        indent_size,
        tab_width,
        end_of_line: get(Key::EndOfLine).and_then(|v| match v {
            "lf" => Some(EndOfLine::Lf),
            "crlf" => Some(EndOfLine::Crlf),
            "cr" => Some(EndOfLine::Cr),
            _ => None,
        }),
        insert_final_newline: flag(Key::InsertFinalNewline),
        trim_trailing_whitespace: flag(Key::TrimTrailingWhitespace),
        charset: get(Key::Charset).map(str::to_string),
        files,
        problems,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kodare_core::platform::os::Canonical;
    use std::path::PathBuf;

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    fn project() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let root = root.canonical().unwrap();
        (dir, root)
    }

    fn rules(root: &Path, rel: &str) -> EditorConfig {
        for_file(root, Path::new(rel)).unwrap()
    }

    fn glob(g: &str, path: &str) -> bool {
        Glob::compile(g).is_some_and(|c| c.matches(path))
    }

    #[test]
    fn globs_follow_the_specification() {
        assert!(glob("*", "a.rs"));
        assert!(glob("*", "src/deep/a.rs"), "no slash: any depth");
        assert!(glob("*.md", "docs/readme.md"));
        assert!(!glob("*.md", "docs/readme.mdx"));
        assert!(glob("Makefile", "sub/Makefile"));
        assert!(glob("src/*.rs", "src/a.rs"));
        assert!(!glob("src/*.rs", "src/x/a.rs"), "* stops at /");
        assert!(!glob("src/*.rs", "lib/src/a.rs"), "a slash anchors it");
        assert!(glob("/src/*.rs", "src/a.rs"));
        assert!(glob("src/**.rs", "src/x/y/a.rs"));
        assert!(glob("**/test/*.js", "a/b/test/x.js"));
        assert!(
            glob("**/test/*.js", "test/x.js"),
            "**/ also matches no folder"
        );
        assert!(glob("[a\\-z].txt", "-.txt"), "an escaped - is literal");
        assert!(!glob("[a\\-z].txt", "b.txt"));
        assert!(glob("a?c", "abc"));
        assert!(!glob("a?c", "a/c"));
        assert!(glob("*.{js,ts}", "x.ts"));
        assert!(glob("*.{js,{c,m}ts}", "x.mts"), "nested braces");
        assert!(!glob("*.{js,ts}", "x.rs"));
        assert!(
            glob("{single}", "{single}"),
            "a brace without a comma is literal"
        );
        assert!(glob("[abc].txt", "b.txt"));
        assert!(!glob("[!abc].txt", "b.txt"));
        assert!(glob("[!abc].txt", "d.txt"));
        assert!(glob("[a-c].txt", "b.txt"));
        assert!(glob("file{1..3}.txt", "file2.txt"));
        assert!(!glob("file{1..3}.txt", "file4.txt"));
        assert!(glob("file{-3..-1}.txt", "file-2.txt"));
        assert!(glob("a\\*b", "a*b"));
        assert!(!glob("a\\*b", "axb"));
        assert!(glob("a.b", "a.b"));
        assert!(!glob("a.b", "axb"), "regex characters are literal");
        assert!(glob("[unclosed", "[unclosed"));
        assert!(glob("a(b)+c", "a(b)+c"));
    }

    #[test]
    fn a_hostile_glob_is_bounded() {
        let long = "*".repeat(GLOB_MAX + 1);
        assert!(Glob::compile(&long).is_none());
        // Many stars against a long name: linear matching, so this returns at once.
        let stars = "*a".repeat(400);
        let name = "a".repeat(4000) + "b";
        assert!(!glob(&stars, &name));
        let ranges = "{1..2}".repeat(RANGES_MAX + 1);
        assert!(Glob::compile(&ranges).is_none());
        let deep = "{".repeat(300) + "a,b" + &"}".repeat(300);
        // Either too deeply nested to compile or a pattern that matches "a": never a crash.
        let _ = Glob::compile(&deep).map(|g| g.matches("a"));
    }

    #[test]
    fn the_nearest_file_and_the_last_section_win() {
        let (_tmp, root) = project();
        write(
            &root,
            ".editorconfig",
            "root = true\n\n[*]\nindent_style = space\nindent_size = 4\ntrim_trailing_whitespace = true\n\
             insert_final_newline = true\nend_of_line = lf\ncharset = utf-8\n\n[*.md]\ntrim_trailing_whitespace = false\n",
        );
        write(
            &root,
            "src/.editorconfig",
            "[*.rs]\nindent_size = 2\n[lib.rs]\nindent_size = unset\n",
        );
        let top = rules(&root, "README.md");
        assert_eq!(top.indent_style, Some(IndentStyle::Space));
        assert_eq!(top.indent_size, Some(4));
        assert_eq!(top.tab_width, Some(4));
        assert_eq!(
            top.trim_trailing_whitespace,
            Some(false),
            "[*.md] comes later"
        );
        assert_eq!(top.insert_final_newline, Some(true));
        assert_eq!(top.end_of_line, Some(EndOfLine::Lf));
        assert_eq!(top.charset.as_deref(), Some("utf-8"));
        assert_eq!(top.files, vec![".editorconfig"]);
        let rs = rules(&root, "src/main.rs");
        assert_eq!(rs.indent_size, Some(2));
        assert_eq!(rs.files, vec![".editorconfig", "src/.editorconfig"]);
        let lib = rules(&root, "src/lib.rs");
        assert_eq!(lib.indent_size, None, "unset removes it");
        // A file that does not exist yet (a Save as target) gets its folder's rules.
        assert_eq!(rules(&root, "src/new.rs").indent_size, Some(2));
    }

    #[test]
    fn root_true_stops_the_search_and_nothing_above_the_root_is_read() {
        let (tmp, root) = project();
        // Above the project: never read.
        write(tmp.path(), ".editorconfig", "[*]\nindent_style = tab\n");
        write(&root, ".editorconfig", "[*]\ninsert_final_newline = true\n");
        write(
            &root,
            "a/.editorconfig",
            "root = true\n[*]\ntrim_trailing_whitespace = true\n",
        );
        let r = rules(&root, "a/b/x.txt");
        assert_eq!(r.trim_trailing_whitespace, Some(true));
        assert_eq!(
            r.insert_final_newline, None,
            "root = true in a/ stops there"
        );
        assert_eq!(rules(&root, "x.txt").indent_style, None);
        assert_eq!(rules(&root, "x.txt").insert_final_newline, Some(true));
    }

    #[test]
    fn nothing_without_a_file_and_invalid_values_are_ignored() {
        let (_tmp, root) = project();
        assert_eq!(rules(&root, "x.txt"), EditorConfig::default());
        write(
            &root,
            ".editorconfig",
            "[*]\nindent_size = 3\n[*]\nindent_size = 99\nend_of_line = native\nindent_style = TAB\n\
             tab_width = 0\ninsert_final_newline = yes\nmax_line_length = 80\n; comment\n# comment\nnonsense\n",
        );
        let r = rules(&root, "x.txt");
        assert_eq!(
            r.indent_style,
            Some(IndentStyle::Tab),
            "values are compared in lower case"
        );
        assert_eq!(
            r.indent_size,
            Some(3),
            "99 is out of range: the earlier 3 stays"
        );
        assert_eq!(r.tab_width, Some(3), "the tab width follows indent_size");
        assert_eq!(r.end_of_line, None);
        assert_eq!(r.insert_final_newline, None);
    }

    #[test]
    fn indent_size_tab_takes_the_tab_width() {
        let (_tmp, root) = project();
        write(
            &root,
            ".editorconfig",
            "[*]\nindent_size = tab\ntab_width = 8\n",
        );
        let r = rules(&root, "x.go");
        assert_eq!((r.indent_size, r.tab_width), (Some(8), Some(8)));
        write(&root, ".editorconfig", "[*]\nindent_style = tab\n");
        assert_eq!(rules(&root, "x.go").indent_size, None, "no width given");
    }

    #[test]
    fn limits_are_kept_and_said() {
        let (_tmp, root) = project();
        write(&root, ".editorconfig", &"#".repeat(FILE_MAX as usize + 1));
        let r = rules(&root, "x.txt");
        assert_eq!(r.problems.len(), 1);
        assert!(r.problems[0].contains("not read"), "{:?}", r.problems);
        let mut many = String::new();
        for n in 0..SECTIONS_MAX + 5 {
            many.push_str(&format!("[x{n}]\nindent_size = 2\n"));
        }
        many.push_str("[*]\nindent_size = 3\n");
        write(&root, ".editorconfig", &many);
        let r = rules(&root, "x.txt");
        assert_eq!(
            r.indent_size, None,
            "the section after the limit is not read"
        );
        assert!(r.problems[0].contains("sections"), "{:?}", r.problems);
    }

    #[test]
    fn a_link_out_of_the_root_is_not_followed() {
        let (tmp, root) = project();
        write(tmp.path(), "outside.ini", "[*]\nindent_style = tab\n");
        kodare_core::platform::os::symlink(
            tmp.path().join("outside.ini"),
            root.join(".editorconfig"),
        )
        .unwrap();
        assert_eq!(rules(&root, "x.txt").indent_style, None);
    }

    #[test]
    fn a_path_that_is_not_a_document_is_refused() {
        let (_tmp, root) = project();
        assert!(for_file(&root, Path::new("")).is_err());
        assert!(for_file(&root, Path::new("../x")).is_err());
        assert!(for_file(&root, Path::new("/etc/passwd")).is_err());
    }

    #[test]
    fn serializes_only_what_is_set() {
        let json = serde_json::to_value(EditorConfig {
            indent_style: Some(IndentStyle::Tab),
            end_of_line: Some(EndOfLine::Crlf),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "indentStyle": "tab", "endOfLine": "crlf", "files": [] })
        );
    }
}
