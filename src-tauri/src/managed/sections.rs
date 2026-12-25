//! Kodare's sections in KODARE.md and in the file that points an agent to it. Kodare adds one where
//! there is none.
//! - KODARE.md's is updated by an instruction for the agent, and judged by the version in its BEGIN
//!   line.
//! - CLAUDE.md's and AGENTS.md's are replaced by Kodare while the hash in their BEGIN line says that
//!   nobody changed them, else updated as KODARE.md's.
//!
//! A section with the user's text in it keeps a hash that never matches again: one whose text has
//! not changed since its version is up to date.

use std::path::Path;

use super::block::{self, Block, BlockPlan, BlockState, Placement};
use super::init_prompt::RenderedPrompt;
use super::update::{self, fenced, folder, Text, Update};
use crate::aiws::AiwsStatus;
use crate::error::{AppError, AppResult};
use kodare_core::agent::{self, AgentId};
use kodare_core::aiws::resolve::KODARE_LAYOUT_VALUE;

/// A file with a section of Kodare's.
pub struct Section {
    block: &'static str,
    /// Names the file in the instruction's own file name.
    name: &'static str,
    /// In the Kodare layout, and else.
    paths: [&'static str; 2],
    placement: Placement,
    /// Kodare replaces one that nobody changed.
    replaced: bool,
    /// A line in the text that names the version, as the instruction tells of it.
    version_line: &'static str,
    pub text: Text,
}

pub const KODARE_MD: Section = Section {
    block: "kodare-md",
    name: "kodare-md",
    paths: [".kodare/KODARE.md", "KODARE.md"],
    placement: Placement::Top,
    replaced: false,
    version_line: "- The section's line that starts with `Compatibility: KODARE.md` reads \
                   `Compatibility: KODARE.md v{{version}}.`\n",
    text: Text {
        template: include_str!("../../templates/kodare-md.md"),
        changes: include_str!("../../templates/kodare-md-changes.json"),
    },
};

pub const CLAUDE_MD: Section = Section {
    block: "kodare",
    name: "claude-md",
    paths: [agent::CLAUDE_MD.in_layout, agent::CLAUDE_MD.name],
    placement: Placement::Bottom,
    replaced: true,
    version_line: "",
    text: Text {
        template: include_str!("../../templates/claude-md.md"),
        changes: include_str!("../../templates/claude-md-changes.json"),
    },
};

/// Not every agent that reads AGENTS.md follows an import in it: the text asks to read KODARE.md. The
/// block has a name of its own, as one of the two files may be a link to the other.
pub const AGENTS_MD: Section = Section {
    block: "agents-md",
    name: "agents-md",
    paths: [agent::AGENTS_MD.in_layout, agent::AGENTS_MD.name],
    placement: Placement::Bottom,
    replaced: true,
    version_line: "",
    text: Text {
        template: include_str!("../../templates/agents-md.md"),
        changes: include_str!("../../templates/agents-md-changes.json"),
    },
};

/// In the file `agent` reads; refused for one without.
pub fn of(agent: AgentId) -> AppResult<&'static Section> {
    let file = agent.instructions();
    [&CLAUDE_MD, &AGENTS_MD]
        .into_iter()
        .find(|s| file.is_some_and(|f| s.paths == [f.in_layout, f.name]))
        .ok_or_else(|| {
            AppError::Invalid(format!("Kodare knows no file that {} reads", agent.name()))
        })
}

/// What a section that follows the AI workspace holds.
fn names(status: &AiwsStatus) -> String {
    format!("`{}/", folder(status))
}

impl Section {
    /// What `text` holds, and the text after what Kodare writes itself: a section added, or one
    /// that nobody changed replaced.
    pub fn plan(&self, text: &str, status: &AiwsStatus) -> BlockPlan {
        let block = Block {
            name: self.block,
            version: self.text.version(),
            body: &self.text.fill(self.text.template, status),
        };
        let plan = block::plan(text, &block, self.placement);
        let changed = matches!(plan.state, BlockState::UserModified { .. });
        if plan.state == BlockState::NotInstalled || (self.replaced && !changed) {
            return plan;
        }
        let since = self.text.text_version();
        let state = match block::state_by_version(text, &block, since, &names(status)) {
            BlockState::UpdateAvailable { installed } if self.replaced => {
                BlockState::UserModified { installed }
            }
            state => state,
        };
        BlockPlan { state, next: None }
    }

