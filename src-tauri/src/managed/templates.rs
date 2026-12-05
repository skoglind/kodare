//! Create-only, versioned templates (ADR-0008, REQ-AIW-09, REQ-WLOG-02, T-M5-05): the text Kodare owns in the AI
//! workspace, embedded in the binary from `src-tauri/templates/` (D-121).
//!
//! - A template is created only where nothing is: creation is exclusive (`O_CREAT | O_EXCL`, plus `O_NOFOLLOW`),
//!   which also refuses a link in the name's place (a dangling one included), so an existing file — the user's or an
//!   agent's — is never touched, not even when the bundled version is newer. A newer version is only reported.
//! - A [`Kind::Stamped`] template's first line names it and its version (`<!-- Kodare template <name> v<n>. … -->`
//!   in Markdown, `{"$comment": "Kodare template <name> v<n>. …",` in a JSON Schema, [`parse_stamp`], D-172); a file
//!   with that stamp and an older version is reported as having a newer one available. A
//!   [`Kind::Seed`] (the worklog) is a starting point that is meant to change: whatever file is at its path is kept
//!   as it is and counts as existing.
//! - [`DIRECTORIES`] and [`TEMPLATES`] are what "Initialize structure" creates (D-120): the folder layout of Kodare's
//!   own `workspace/` (D-006) and templates only where Kodare owns the text, including the decision protocol's
//!   `decisions/` with its README and the four JSON Schemas (T-M6-01, REQ-DEC-12), and `tasks/` with its README
//!   (T-TASK-b).

use std::io::{ErrorKind, Read, Write};
use std::path::Path;

use kodare_core::platform::os::OpenOptionsExt;
use kodare_core::platform::sys::{self, AsFd};

use crate::error::{AppError, AppResult};
use crate::fs::beneath::{self, Parent};
use crate::fs::guard::{resolve_new, shown};

/// How an existing file at a template's path is judged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Kodare's own text, with a version stamp on its first line.
    Stamped,
    /// A starting point meant to be changed (the worklog); no stamp.
    Seed,
}

/// One bundled template.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Template {
    /// The name in the stamp.
    pub name: &'static str,
    /// The path relative to the AI workspace, `/`-separated.
    pub path: &'static str,
    /// The bundled version (the stamp's, for [`Kind::Stamped`]).
    pub version: u32,
    pub kind: Kind,
    pub content: &'static str,
}

/// The methodology README of the AI workspace (v2: the `decisions/` row and `kodare-decision`, T-INV-20).
pub const AIWS_README: Template = Template {
    name: "aiws-README",
    path: "README.md",
    version: 2,
    kind: Kind::Stamped,
    content: include_str!("../../templates/aiws-README.md"),
};

/// The worklog's README, a generic convention for the log (REQ-WLOG-02; v3 rewritten generically, D-132 Q4; v4 names
/// the decision protocol, T-INV-20).
pub const WORKLOG_README: Template = Template {
    name: "worklog-README",
    path: "worklog/README.md",
    version: 4,
    kind: Kind::Stamped,
    content: include_str!("../../templates/worklog-README.md"),
};

/// A new, empty worklog (REQ-WLOG-02).
pub const WORKLOG_SEED: Template = Template {
    name: "worklog-seed",
    path: "worklog/worklog.md",
    version: 1,
    kind: Kind::Seed,
    content: "# Worklog\n\n## Current state\n\n- Nothing recorded yet.\n",
};

/// The decision protocol for agents (`project/decision-protocol.md` rendered for Claude, T-DEC-04, AC-M6-12; v2: answer
/// provenance in the CLI and two machines, T-INV-49; v3: `used` and the archive, T-INV-50; v4: Kodare's line when an
/// answer is saved and `wait`, T-DEC-07).
pub const DECISIONS_README: Template = Template {
    name: "decisions-README",
    path: "decisions/README.md",
    version: 4,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions-README.md"),
};

/// The JSON Schema of `DEC-NNNNNN.decision.yaml` (T-M6-01; `$id` `https://kodare.app/schema/decision/v1`).
pub const DECISION_SCHEMA: Template = Template {
    name: "decision-schema",
    path: "decisions/schema/decision.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/decision.schema.json"),
};

/// The JSON Schema of the answer files.
pub const ANSWER_SCHEMA: Template = Template {
    name: "answer-schema",
    path: "decisions/schema/answer.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/answer.schema.json"),
};

