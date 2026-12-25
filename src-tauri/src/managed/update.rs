//! Updates of Kodare's texts in files that may hold the user's own text too: an instruction for
//! Claude Code, what to add, change and remove, never a replacement by Kodare.
//! - Every change of a text adds an entry to its change list, `templates/<name>-changes.json`; the
//!   last entry is the current version.
//! - The instruction is made of the bundled text and the project's checked values; of the file it
//!   names only its path and the version.

use std::path::Path;

use serde::Deserialize;

use super::init_prompt::{self, RenderedPrompt};
use crate::aiws::AiwsStatus;
use crate::error::AppResult;
use kodare_core::aiws::resolve::KODARE_LAYOUT_VALUE;
use kodare_core::fs::guard::Access;

const INSTRUCTION: &str = include_str!("../../templates/prompts/managed-update.md");

/// What one version changed in a text.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    version: u32,
    /// The text was written anew: an update across this version is given the whole text, and these
    /// parts that went.
    #[serde(default)]
    rewritten: Vec<String>,
    #[serde(default)]
    changes: Vec<Change>,
}

/// Its texts are as in the template, placeholders included.
#[derive(Debug, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Change {
    Added {
        /// Where, in words.
        at: String,
        added: String,
    },
    Changed {
        from: String,
        to: String,
    },
    Removed {
        removed: String,
    },
}

/// A bundled text and its change list (JSON).
#[derive(Debug, Clone, Copy)]
pub struct Text {
    pub template: &'static str,
    pub changes: &'static str,
}

/// Never relative when it is outside the project, where it would be resolved from wherever the file
/// is read.
pub fn folder(status: &AiwsStatus) -> String {
    let dir = if status.inside_root {
        status.wire_path.as_ref()
    } else {
        status.home_path.as_ref()
    };
    let dir = dir.unwrap_or(&status.path).trim_end_matches('/');
    if dir.is_empty() { "workspace" } else { dir }.to_owned()
}

/// `text` with `{{#name}}…{{/name}}` kept only where `holds`, `{{^name}}…{{/name}}` only where not.
fn only_where(text: &str, name: &str, holds: bool) -> String {
    let (yes, no) = (format!("{{{{#{name}}}}}"), format!("{{{{^{name}}}}}"));
    let end = format!("{{{{/{name}}}}}");
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, kept, after)) = [(&yes, holds), (&no, !holds)]
        .into_iter()
        .filter_map(|(open, kept)| Some((rest.find(open.as_str())?, kept)))
        .min()
        .and_then(|(at, kept)| {
            let (inner, after) = rest[at + yes.len()..].split_once(&end)?;
            Some((&rest[..at], if kept { inner } else { "" }, after))
        })
    {
        out.push_str(before);
        out.push_str(kept);
        rest = after;
    }
    out + rest
}

/// Between fences, to be read literally.
pub fn fenced(text: &str) -> String {
    format!("~~~~markdown\n{}\n~~~~", text.trim_end())
}

impl Text {
    fn releases(&self) -> Vec<Release> {
        serde_json::from_str(self.changes).expect("a bundled change list")
    }

    pub fn version(&self) -> u32 {
        self.releases().last().map_or(1, |r| r.version)
    }

    /// The last version that changed the text.
    pub fn text_version(&self) -> u32 {
        let changed = |r: &&Release| !(r.rewritten.is_empty() && r.changes.is_empty());
        self.releases()
            .iter()
            .rfind(changed)
            .map_or(1, |r| r.version)
    }

    /// `text`: the template or a piece of it.
    pub fn fill(&self, text: &str, status: &AiwsStatus) -> String {
        let folder = folder(status);
        let text = only_where(text, "layout", folder == KODARE_LAYOUT_VALUE);
        let text = only_where(&text, "outside", !status.inside_root);
        let values = [("aiws", folder), ("version", self.version().to_string())];
        init_prompt::render(&text, &values).0
    }

