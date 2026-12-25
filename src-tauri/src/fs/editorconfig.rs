//! The `.editorconfig` rules for a document, from its folder up to the root it is given; a file
//! above the root is not read. The files are untrusted: read through the guard and with limits, and
//! globs are matched in linear time, so none can make a lookup slow. Of the properties only those
//! Kodare supports are returned; `charset` is a check, as Kodare saves UTF-8 only.

use std::collections::HashMap;
use std::path::{Component, Path};

use globset::{GlobBuilder, GlobMatcher};
use serde::Serialize;

use super::guard::shown;
use super::read::read_regular;
use super::relpath;
use crate::error::{AppError, AppResult};

/// A larger file is skipped, and named in `problems`.
const FILE_MAX: u64 = 64 * 1024;
/// Per file; the rest are ignored, and named in `problems`.
const SECTIONS_MAX: usize = 256;
/// Over all the files of one lookup.
pub const SECTIONS_TOTAL_MAX: usize = 1024;
pub const GLOB_MAX: usize = 1024;
/// Folders looked at above a document.
const LEVELS_MAX: usize = 64;
/// The limit in the EditorConfig specification.
const VALUE_MAX: usize = 255;
/// The range of `documents.tabWidth`; a width outside 1..=16 is ignored.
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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_style: Option<IndentStyle>,
    /// Columns per level; `indent_size = tab` gives the tab width.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_size: Option<u8>,
    /// `indent_size` when only that is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_width: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_of_line: Option<EndOfLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub insert_final_newline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trim_trailing_whitespace: Option<bool>,
    /// As written, lower case: a check only, as Kodare never converts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charset: Option<String>,
    /// The files that set something, as wire paths relative to the root, the farthest first.
    pub files: Vec<String>,
    /// What was skipped for the limits, in words.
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

    /// `value` is lower case. A refused value is ignored, so a farther file's valid value stays.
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
    truncated: bool,
}

/// `#` and `;` start a comment only at the start of a line, as the specification says.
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

/// A glob without a `/` matches at any depth below the file's folder. None: too long, or it does
/// not compile.
fn compile(glob: &str) -> Option<GlobMatcher> {
    if glob.is_empty() || glob.len() > GLOB_MAX {
        return None;
    }
    let anchored = glob.contains('/');
    let body = glob.strip_prefix('/').unwrap_or(glob);
    let body = any_depth(body);
    let pattern = if anchored { body } else { format!("**/{body}") };
    GlobBuilder::new(&pattern)
        .literal_separator(true)
        .backslash_escape(true)
        .empty_alternates(true)
        .build()
        .ok()
        .map(|g| g.compile_matcher())
}

/// A `**` followed by more of the name (`src/**.rs`) crosses folders in EditorConfig, but `globset`
/// reads it as `*`: it is written as `{**/,}*`.
fn any_depth(glob: &str) -> String {
    let mut out = String::with_capacity(glob.len());
    let mut chars = glob.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                out.push(c);
                out.extend(chars.next());
            }
            '*' if chars.peek() == Some(&'*') => {
                chars.next();
                match chars.peek() {
                    None | Some('/') => out.push_str("**"),
                    Some(_) => out.push_str("{**/,}*"),
                }
            }
            c => out.push(c),
        }
    }
    out
}

/// Lossy for a name that is not UTF-8.
fn match_text(rel: &Path) -> String {
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// `rel` need not exist yet. A file that cannot be read counts as missing.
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
            if !compile(&section.glob).is_some_and(|g| g.is_match(&path)) {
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
        compile(g).is_some_and(|c| c.is_match(path))
    }

    #[test]
    fn globs_follow_the_specification() {
        assert!(glob("*", "src/deep/a.rs"), "no slash: any depth");
        assert!(glob("*.md", "docs/readme.md"));
        assert!(!glob("src/*.rs", "src/x/a.rs"), "* stops at /");
        assert!(!glob("src/*.rs", "lib/src/a.rs"), "a slash anchors it");
        assert!(glob("/src/*.rs", "src/a.rs"));
        assert!(glob("src/**.rs", "src/x/y/a.rs"));
        assert!(glob("**/test/*.js", "a/b/test/x.js"));
        assert!(
            glob("**/test/*.js", "test/x.js"),
            "**/ also matches no folder"
        );
        assert!(!glob("a?c", "a/c"));
        assert!(glob("*.{js,{c,m}ts}", "x.mts"), "nested braces");
        assert!(!glob("*.{js,ts}", "x.rs"));
        assert!(!glob("[!abc].txt", "b.txt"));
        assert!(glob("[!abc].txt", "d.txt"));
        assert!(
            !glob("file{1..3}.txt", "file2.txt"),
            "a range is not supported"
        );
        assert!(glob("a\\*b", "a*b"));
        assert!(!glob("a\\*b", "axb"));
        assert!(!glob("a.b", "axb"), "regex characters are literal");
        assert!(compile("[unclosed").is_none(), "a broken glob is ignored");
        assert!(glob("a(b)+c", "a(b)+c"));
    }

    #[test]
    fn a_hostile_glob_is_bounded() {
        let long = "*".repeat(GLOB_MAX + 1);
        assert!(compile(&long).is_none());
        // Matching is linear, so this returns at once.
        let stars = "*a".repeat(400);
        let name = "a".repeat(4000) + "b";
        assert!(!glob(&stars, &name));
        let deep = "{".repeat(300) + "a,b" + &"}".repeat(300);
        let _ = compile(&deep).map(|g| g.is_match("a"));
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
        assert_eq!(top.indent_size, Some(4));
        // [*.md] comes later.
        assert_eq!(top.trim_trailing_whitespace, Some(false));
        let rs = rules(&root, "src/main.rs");
        assert_eq!(rs.indent_size, Some(2));
        let lib = rules(&root, "src/lib.rs");
        assert_eq!(lib.indent_size, None, "unset removes it");
    }

    #[test]
    fn root_true_stops_the_search_and_nothing_above_the_root_is_read() {
        let (tmp, root) = project();
        // Above the project.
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
}