/// The JSON Schema of `DEC-NNNNNN.closed.yaml`.
pub const CLOSED_SCHEMA: Template = Template {
    name: "closed-schema",
    path: "decisions/schema/closed.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/closed.schema.json"),
};

/// The JSON Schema of `DEC-NNNNNN.proposed.yaml`.
pub const PROPOSED_SCHEMA: Template = Template {
    name: "proposed-schema",
    path: "decisions/schema/proposed.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/proposed.schema.json"),
};

/// The JSON Schema of `DEC-NNNNNN.used.yaml` (T-INV-50).
pub const USED_SCHEMA: Template = Template {
    name: "used-schema",
    path: "decisions/schema/used.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/used.schema.json"),
};

/// The task protocol for agents (T-TASK-b, D-200): the rules of `tasks/` and the `kodare-task` command (v2: the task
/// in progress first, notes, the options and how the folder is found, T-TASK-f; v3: the archive, deleting and
/// `deleted.yaml`, TASK-000050; v4: `init`, TASK-000073). Created by "Initialize structure", and where `tasks/`
/// exists without it ([`crate::tasks::ensure_readme`]).
pub const TASKS_README: Template = Template {
    name: "tasks-README",
    path: "tasks/README.md",
    version: 4,
    kind: Kind::Stamped,
    content: include_str!("../../templates/tasks-README.md"),
};

/// Every bundled template, in the order they are created.
pub const TEMPLATES: &[Template] = &[
    AIWS_README,
    WORKLOG_README,
    WORKLOG_SEED,
    DECISIONS_README,
    DECISION_SCHEMA,
    ANSWER_SCHEMA,
    CLOSED_SCHEMA,
    PROPOSED_SCHEMA,
    USED_SCHEMA,
    TASKS_README,
];

/// The Kodare layout's `INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_KODARE: Template = Template {
    name: "index-kodare",
    path: "INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/INDEX.md"),
};

/// The Kodare layout's `workspace/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_WORKSPACE: Template = Template {
    name: "index-workspace",
    path: "workspace/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/workspace/INDEX.md"),
};

/// The Kodare layout's `decisions/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_DECISIONS: Template = Template {
    name: "index-decisions",
    path: "decisions/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/decisions/INDEX.md"),
};

/// The Kodare layout's `tasks/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_TASKS: Template = Template {
    name: "index-tasks",
    path: "tasks/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/tasks/INDEX.md"),
};

/// The Kodare layout's `memory/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_MEMORY: Template = Template {
    name: "index-memory",
    path: "memory/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/memory/INDEX.md"),
};

/// The Kodare layout's `documentation/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_DOCUMENTATION: Template = Template {
    name: "index-documentation",
    path: "documentation/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/documentation/INDEX.md"),
};

/// The Kodare layout's `worklog/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_WORKLOG: Template = Template {
    name: "index-worklog",
    path: "worklog/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/worklog/INDEX.md"),
};

/// The Kodare layout's `changelog/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_CHANGELOG: Template = Template {
    name: "index-changelog",
    path: "changelog/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/changelog/INDEX.md"),
};

/// The Kodare layout's `worktrees/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_WORKTREES: Template = Template {
    name: "index-worktrees",
    path: "worktrees/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/worktrees/INDEX.md"),
};

/// The Kodare layout's `build/INDEX.md` (TASK-000079): what the folder holds, AI-only, read before its files.
pub const INDEX_BUILD: Template = Template {
    name: "index-build",
    path: "build/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/build/INDEX.md"),
};

/// What "Initialize structure" creates in the Kodare layout (`.kodare/` is the AI workspace, TASK-000078/79): an
/// `INDEX.md` in every folder, the protocols of `decisions/`, `tasks/` and `worklog/` as in [`TEMPLATES`]; no
/// methodology README (`KODARE.md` is the method, TASK-000080).
pub const LAYOUT_TEMPLATES: &[Template] = &[
    INDEX_KODARE,
    INDEX_WORKSPACE,
    INDEX_DECISIONS,
    INDEX_TASKS,
    INDEX_MEMORY,
    INDEX_DOCUMENTATION,
    INDEX_WORKLOG,
    INDEX_CHANGELOG,
    INDEX_WORKTREES,
    INDEX_BUILD,
    WORKLOG_README,
    WORKLOG_SEED,
    DECISIONS_README,
    DECISION_SCHEMA,
    ANSWER_SCHEMA,
    CLOSED_SCHEMA,
    PROPOSED_SCHEMA,
    USED_SCHEMA,
    TASKS_README,
];

