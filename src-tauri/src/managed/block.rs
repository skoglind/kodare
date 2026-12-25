//! Kodare's marked blocks in the user's Markdown files, `<!-- KODARE:BEGIN <name> v=<version>
//! sha256=<hash of the body as written> -->` … `<!-- KODARE:END <name> -->`: whole lines at column
//! 0. Only the block's bytes are changed, and a block that is not Kodare's own text, unchanged, is
//! never rewritten. A broken, unmatched or nested marker makes the file malformed: then no block in
//! it is touched. Pure text: the callers show the preview and write.

use kodare_core::hex::sha256_hex;
use serde::{Deserialize, Serialize};

const BEGIN: &str = "<!-- KODARE:BEGIN ";
const END: &str = "<!-- KODARE:END ";
const CLOSE: &str = " -->";

/// The version is the template's, the body what it renders now.
#[derive(Debug, Clone, Copy)]
pub struct Block<'a> {
    /// `[a-z0-9-]+`, unique per file.
    pub name: &'a str,
    pub version: u32,
    /// Lines with `\n` breaks (written with the file's own); no marker lines.
    pub body: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BlockState {
    NotInstalled,
    UpToDate,
    /// Kodare's own text (its hash matches) at an older version or rendered differently: the only
    /// one that is replaced.
    UpdateAvailable {
        installed: u32,
    },
    /// The body's hash differs from the recorded one.
    UserModified {
        installed: u32,
    },
    /// Written by a newer Kodare.
    Newer {
        installed: u32,
    },
    /// The reason names the line (1-based).
    Malformed {
        reason: String,
    },
    Duplicate,
}

/// Of a new block.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Placement {
    /// KODARE.md: Kodare's part first, the user's below.
    Top,
    /// CLAUDE.md, AGENTS.md: the user's file, Kodare's pointer at its end.
    Bottom,
}

/// Why [`install`] wrote nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// The block may hold what Kodare did not write.
    NotReplaceable(BlockState),
    /// A name outside `[a-z0-9-]+`, or a marker line in the body.
    InvalidBlock(String),
}

#[derive(Debug)]
struct Found<'t> {
    name: &'t str,
    version: u32,
    hash: &'t str,
    /// The byte range from the BEGIN line through the END line's own line break.
    whole: (usize, usize),
    body: (usize, usize),
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Name, version and hash.
fn parse_begin(line: &str) -> Option<(&str, u32, &str)> {
    let rest = line.strip_prefix(BEGIN)?.strip_suffix(CLOSE)?;
    let mut parts = rest.split(' ');
    let name = parts.next()?;
    let version = parts.next()?.strip_prefix("v=")?;
    let hash = parts.next()?.strip_prefix("sha256=")?;
    if parts.next().is_some()
        || !valid_name(name)
        || version.is_empty()
        || !version.bytes().all(|b| b.is_ascii_digit())
        || hash.len() != 64
        || !hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return None;
    }
    Some((name, version.parse().ok()?, hash))
}

fn parse_end(line: &str) -> Option<&str> {
    let name = line.strip_prefix(END)?.strip_suffix(CLOSE)?;
    valid_name(name).then_some(name)
}

/// (start, end without the line break, end with it), in bytes.
fn lines(text: &str) -> impl Iterator<Item = (usize, usize, usize)> + '_ {
    let mut pos = 0;
    std::iter::from_fn(move || {
        if pos >= text.len() {
            return None;
        }
        let start = pos;
        let (content_end, next) = match text[start..].find('\n') {
            Some(i) => (start + i, start + i + 1),
            None => (text.len(), text.len()),
        };
        pos = next;
        Some((start, content_end, next))
    })
}

/// `Err`: why the markers are broken.
fn parse(text: &str) -> Result<Vec<Found<'_>>, String> {
    let mut blocks = Vec::new();
    let mut open: Option<(&str, u32, &str, usize, usize)> = None;
    for (n, (start, content_end, next)) in lines(text).enumerate() {
        let line = text[start..content_end]
            .strip_suffix('\r')
            .unwrap_or(&text[start..content_end]);
        let lineno = n + 1;
        if line.starts_with(BEGIN.trim_end()) {
            let Some((name, version, hash)) = parse_begin(line) else {
                return Err(format!(
                    "line {lineno}: a KODARE:BEGIN marker that is not well-formed"
                ));
            };
            if let Some((outer, ..)) = open {
                return Err(format!(
                    "line {lineno}: block {name} begins inside block {outer}"
                ));
            }
            open = Some((name, version, hash, start, next));
        } else if line.starts_with(END.trim_end()) {
            let Some(name) = parse_end(line) else {
                return Err(format!(
                    "line {lineno}: a KODARE:END marker that is not well-formed"
                ));
            };
            match open.take() {
                Some((begun, version, hash, begin_start, body_start)) if begun == name => {
                    blocks.push(Found {
                        name,
                        version,
                        hash,
                        whole: (begin_start, next),
                        body: (body_start, start),
                    });
                }
                Some((begun, ..)) => {
                    return Err(format!(
                        "line {lineno}: block {begun} ends with the END of {name}"
                    ));
                }
                None => {
                    return Err(format!(
                        "line {lineno}: KODARE:END {name} without its BEGIN"
                    ))
                }
            }
        }
    }
    match open {
        Some((name, ..)) => Err(format!("block {name} has no KODARE:END")),
        None => Ok(blocks),
    }
}