    /// Since `installed` (0: not known): each one listed, or the whole text where a list would not
    /// do.
    fn changes_since(
        &self,
        installed: u32,
        follows: bool,
        part: &str,
        status: &AiwsStatus,
    ) -> String {
        let fill = |t: &str| fenced(&self.fill(t, status));
        let releases = self.releases();
        let since = || releases.iter().filter(|r| r.version > installed);
        let gone: Vec<&str> = since()
            .flat_map(|r| r.rewritten.iter().map(String::as_str))
            .collect();
        if follows && gone.is_empty() && installed <= self.version() {
            let listed: Vec<String> = since()
                .flat_map(|r| r.changes.iter().map(move |c| (r.version, c)))
                .map(|(v, change)| {
                    let change = match change {
                        Change::Added { at, added } => format!("Add {at}:\n\n{}", fill(added)),
                        Change::Changed { from, to } => {
                            format!("Change\n\n{}\n\nto\n\n{}", fill(from), fill(to))
                        }
                        Change::Removed { removed } => format!("Remove\n\n{}", fill(removed)),
                    };
                    format!("### In v{v}\n\n{change}")
                })
                .collect();
            return listed.join("\n\n");
        }
        let gone = if gone.is_empty() {
            String::new()
        } else {
            format!(
                "\n  Parts of earlier versions that went, where they are still there:\n  - {}",
                gone.join("\n  - ")
            )
        };
        let folder = if follows {
            String::new()
        } else {
            format!(
                "- The AI workspace is `{}`: every path that names another folder for it follows this text.\n",
                folder(status)
            )
        };
        format!(
            "Single changes cannot be listed for this {part}: its text was written anew since, its version is not \
             known, or the AI workspace is another folder now. This is Kodare's whole text for this project:\n\n{}\n\n\
             Make the {part} say this, by edits in place:\n\n\
             - Add what is missing. Where the {part} says the same in Kodare's earlier words, use these words.\n\
             {folder}\
             - Remove what Kodare wrote earlier and this text no longer has.{gone}\n\
             - What is in neither is the user's: keep it. When the file is in Git, its history shows who wrote what; what \
             you cannot tell, keep, and ask with a decision.",
            fill(self.template)
        )
    }
}

pub struct Update<'a> {
    pub text: Text,
    /// Names the instruction: `.kodare/prompts/<name>-update.md`.
    pub name: &'a str,
    /// With the file's path as Claude Code sees it from the project folder.
    pub what: String,
    /// What of the file is Kodare's: "section" or "file".
    pub part: &'a str,
    /// Where that is.
    pub about: String,
    /// 0 when it is not known.
    pub installed: u32,
    /// The text there names the AI workspace the project uses now.
    pub follows: bool,
    /// How the new version is recorded.
    pub record: String,
}

/// Into the project's `.kodare/prompts/`. Refused as [`init_prompt::render_at`] refuses.
pub fn render(root: &Path, status: &AiwsStatus, update: Update) -> AppResult<RenderedPrompt> {
    status.usable(Access::Write)?;
    let Update {
        text, installed, ..
    } = update;
    let new = text.version();
    let versions = if installed == 0 || installed == new {
        format!("to v{new}")
    } else {
        format!("from v{installed} to v{new}")
    };
    let mut values = init_prompt::places(root, status)?;
    values.extend([
        ("versions", versions),
        (
            "changes",
            text.changes_since(installed, update.follows, update.part, status),
        ),
        ("what", update.what),
        ("about", update.about),
        ("record", update.record),
    ]);
    let (out, unknown) = init_prompt::render(INSTRUCTION, &values);
    let file = format!("{}-update.md", update.name);
    init_prompt::write_rendered_as(root, &file, out.as_bytes())?;
    Ok(RenderedPrompt {
        path: format!(".kodare/{}/{file}", init_prompt::PROMPTS_DIR),
        version: new,
        unknown,
    })
}