/// The folders "Initialize structure" creates in the Kodare layout, parents first: the documents of the layout
/// before under `workspace/`, and the layout's own folders (TASK-000077).
pub const LAYOUT_DIRECTORIES: &[&str] = &[
    "workspace",
    "workspace/project",
    "workspace/project/adr",
    "workspace/requirements",
    "workspace/requirements/acceptance-criteria",
    "workspace/requirements/sources",
    "workspace/planning",
    "workspace/planning/tasks",
    "workspace/quality",
    "workspace/quality/findings",
    "decisions",
    "decisions/schema",
    "tasks",
    "memory",
    "documentation",
    "worklog",
    "changelog",
    "worktrees",
    "build",
];

/// The folders and templates "Initialize structure" creates: [`LAYOUT_DIRECTORIES`] / [`LAYOUT_TEMPLATES`] in the
/// Kodare layout, else [`DIRECTORIES`] / [`TEMPLATES`].
pub fn set_for(layout: bool) -> (&'static [&'static str], &'static [Template]) {
    if layout {
        (LAYOUT_DIRECTORIES, LAYOUT_TEMPLATES)
    } else {
        (DIRECTORIES, TEMPLATES)
    }
}

/// The folders "Initialize structure" creates, relative to the AI workspace, parents first (D-120).
pub const DIRECTORIES: &[&str] = &[
    "project",
    "project/adr",
    "requirements",
    "requirements/acceptance-criteria",
    "requirements/sources",
    "planning",
    "planning/tasks",
    "quality",
    "quality/findings",
    "worklog",
    "changelog",
    "decisions",
    "decisions/schema",
    "tasks",
];

/// The largest existing file compared with a template; a larger one is the user's.
pub const MAX_COMPARED_BYTES: u64 = 1024 * 1024;

/// A template's version stamp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stamp {
    pub name: String,
    pub version: u32,
}

/// How a stamp line starts: in Markdown, and in JSON (the first key of the object, D-172).
const STAMP_PREFIXES: [&str; 2] = ["<!-- Kodare template ", "{\"$comment\": \"Kodare template "];

/// The stamp on the first line of `content`: `<!-- Kodare template <name> v<n>.` or
/// `{"$comment": "Kodare template <name> v<n>.` (the rest of the line is free). None when there is none or it is
/// malformed.
pub fn parse_stamp(content: &[u8]) -> Option<Stamp> {
    let line = content.split(|&b| b == b'\n').next()?;
    let line = std::str::from_utf8(line).ok()?;
    let rest = STAMP_PREFIXES.iter().find_map(|p| line.strip_prefix(p))?;
    let (name, rest) = rest.split_once(' ')?;
    let valid_name = !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    let digits = rest.strip_prefix('v')?;
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    if !valid_name || end == 0 || !digits[end..].starts_with('.') {
        return None;
    }
    Some(Stamp {
        name: name.to_owned(),
        version: digits[..end].parse().ok()?,
    })
}

/// What an existing file at a template's path is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Found {
    /// Identical to the template, or any file at a [`Kind::Seed`]'s path.
    Existing,
    /// This template with an older stamp: a newer version is bundled.
    Older { on_disk: u32 },
    /// Anything else: the user's.
    UserFile,
}

impl Template {
    /// The template's path relative to the AI workspace.
    pub fn rel(&self) -> &'static Path {
        Path::new(self.path)
    }

    /// How the existing file with `bytes` relates to this template.
    pub fn judge(&self, bytes: &[u8]) -> Found {
        if self.kind == Kind::Seed || bytes == self.content.as_bytes() {
            return Found::Existing;
        }
        match parse_stamp(bytes) {
            Some(s) if s.name == self.name && s.version < self.version => {
                Found::Older { on_disk: s.version }
            }
            _ => Found::UserFile,
        }
    }
}

/// Reads the regular file `path` for [`Template::judge`], not following a link; None when it is larger than
/// [`MAX_COMPARED_BYTES`].
pub fn read_for_compare(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(sys::O_NOFOLLOW | sys::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::new(
            ErrorKind::InvalidData,
            "it is not a regular file",
        ));
    }
    let mut bytes = Vec::new();
    file.take(MAX_COMPARED_BYTES + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= MAX_COMPARED_BYTES).then_some(bytes))
}