    /// The instruction that brings `text`'s section to the current version, written into the
    /// project's `.kodare/prompts/`. Refused where there is no section to change.
    pub fn render_update(
        &self,
        root: &Path,
        status: &AiwsStatus,
        text: &str,
    ) -> AppResult<RenderedPrompt> {
        let block = self.block;
        let new = self.text.version();
        let path = self.paths[usize::from(folder(status) != KODARE_LAYOUT_VALUE)];
        let (installed, marker) = match self.plan(text, status).state {
            BlockState::UpdateAvailable { installed }
            | BlockState::UserModified { installed }
            | BlockState::Newer { installed } => (
                installed,
                if installed == new {
                    "The marker lines stay as they are, `sha256=` too: do not compute a new one."
                        .into()
                } else {
                    format!(
                        "In the line that starts with `<!-- KODARE:BEGIN {block}`, change `v={installed}` to \
                         `v={new}`. Leave the rest of that line as it is, `sha256=` too: do not compute a new one."
                    )
                },
            ),
            BlockState::Malformed { .. } | BlockState::Duplicate => {
                let own = self.plan("", status).next.unwrap_or_default();
                let marker = |line: Option<&str>| line.unwrap_or_default().to_owned();
                (
                    0,
                    format!(
                        "The section's own marker lines are broken or there twice. Make it one section, with what the \
                         user changed in either, that begins with the first of these lines and ends with the second, \
                         each alone on its line, exactly so, and once in the file:\n\n{}",
                        fenced(&format!(
                            "{}\n{}",
                            marker(own.lines().next()),
                            marker(own.lines().last())
                        ))
                    ),
                )
            }
            _ => {
                return Err(AppError::Invalid(format!(
                    "{path} has no section to update"
                )))
            }
        };
        update::render(
            root,
            status,
            Update {
                text: self.text,
                name: self.name,
                what: format!("Kodare's section in `{path}`"),
                part: "section",
                about: format!(
                    "Kodare's section is what stands between the lines that start with `<!-- KODARE:BEGIN {block}` \
                     and `<!-- KODARE:END {block}`."
                ),
                installed,
                follows: block::holds(text, block, &names(status)),
                record: format!(
                    "Kodare takes the section as updated when it finds v{new} in the BEGIN line, whatever else the \
                     section holds.\n\n{}- {marker}",
                    self.text.fill(self.version_line, status)
                ),
            },
        )
    }
}

fn project(
    registry: &crate::project::registry::Registry,
    id: &str,
    text: &str,
) -> AppResult<(std::path::PathBuf, AiwsStatus)> {
    if text.len() > block::PLAN_MAX_BYTES {
        return Err(AppError::TooLarge("the file is over 1 MiB".into()));
    }
    let at = registry.at(id)?;
    let status = crate::aiws::resolve_at(&at);
    Ok((at.root, status))
}

/// `text` is KODARE.md's. No file is read or written.
#[tauri::command(async)]
pub fn kodare_md_plan(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    text: String,
) -> AppResult<BlockPlan> {
    let (_, status) = project(&registry, &id, &text)?;
    Ok(KODARE_MD.plan(&text, &status))
}

/// `text` is KODARE.md's.
#[tauri::command(async)]
pub fn kodare_md_update_render(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    text: String,
) -> AppResult<RenderedPrompt> {
    let (root, status) = project(&registry, &id, &text)?;
    KODARE_MD.render_update(&root, &status, &text)
}

/// `text` is that of the file `agent` reads. No file is read or written.
#[tauri::command(async)]
pub fn agent_md_plan(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    agent: AgentId,
    text: String,
) -> AppResult<BlockPlan> {
    let (_, status) = project(&registry, &id, &text)?;
    Ok(of(agent)?.plan(&text, &status))
}

/// `text` is as for [`agent_md_plan`].
#[tauri::command(async)]
pub fn agent_md_update_render(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    agent: AgentId,
    text: String,
) -> AppResult<RenderedPrompt> {
    let (root, status) = project(&registry, &id, &text)?;
    of(agent)?.render_update(&root, &status, &text)
}