/// CRLF when the first line break is one.
fn eol_of(text: &str) -> &'static str {
    match text.find('\n') {
        Some(i) if i > 0 && text.as_bytes()[i - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

/// Every line ends with `eol`.
fn written_body(body: &str, eol: &str) -> String {
    let mut out = String::with_capacity(body.len() + 8);
    for line in body.split_inclusive('\n') {
        let line = line.strip_suffix('\n').unwrap_or(line);
        out.push_str(line.strip_suffix('\r').unwrap_or(line));
        out.push_str(eol);
    }
    out
}

fn check(block: &Block) -> Result<(), Refused> {
    if !valid_name(block.name) {
        return Err(Refused::InvalidBlock(format!(
            "the block name {:?} is not [a-z0-9-]+",
            block.name
        )));
    }
    if block
        .body
        .lines()
        .any(|l| l.starts_with(BEGIN.trim_end()) || l.starts_with(END.trim_end()))
    {
        return Err(Refused::InvalidBlock(
            "the body holds a KODARE marker line".into(),
        ));
    }
    Ok(())
}

/// Or the state that says why there is not exactly one.
fn find<'t>(text: &'t str, name: &str) -> Result<Found<'t>, BlockState> {
    let blocks = parse(text).map_err(|reason| BlockState::Malformed { reason })?;
    let mut ours = blocks.into_iter().filter(|b| b.name == name);
    let found = ours.next().ok_or(BlockState::NotInstalled)?;
    match ours.next() {
        Some(_) => Err(BlockState::Duplicate),
        None => Ok(found),
    }
}

/// In block `name`'s body.
pub fn holds(text: &str, name: &str, needle: &str) -> bool {
    find(text, name).is_ok_and(|b| text[b.body.0..b.body.1].contains(needle))
}

/// For a block that may hold the user's text too: judged by its version alone. From version `since`
/// on, the last that changed the text, it is up to date when its body holds `needle`, which tells
/// that it was written for this project as it is now.
pub fn state_by_version(text: &str, block: &Block, since: u32, needle: &str) -> BlockState {
    let installed = match find(text, block.name) {
        Ok(found) => found.version,
        Err(state) => return state,
    };
    if installed > block.version {
        BlockState::Newer { installed }
    } else if installed >= since && holds(text, block.name, needle) {
        BlockState::UpToDate
    } else {
        BlockState::UpdateAvailable { installed }
    }
}

pub fn state(text: &str, block: &Block) -> BlockState {
    let found = match find(text, block.name) {
        Ok(found) => found,
        Err(state) => return state,
    };
    let body = &text[found.body.0..found.body.1];
    let installed = found.version;
    if sha256_hex(body.as_bytes()) != found.hash {
        return BlockState::UserModified { installed };
    }
    if installed > block.version {
        return BlockState::Newer { installed };
    }
    if installed == block.version && body == written_body(block.body, eol_of(text)) {
        BlockState::UpToDate
    } else {
        BlockState::UpdateAvailable { installed }
    }
}

/// BEGIN, body, END.
fn render(block: &Block, eol: &str) -> String {
    let body = written_body(block.body, eol);
    let hash = sha256_hex(body.as_bytes());
    format!(
        "{BEGIN}{} v={} sha256={hash}{CLOSE}{eol}{body}{END}{}{CLOSE}{eol}",
        block.name, block.version, block.name
    )
}

/// The file's new text. A new block goes at `placement`, set off by a blank line.
pub fn install(text: &str, block: &Block, placement: Placement) -> Result<String, Refused> {
    check(block)?;
    let state = state(text, block);
    match &state {
        BlockState::UpToDate => return Ok(text.to_owned()),
        BlockState::NotInstalled | BlockState::UpdateAvailable { .. } => {}
        _ => return Err(Refused::NotReplaceable(state)),
    }
    let eol = eol_of(text);
    let rendered = render(block, eol);
    if state == BlockState::NotInstalled {
        return Ok(match placement {
            _ if text.is_empty() => rendered,
            Placement::Top => format!("{rendered}{eol}{text}"),
            Placement::Bottom => {
                let sep = if text.ends_with("\n\n") || text.ends_with("\r\n\r\n") {
                    ""
                } else if text.ends_with('\n') {
                    eol
                } else {
                    // The file's last line has no break: end it, then a blank line.
                    if eol == "\r\n" {
                        "\r\n\r\n"
                    } else {
                        "\n\n"
                    }
                };
                format!("{text}{sep}{rendered}")
            }
        });
    }
    let found = find(text, block.name).expect("one block for every state but NotInstalled");
    // The END line keeps whether it had a line break.
    let had_break = text[..found.whole.1].ends_with('\n');
    let mut replacement = rendered;
    if !had_break {
        replacement.truncate(replacement.len() - eol.len());
    }
    Ok(format!(
        "{}{replacement}{}",
        &text[..found.whole.0],
        &text[found.whole.1..]
    ))
}

/// Of the file's text.
pub const PLAN_MAX_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockPlan {
    pub state: BlockState,
    /// Null when Kodare does not write the block.
    pub next: Option<String>,
}

/// Pure: the caller reads the file, shows the change and saves it with its backup.
pub fn plan(text: &str, block: &Block, placement: Placement) -> BlockPlan {
    BlockPlan {
        state: state(text, block),
        next: install(text, block, placement).ok(),
    }
}

#[tauri::command]
pub fn managed_block_plan(
    text: String,
    name: String,
    version: u32,
    body: String,
    placement: Placement,
) -> Result<BlockPlan, crate::error::AppError> {
    if text.len() > PLAN_MAX_BYTES || body.len() > PLAN_MAX_BYTES {
        return Err(crate::error::AppError::TooLarge(
            "the file is too large for a managed block (over 1 MiB)".into(),
        ));
    }
    Ok(plan(
        &text,
        &Block {
            name: &name,
            version,
            body: &body,
        },
        placement,
    ))
}