/// Writes `content` to the new file `path` (absolute below `root`, in an existing folder, which is opened beneath
/// `root`, J16); false when something is in the name's place already (nothing written; a link is not followed). A
/// cut-off write (disk full) removes the file it created: it would never be written again (create-only), and it is
/// this call's own file (F-M4-Q-10).
pub fn create_new(root: &Path, path: &Path, content: &str) -> std::io::Result<bool> {
    let Parent { dir, name } = beneath::parent(root, path)?;
    let mut file = match beneath::create_new(dir.as_fd(), &name, sys::O_WRONLY, 0o644) {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(false),
        Err(e) => return Err(e),
    };
    if let Err(e) = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
    {
        drop(file);
        let _ = beneath::unlink_at(dir.as_fd(), &name);
        return Err(e);
    }
    Ok(true)
}

/// Creates `template` in the AI workspace `aiws` (relative to `root`, through the path guard) when nothing is at its
/// path; false when something is (untouched). Its folder must exist.
pub fn create_in(root: &Path, aiws: &Path, template: &Template) -> AppResult<bool> {
    let rel = aiws.join(template.rel());
    let dir = rel.parent().unwrap_or(Path::new(""));
    let name = rel
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::Invalid(format!("{}: not a file name", shown(&rel))))?;
    let path = resolve_new(root, dir, name)?;
    create_new(root, &path, template.content).map_err(|e| match e {
        e if beneath::is_escape(&e) => AppError::OutsideRoot(shown(&rel)),
        e => AppError::Io(format!("{}: {e}", shown(&rel))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_stamped_template_carries_its_own_stamp() {
        for (dirs, t) in [false, true].into_iter().flat_map(|layout| {
            let (dirs, ts) = set_for(layout);
            ts.iter().map(move |t| (dirs, t))
        }) {
            match t.kind {
                Kind::Stamped => assert_eq!(
                    parse_stamp(t.content.as_bytes()),
                    Some(Stamp {
                        name: t.name.into(),
                        version: t.version
                    }),
                    "{}",
                    t.name
                ),
                Kind::Seed => assert_eq!(parse_stamp(t.content.as_bytes()), None),
            }
            // Its folder is created by "Initialize structure".
            let dir = Path::new(t.path).parent().unwrap();
            assert!(
                dir.as_os_str().is_empty() || dirs.contains(&dir.to_str().unwrap()),
                "{}",
                t.path
            );
        }
    }

    #[test]
    fn json_templates_are_json_and_name_their_version_in_the_id() {
        for t in TEMPLATES.iter().filter(|t| t.path.ends_with(".json")) {
            let json: serde_json::Value = serde_json::from_str(t.content).expect(t.path);
            let kind = t.name.strip_suffix("-schema").unwrap();
            assert_eq!(
                json["$id"],
                format!("https://kodare.app/schema/{kind}/v{}", t.version),
                "{}",
                t.path
            );
            assert_eq!(
                json["$schema"],
                "https://json-schema.org/draft/2020-12/schema"
            );
        }
    }

    #[test]
    fn directories_come_after_their_parents() {
        for dirs in [DIRECTORIES, LAYOUT_DIRECTORIES] {
            for (i, d) in dirs.iter().enumerate() {
                if let Some((parent, _)) = d.rsplit_once('/') {
                    assert!(dirs[..i].contains(&parent), "{d}");
                }
                assert!(!d.starts_with(['.', '/']) && !d.contains(".."));
            }
        }
    }

    #[test]
    fn every_layout_folder_has_an_index() {
        // TASK-000079: each top folder of the Kodare layout, and `.kodare/` itself, gets an INDEX.md.
        let top = LAYOUT_DIRECTORIES.iter().filter(|d| !d.contains('/'));
        for d in std::iter::once(&"").chain(top) {
            let index = if d.is_empty() {
                "INDEX.md".to_owned()
            } else {
                format!("{d}/INDEX.md")
            };
            assert!(LAYOUT_TEMPLATES.iter().any(|t| t.path == index), "{index}");
        }
        assert!(!LAYOUT_TEMPLATES.iter().any(|t| t.path == "README.md"));
    }

    #[test]
    fn parses_stamps() {
        let s = |t: &str| parse_stamp(t.as_bytes());
        assert_eq!(
            s("<!-- Kodare template worklog-README v2. Kodare creates … -->\n# x"),
            Some(Stamp {
                name: "worklog-README".into(),
                version: 2
            })
        );
        assert_eq!(
            s("<!-- Kodare template aiws-README v13. -->").map(|s| s.version),
            Some(13)
        );
        // Missing.
        assert_eq!(s(""), None);
        assert_eq!(s("# Worklog\n<!-- Kodare template a v1. -->"), None);
        // Malformed.
        for bad in [
            "<!-- Kodare template a v. -->",
            "<!-- Kodare template a 1. -->",
            "<!-- Kodare template a v1 -->",
            "<!-- Kodare template a vx. -->",
            "<!-- Kodare template  v1. -->",
            "<!-- Kodare template a/b v1. -->",
            "<!-- Kodare template a v99999999999. -->",
            " <!-- Kodare template a v1. -->",
            "<!-- kodare template a v1. -->",
        ] {
            assert_eq!(s(bad), None, "{bad}");
        }
        assert_eq!(parse_stamp(b"\xff\xfe"), None);
        // JSON: the first key of the object.
        assert_eq!(
            s("{\"$comment\": \"Kodare template decision-schema v1. Kodare creates …\",\n  \"$id\": 1}"),
            Some(Stamp {
                name: "decision-schema".into(),
                version: 1
            })
        );
        for bad in [
            "{ \"$comment\": \"Kodare template a v1.\",",
            "{\"$comment\":\"Kodare template a v1.\",",
            "{\"title\": \"Kodare template a v1.\",",
        ] {
            assert_eq!(s(bad), None, "{bad}");
        }
    }

    #[test]
    fn judges_an_existing_file() {
        let t = WORKLOG_README;
        assert_eq!(t.judge(t.content.as_bytes()), Found::Existing);
        assert_eq!(
            t.judge(b"<!-- Kodare template worklog-README v2. old -->\n"),
            Found::Older { on_disk: 2 }
        );
        // The previous bundled version, unchanged (T-INV-20 bumped v3 to v4): a newer one is reported.
        assert_eq!(
            t.judge(b"<!-- Kodare template worklog-README v3. Kodare creates this file -->\n"),
            Found::Older { on_disk: 3 }
        );
        assert_eq!(
            AIWS_README
                .judge(b"<!-- Kodare template aiws-README v1. Kodare creates this file -->\n"),
            Found::Older { on_disk: 1 }
        );
        // T-TASK-f bumped the task protocol to v2: the README T-TASK-b wrote is reported as older.
        assert_eq!(
            TASKS_README
                .judge(b"<!-- Kodare template tasks-README v1. Kodare creates this file when it is missing -->\n"),
            Found::Older { on_disk: 1 }
        );
        // TASK-000050 bumped it to v3 (archive, delete): a v2 README is older.
        assert_eq!(
            TASKS_README
                .judge(b"<!-- Kodare template tasks-README v2. Kodare creates this file when it is missing -->\n"),
            Found::Older { on_disk: 2 }
        );
        // The same version edited, a newer one, another template's stamp, no stamp: the user's.
        let stamp = |v: u32| format!("<!-- Kodare template worklog-README v{v}. edited -->\n");
        assert_eq!(t.judge(stamp(t.version).as_bytes()), Found::UserFile);
        assert_eq!(t.judge(stamp(t.version + 1).as_bytes()), Found::UserFile);
        assert_eq!(
            t.judge(b"<!-- Kodare template aiws-README v1. -->\n"),
            Found::UserFile
        );
        assert_eq!(t.judge(b"# My README\n"), Found::UserFile);
        // A seed is meant to change.
        assert_eq!(WORKLOG_SEED.judge(b"anything"), Found::Existing);
    }

    #[test]
    fn creates_only_where_nothing_is() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("f");
        assert!(create_new(t.path(), &p, "one").unwrap());
        assert!(!create_new(t.path(), &p, "two").unwrap());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "one");
        let link = t.path().join("l");
        kodare_core::platform::os::symlink(t.path().join("target"), &link).unwrap();
        assert!(!create_new(t.path(), &link, "x").unwrap());
        assert!(!t.path().join("target").exists());
        assert_eq!(read_for_compare(&p).unwrap().unwrap(), b"one");
        assert!(read_for_compare(&link).is_err());
    }
}
