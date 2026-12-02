//! Managed blocks in the user's Markdown files (ADR-0008, REQ-INT-03, AC-M8-01, AC-M8-02; TASK-000068, D-314):
//!
//! ```text
//! <!-- KODARE:BEGIN <name> v=<version> sha256=<hash of the body as written> -->
//! …body…
//! <!-- KODARE:END <name> -->
//! ```
//!
//! The body is every byte between the BEGIN line's line break and the start of the END line. This module only reads
//! and rewrites text: [`state`] says what a file holds for a block, [`install`] gives the file's new text with only the
//! block's bytes changed (everything outside it byte-identical, a second install byte-identical to the first). A
//! user-modified block, or one written by a newer Kodare, is rewritten only with the user's confirmation of a shown
//! preview (`confirmed`); a malformed file or a duplicate block never — the user fixes it by hand. Writing the result
//! (with the backup every save makes, REQ-DOC-25) and the preview are the callers' (KODARE.md, the CLAUDE.md block).
//!
//! Markers are whole lines at column 0 (a trailing `\r` allowed). Any line starting with `<!-- KODARE:BEGIN` or
//! `<!-- KODARE:END` that is not a well-formed marker makes the file malformed, as do an END without its BEGIN, a
//! BEGIN without its END and a BEGIN inside another block: then no block in the file is touched.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const BEGIN: &str = "<!-- KODARE:BEGIN ";
const END: &str = "<!-- KODARE:END ";
const CLOSE: &str = " -->";

/// The block Kodare wants in a file: its name, the template's version and the body it renders now.
#[derive(Debug, Clone, Copy)]
pub struct Block<'a> {
    /// `[a-z0-9-]+`, unique per file.
    pub name: &'a str,
    pub version: u32,
    /// Lines with `\n` breaks (written with the file's own breaks); no marker lines.
    pub body: &'a str,
}

/// What a file holds for one block (AC-M8-01).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BlockState {
    NotInstalled,
    /// The installed block is the wanted one, byte for byte.
    UpToDate,
    /// Kodare's own earlier text (its hash matches) at an older version, or the same version rendered differently
    /// (another AI-workspace path): updated without asking.
    UpdateAvailable {
        installed: u32,
    },
    /// The body was changed after Kodare wrote it (its hash differs from the recorded one).
    UserModified {
        installed: u32,
    },
    /// Written by a newer Kodare (a later version than this one knows).
    Newer {
        installed: u32,
    },
    /// Unbalanced, nested or broken markers; the reason names the line (1-based).
    Malformed {
        reason: String,
    },
    /// Two blocks of this name.
    Duplicate,
}

impl BlockState {
    /// Whether [`install`] may write without the user's confirmation of a preview.
    pub fn silent(&self) -> bool {
        matches!(
            self,
            BlockState::NotInstalled | BlockState::UpToDate | BlockState::UpdateAvailable { .. }
        )
    }
}

/// Where a new block goes when the file has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Placement {
    /// Before everything else (KODARE.md: Kodare's part first, the user's below).
    Top,
    /// After everything else (CLAUDE.md: the user's file, Kodare's pointer at its end).
    Bottom,
}

/// Why [`install`] wrote nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// The state needs the user's confirmation of a preview first (user-modified, newer).
    NeedsConfirmation(BlockState),
    /// Malformed or duplicate: never rewritten; the user fixes the file.
    Unfixable(BlockState),
    /// The block itself is not valid (a name outside `[a-z0-9-]+`, a marker line in the body).
    InvalidBlock(String),
}

/// One parsed block of any name.
#[derive(Debug)]
struct Found<'t> {
    name: &'t str,
    version: u32,
    hash: &'t str,
    /// Byte range of the BEGIN line through the END line's own line break (if any).
    whole: (usize, usize),
    /// Byte range of the body.
    body: (usize, usize),
}

fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A BEGIN line's name, version and hash, or None when it is not one.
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

/// The file's lines with their byte offsets: (start, end without the line break, end with it).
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

/// Every block in the file, or why its markers are broken.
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

/// The file's line break: CRLF when its first line break is one, else LF.
fn eol_of(text: &str) -> &'static str {
    match text.find('\n') {
        Some(i) if i > 0 && text.as_bytes()[i - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

/// The body as it is written into a file with `eol` breaks: every line ends with one.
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

/// What `text` holds for `block` (AC-M8-01).
pub fn state(text: &str, block: &Block) -> BlockState {
    let blocks = match parse(text) {
        Ok(b) => b,
        Err(reason) => return BlockState::Malformed { reason },
    };
    let mut ours = blocks.iter().filter(|b| b.name == block.name);
    let Some(found) = ours.next() else {
        return BlockState::NotInstalled;
    };
    if ours.next().is_some() {
        return BlockState::Duplicate;
    }
    let body = &text[found.body.0..found.body.1];
    let installed = found.version;
    if hex_sha256(body.as_bytes()) != found.hash {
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

/// The block's lines (BEGIN, body, END) with `eol` breaks.
fn render(block: &Block, eol: &str) -> String {
    let body = written_body(block.body, eol);
    let hash = hex_sha256(body.as_bytes());
    format!(
        "{BEGIN}{} v={} sha256={hash}{CLOSE}{eol}{body}{END}{}{CLOSE}{eol}",
        block.name, block.version, block.name
    )
}

/// The file's text with `block` installed or updated (AC-M8-02): only the block's bytes change; with no block yet it
/// goes at `placement`, set off by a blank line. `confirmed`: the user confirmed a preview of this change, which a
/// user-modified or newer block needs; a malformed file or a duplicate block is never rewritten.
pub fn install(
    text: &str,
    block: &Block,
    placement: Placement,
    confirmed: bool,
) -> Result<String, Refused> {
    check(block)?;
    let state = state(text, block);
    match &state {
        BlockState::Malformed { .. } | BlockState::Duplicate => {
            return Err(Refused::Unfixable(state))
        }
        BlockState::UserModified { .. } | BlockState::Newer { .. } if !confirmed => {
            return Err(Refused::NeedsConfirmation(state));
        }
        BlockState::UpToDate => return Ok(text.to_owned()),
        _ => {}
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
    let found = parse(text)
        .ok()
        .and_then(|blocks| blocks.into_iter().find(|b| b.name == block.name))
        .expect("a parsed block for every state but NotInstalled");
    // The END line keeps whether it had a line break (a block at the end of a file without a final break).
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

/// The largest file text [`managed_block_plan`] takes (KODARE.md and CLAUDE.md are small).
pub const PLAN_MAX_BYTES: usize = 1024 * 1024;

/// What installing a block into a text would do (the preview's input): the state, and the new text or why there is
/// none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockPlan {
    pub state: BlockState,
    /// The text after the install (equal to the text when up to date); null when refused.
    pub next: Option<String>,
    /// Why nothing would be written: the state needs the user's confirmation, or can never be fixed by Kodare.
    pub refused: Option<String>,
}

/// [`install`] as a plan for the frontend's preview (TASK-000069): pure, no file is read or written — the caller reads
/// the file (with its baseline), shows the change and saves it through the documents' save (with its backup).
pub fn plan(text: &str, block: &Block, placement: Placement, confirmed: bool) -> BlockPlan {
    let current = state(text, block);
    match install(text, block, placement, confirmed) {
        Ok(next) => BlockPlan {
            state: current,
            next: Some(next),
            refused: None,
        },
        Err(why) => BlockPlan {
            state: current,
            next: None,
            refused: Some(match why {
                Refused::NeedsConfirmation(_) => {
                    "Kodare's section was changed by hand or by a newer Kodare: \
                    look at the change and confirm it first"
                        .into()
                }
                Refused::Unfixable(BlockState::Duplicate) => {
                    "Kodare's section is in the file twice: remove one by hand".into()
                }
                Refused::Unfixable(BlockState::Malformed { reason }) => {
                    format!("Kodare's section markers are broken ({reason}): fix them by hand")
                }
                Refused::Unfixable(other) => format!("{other:?}"),
                Refused::InvalidBlock(why) => why,
            }),
        },
    }
}

/// `managed_block_plan`: the plan of installing block `name` (version, body) into `text` (TASK-000069).
#[tauri::command]
pub fn managed_block_plan(
    text: String,
    name: String,
    version: u32,
    body: String,
    placement: Placement,
    confirmed: bool,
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
        confirmed,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const B1: Block = Block {
        name: "claude-md",
        version: 1,
        body: "See KODARE.md.\nDecisions: workspace/decisions/\n",
    };
    const B2: Block = Block {
        name: "claude-md",
        version: 2,
        body: "See KODARE.md (v2).\n",
    };

    fn installed(text: &str, block: &Block) -> String {
        install(text, block, Placement::Bottom, false).unwrap()
    }

    #[test]
    fn states_not_installed_up_to_date_update_available() {
        assert_eq!(state("# Mine\n", &B1), BlockState::NotInstalled);
        let once = installed("# Mine\n", &B1);
        assert_eq!(state(&once, &B1), BlockState::UpToDate);
        assert_eq!(
            state(&once, &B2),
            BlockState::UpdateAvailable { installed: 1 }
        );
        // Same version, rendered differently (another AI-workspace path): an update, not the user's change.
        let other = Block {
            body: "See KODARE.md.\nDecisions: ../aiws/decisions/\n",
            ..B1
        };
        assert_eq!(
            state(&once, &other),
            BlockState::UpdateAvailable { installed: 1 }
        );
    }

    #[test]
    fn states_user_modified_and_newer() {
        let once = installed("# Mine\n", &B1);
        let edited = once.replace("See KODARE.md.", "See KODARE.md, please.");
        assert_eq!(
            state(&edited, &B1),
            BlockState::UserModified { installed: 1 }
        );
        let v2 = installed("# Mine\n", &B2);
        assert_eq!(state(&v2, &B1), BlockState::Newer { installed: 2 });
    }

    #[test]
    fn states_malformed_and_duplicate() {
        let once = installed("", &B1);
        let begin = once.lines().next().unwrap();
        let end = once.lines().last().unwrap();
        let cases = [
            format!("{begin}\nbody\n"),                      // BEGIN without END
            format!("x\n{end}\n"),                           // END without BEGIN
            format!("{begin}\n{begin}\n{end}\n{end}\n"),     // nested
            format!("{begin}\n<!-- KODARE:END other -->\n"), // the END of another block
            "<!-- KODARE:BEGIN claude-md v=1 sha256=xyz -->\n<!-- KODARE:END claude-md -->\n"
                .into(), // broken
            "<!-- KODARE:END Claude -->\n".into(),           // a bad name
        ];
        for text in cases {
            assert!(
                matches!(state(&text, &B1), BlockState::Malformed { .. }),
                "{text:?}"
            );
            assert!(matches!(
                install(&text, &B1, Placement::Bottom, true),
                Err(Refused::Unfixable(_))
            ));
        }
        let twice = format!("{once}\n{once}");
        assert_eq!(state(&twice, &B1), BlockState::Duplicate);
        assert_eq!(
            install(&twice, &B1, Placement::Bottom, true),
            Err(Refused::Unfixable(BlockState::Duplicate))
        );
        // Malformed names the line.
        assert_eq!(
            state(&format!("a\n{end}\n"), &B1),
            BlockState::Malformed {
                reason: "line 2: KODARE:END claude-md without its BEGIN".into()
            }
        );
    }

    #[test]
    fn install_changes_only_the_block_and_is_idempotent() {
        let before = "# My rules\n\nKeep it short.\n";
        let once = installed(before, &B1);
        assert!(once.starts_with(before));
        assert_eq!(
            installed(&once, &B1),
            once,
            "a second install is byte-identical"
        );
        // An update keeps everything around the block byte for byte.
        let around = format!("top\r\n{once}tail without break");
        let updated = install(&around, &B2, Placement::Bottom, false).unwrap();
        let (b, e) = {
            let f = parse(&updated).unwrap();
            (f[0].whole.0, f[0].whole.1)
        };
        assert_eq!(&updated[..b], "top\r\n# My rules\n\nKeep it short.\n\n");
        assert_eq!(&updated[e..], "tail without break");
        // The file's first break is CRLF: the block is written with CRLF breaks, and is then up to date.
        assert_eq!(state(&updated, &B2), BlockState::UpToDate);
    }

    #[test]
    fn placement_line_breaks_and_crlf() {
        assert_eq!(installed("", &B1), render(&B1, "\n"));
        let top = install("# Mine\n", &B1, Placement::Top, false).unwrap();
        assert!(top.starts_with("<!-- KODARE:BEGIN claude-md v=1 sha256="));
        assert!(top.ends_with("<!-- KODARE:END claude-md -->\n\n# Mine\n"));
        assert!(installed("no break", &B1).starts_with("no break\n\n<!-- KODARE:BEGIN"));
        assert!(installed("one\n\n", &B1).starts_with("one\n\n<!-- KODARE:BEGIN"));
        let crlf = installed("a\r\nb\r\n", &B1);
        assert!(crlf.starts_with("a\r\nb\r\n\r\n<!-- KODARE:BEGIN"));
        assert!(
            !crlf.replace("\r\n", "").contains('\n'),
            "every break is CRLF: {crlf:?}"
        );
        assert_eq!(state(&crlf, &B1), BlockState::UpToDate);
        assert_eq!(installed(&crlf, &B1), crlf);
    }

    #[test]
    fn a_block_at_the_end_without_a_final_break_keeps_it_so() {
        let once = installed("x\n", &B1);
        let trimmed = once.strip_suffix('\n').unwrap();
        assert_eq!(state(trimmed, &B1), BlockState::UpToDate);
        let updated = install(trimmed, &B2, Placement::Bottom, false).unwrap();
        assert!(updated.ends_with("<!-- KODARE:END claude-md -->"));
    }

    #[test]
    fn user_modified_and_newer_need_confirmation() {
        let once = installed("# Mine\n", &B1);
        let edited = once.replace("See KODARE.md.", "Mine now.");
        assert_eq!(
            install(&edited, &B2, Placement::Bottom, false),
            Err(Refused::NeedsConfirmation(BlockState::UserModified {
                installed: 1
            }))
        );
        let confirmed = install(&edited, &B2, Placement::Bottom, true).unwrap();
        assert_eq!(confirmed, installed("# Mine\n", &B2));
        let v2 = installed("# Mine\n", &B2);
        assert!(matches!(
            install(&v2, &B1, Placement::Bottom, false),
            Err(Refused::NeedsConfirmation(_))
        ));
        assert!(!BlockState::UserModified { installed: 1 }.silent());
        assert!(BlockState::UpdateAvailable { installed: 1 }.silent());
    }

    #[test]
    fn other_blocks_and_marker_like_text_are_left_alone() {
        let other = Block {
            name: "kodare-md",
            version: 3,
            body: "Other.\n",
        };
        let both = installed(&installed("# Mine\n", &other), &B1);
        assert_eq!(state(&both, &other), BlockState::UpToDate);
        assert_eq!(state(&both, &B1), BlockState::UpToDate);
        let updated = install(&both, &B2, Placement::Bottom, false).unwrap();
        assert_eq!(state(&updated, &other), BlockState::UpToDate);
        // Indented or quoted marker text is not a marker.
        let quoted = "> <!-- KODARE:END claude-md -->\n    <!-- KODARE:BEGIN x v=1 sha256=0 -->\n";
        assert_eq!(state(quoted, &B1), BlockState::NotInstalled);
    }

    #[test]
    fn invalid_blocks_are_refused() {
        let bad_name = Block {
            name: "Claude MD",
            ..B1
        };
        assert!(matches!(
            install("", &bad_name, Placement::Bottom, false),
            Err(Refused::InvalidBlock(_))
        ));
        let marker_body = Block {
            body: "<!-- KODARE:END claude-md -->\n",
            ..B1
        };
        assert!(matches!(
            install("", &marker_body, Placement::Bottom, false),
            Err(Refused::InvalidBlock(_))
        ));
    }

    #[test]
    fn a_body_without_a_final_break_is_written_with_one() {
        let b = Block {
            body: "one line",
            ..B1
        };
        let text = installed("", &b);
        assert!(text.contains("-->\none line\n<!-- KODARE:END"));
        assert_eq!(state(&text, &b), BlockState::UpToDate);
    }
}
