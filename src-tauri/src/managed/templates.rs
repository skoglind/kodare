//! The texts Kodare owns in the AI workspace, embedded from `src-tauri/templates/`.
//! - Created only where nothing is, exclusively and never through a link: an existing file is never
//!   touched, and a newer version is only reported.
//! - A stamped template names itself and its version on its first line.
//! - The rule files ([`RULES`]) are the exception: a text Kodare has bundled ([`RELEASED`]) is
//!   replaced on the user's click after its diff; any other may hold the user's text and is updated
//!   by Claude Code ([`super::update`]).

use std::io::{ErrorKind, Write};
use std::path::Path;

use kodare_core::files::{self, Links};
use kodare_core::hex::sha256_hex;
use kodare_core::platform::sys::{self, AsFd};

use super::update::Text;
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Template {
    /// In the stamp.
    pub name: &'static str,
    /// Relative to the AI workspace, `/`-separated.
    pub path: &'static str,
    /// The stamp's, for [`Kind::Stamped`].
    pub version: u32,
    pub kind: Kind,
    pub content: &'static str,
}

pub const AIWS_README: Template = Template {
    name: "aiws-README",
    path: "README.md",
    version: 4,
    kind: Kind::Stamped,
    content: include_str!("../../templates/aiws-README.md"),
};

pub const WORKLOG_README: Template = Template {
    name: "worklog-README",
    path: "worklog/README.md",
    version: 9,
    kind: Kind::Stamped,
    content: include_str!("../../templates/worklog-README.md"),
};

/// A new, empty worklog.
pub const WORKLOG_SEED: Template = Template {
    name: "worklog-seed",
    path: "worklog/worklog.md",
    version: 1,
    kind: Kind::Seed,
    content: "# Worklog\n\n## Current state\n\n- Nothing recorded yet.\n",
};

pub const DECISIONS_README: Template = Template {
    name: "decisions-README",
    path: "decisions/README.md",
    version: 9,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions-README.md"),
};

/// Its `$id` is `https://kodare.app/schema/decision/v1`.
pub const DECISION_SCHEMA: Template = Template {
    name: "decision-schema",
    path: "decisions/schema/decision.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/decision.schema.json"),
};

pub const ANSWER_SCHEMA: Template = Template {
    name: "answer-schema",
    path: "decisions/schema/answer.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/answer.schema.json"),
};

pub const CLOSED_SCHEMA: Template = Template {
    name: "closed-schema",
    path: "decisions/schema/closed.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/closed.schema.json"),
};

pub const USED_SCHEMA: Template = Template {
    name: "used-schema",
    path: "decisions/schema/used.schema.json",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/decisions/schema/used.schema.json"),
};

pub const TASKS_README: Template = Template {
    name: "tasks-README",
    path: "tasks/README.md",
    version: 12,
    kind: Kind::Stamped,
    content: include_str!("../../templates/tasks-README.md"),
};

pub const TEMPLATES: &[Template] = &[
    AIWS_README,
    WORKLOG_README,
    WORKLOG_SEED,
    DECISIONS_README,
    DECISION_SCHEMA,
    ANSWER_SCHEMA,
    CLOSED_SCHEMA,
    USED_SCHEMA,
    TASKS_README,
];

/// With what each version changed in it.
#[derive(Debug, Clone, Copy)]
pub struct Rule {
    pub template: Template,
    changes: &'static str,
}

impl Rule {
    pub fn text(&self) -> Text {
        Text {
            template: self.template.content,
            changes: self.changes,
        }
    }
}

/// The rule files agents follow. A new version of one needs its hash in [`RELEASED`] and its entry
/// in its change list.
pub const RULES: &[Rule] = &[
    Rule {
        template: DECISIONS_README,
        changes: include_str!("../../templates/decisions-README-changes.json"),
    },
    Rule {
        template: TASKS_README,
        changes: include_str!("../../templates/tasks-README-changes.json"),
    },
    Rule {
        template: WORKLOG_README,
        changes: include_str!("../../templates/worklog-README-changes.json"),
    },
];

/// `(name, version, sha256)` of every text of a [`RULES`] template that a Kodare has bundled, the
/// current one included: an older file with one of these hashes is untouched. `worklog-README` v1
/// predates the history.
pub const RELEASED: &[(&str, u32, &str)] = &[
    (
        "decisions-README",
        1,
        "e2b646b2ab9b2f29bb1069c04388131ad21b76c53346bd6537412f9dfd798be4",
    ),
    (
        "decisions-README",
        2,
        "21284899e13423d09bf81ed952addbc895b4c960eec7259b843001830c5d960b",
    ),
    (
        "decisions-README",
        3,
        "41576e3189d2d98082e1c2caaeb4caf723de684ea739b8265425e3b1cecafdaf",
    ),
    (
        "decisions-README",
        4,
        "f453cb997b70ef24a9975ceb3a5c8c2e7ac6285b279c602bfa9fe61188663406",
    ),
    (
        "decisions-README",
        5,
        "f5b05c1663722f12c527a80335df832f145cb5ccae89aedf0114e879c4a9f41f",
    ),
    (
        "decisions-README",
        6,
        "e2e492cf73c40e62448d6f1329a49d24627a7eb0d6d719908cb5a33bf1dc7205",
    ),
    (
        "decisions-README",
        7,
        "8e97cc76cac064b5eab345515164e1018cd977c6a32921df3c42e01dc8f9fa86",
    ),
    (
        "decisions-README",
        8,
        "3ef96c6a6cad16be13c83064dd8342e785dbf9130c218bfd4d7db27cc8a9f5ec",
    ),
    (
        "decisions-README",
        9,
        "516b5bf30656b97c7fc9f8ee9ba29cede4fa87a92d31922ed6443d27074e440a",
    ),
    (
        "tasks-README",
        5,
        "c9a347fc71610f6ca817d1663c9bd6f5864f62fb25eb4b2761dd709eddf05c9b",
    ),
    (
        "tasks-README",
        6,
        "528f487cae63ab665f4b1f28e4c219edd07c0b94985a39af54a805ac46b9a441",
    ),
    (
        "tasks-README",
        7,
        "db8c7b48308b49e41465d1b5b544fe231190d835435dc0add7fda608ed12b0ca",
    ),
    (
        "tasks-README",
        8,
        "d5ff638511df11f62cda91fea28b4e3f95fff650f03bb26d63a3cda61a3f3587",
    ),
    (
        "tasks-README",
        9,
        "14f4c5a23d434c69d6eaec70739a163e12fdff28ebc848d283552fdb6aa5929a",
    ),
    (
        "tasks-README",
        10,
        "4d7b24d4411edd69f287856849b55f0ae497ae1afe96264cce229eeed3c8d261",
    ),
    (
        "tasks-README",
        11,
        "8e6107813f757d221fd5df388896359fd403ffff74f0bf42603640e37fe17224",
    ),
    (
        "tasks-README",
        12,
        "f0d255754cf2d4b04bf06dc9f4453698abd231346ce2615546d44c37ad9c5b29",
    ),
    (
        "tasks-README",
        1,
        "9e8b0bed40e475df94c61ecc32d4f5998abaf21fffc788d04554cbb0b9f9b65c",
    ),
    (
        "tasks-README",
        2,
        "426f8ed753b260e1cb528410696597b7669517437d482cf023abb9f05d4ff130",
    ),
    (
        "tasks-README",
        3,
        "b0ad86fa859d84d10802f4c2ca973bf4bcc80cd201a80d2dd3da96b24686d330",
    ),
    (
        "tasks-README",
        4,
        "ac5ff8f101a64711a6d89712f4259cf2749c52727cf048f233ced35b89841a33",
    ),
    (
        "worklog-README",
        2,
        "959959ac2d7b97507638ecd82c72d5dc0b5b82f04ca6515df8c5a5ba6e6d41f1",
    ),
    (
        "worklog-README",
        3,
        "4af359b300cdaa2511d2296bfca139b80bcd070af39e248c61de8d9e2298406f",
    ),
    (
        "worklog-README",
        4,
        "b9aac16bd10bd2bdbf65788c94313d7ae2d10946cb6d209ecf54ba3d901b6bfe",
    ),
    (
        "worklog-README",
        5,
        "bac114ee3f416a10b7bf6eb5d68db8a66b76cc5fdab0bb191bb0f85a2e8c6c43",
    ),
    (
        "worklog-README",
        6,
        "0f70f5dd0c9bc54629498d4c69bdca20fa217247fc67e361874cc1ed17d64adc",
    ),
    (
        "worklog-README",
        7,
        "3267c03530dd324a2588b4e3b3f8b2344e4a14c15b281cb92d040269a288e1ac",
    ),
    (
        "worklog-README",
        8,
        "60b55e5bf0d4b0a8ce72370fba18fddc5ab5f58d239793684ee3852aaccf0d9d",
    ),
    (
        "worklog-README",
        9,
        "c5e510f49eedc2796080e14f2647f941a0a495b153adf61641bf283491421e7c",
    ),
];

pub const INDEX_KODARE: Template = Template {
    name: "index-kodare",
    path: "INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/INDEX.md"),
};

pub const INDEX_WORKSPACE: Template = Template {
    name: "index-workspace",
    path: "workspace/INDEX.md",
    version: 2,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/workspace/INDEX.md"),
};

pub const INDEX_DECISIONS: Template = Template {
    name: "index-decisions",
    path: "decisions/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/decisions/INDEX.md"),
};

pub const INDEX_TASKS: Template = Template {
    name: "index-tasks",
    path: "tasks/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/tasks/INDEX.md"),
};

pub const INDEX_MEMORY: Template = Template {
    name: "index-memory",
    path: "memory/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/memory/INDEX.md"),
};

pub const INDEX_DOCUMENTATION: Template = Template {
    name: "index-documentation",
    path: "documentation/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/documentation/INDEX.md"),
};

pub const INDEX_WORKLOG: Template = Template {
    name: "index-worklog",
    path: "worklog/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/worklog/INDEX.md"),
};

pub const INDEX_CHANGELOG: Template = Template {
    name: "index-changelog",
    path: "changelog/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/changelog/INDEX.md"),
};

pub const INDEX_WORKTREES: Template = Template {
    name: "index-worktrees",
    path: "worktrees/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/worktrees/INDEX.md"),
};

pub const INDEX_BUILD: Template = Template {
    name: "index-build",
    path: "build/INDEX.md",
    version: 1,
    kind: Kind::Stamped,
    content: include_str!("../../templates/kodare/build/INDEX.md"),
};

/// In the Kodare layout (`.kodare/` is the AI workspace): no methodology README, as `KODARE.md` is
/// the method.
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
    USED_SCHEMA,
    TASKS_README,
];

/// In the Kodare layout, parents first.
pub const LAYOUT_DIRECTORIES: &[&str] = &[
    "workspace",
    "workspace/project",
    "workspace/project/adr",
    "workspace/requirements",
    "workspace/requirements/acceptance-criteria",
    "workspace/requirements/sources",
    "workspace/planning",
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

/// `layout`: the Kodare layout.
pub fn set_for(layout: bool) -> (&'static [&'static str], &'static [Template]) {
    if layout {
        (LAYOUT_DIRECTORIES, LAYOUT_TEMPLATES)
    } else {
        (DIRECTORIES, TEMPLATES)
    }
}

/// Relative to the AI workspace, parents first.
pub const DIRECTORIES: &[&str] = &[
    "project",
    "project/adr",
    "requirements",
    "requirements/acceptance-criteria",
    "requirements/sources",
    "planning",
    "quality",
    "quality/findings",
    "worklog",
    "changelog",
    "decisions",
    "decisions/schema",
    "tasks",
];

/// A larger existing file is the user's, without comparing.
pub const MAX_COMPARED_BYTES: u64 = 1024 * 1024;

/// A template's version stamp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stamp {
    pub name: String,
    pub version: u32,
}

/// In Markdown, and in JSON as the first key of the object.
const STAMP_PREFIXES: [&str; 2] = ["<!-- Kodare template ", "{\"$comment\": \"Kodare template "];

/// On the first line; the rest of the line is free. None when there is none or it is malformed.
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
    /// Identical, or any file at a [`Kind::Seed`]'s path.
    Existing,
    /// `edited`: not a text Kodare bundled, so changed by hand or older than the hashes kept.
    Older { on_disk: u32, edited: bool },
    /// Anything else.
    UserFile,
}

impl Template {
    pub fn rel(&self) -> &'static Path {
        Path::new(self.path)
    }

    /// How the existing file with `bytes` relates to this template.
    pub fn judge(&self, bytes: &[u8]) -> Found {
        self.judge_in(bytes, RELEASED)
    }

    /// Against the hashes `released`.
    fn judge_in(&self, bytes: &[u8], released: &[(&str, u32, &str)]) -> Found {
        if self.kind == Kind::Seed || bytes == self.content.as_bytes() {
            return Found::Existing;
        }
        match parse_stamp(bytes) {
            Some(s) if s.name == self.name && s.version < self.version => {
                let hash = sha256_hex(bytes);
                let edited = !released
                    .iter()
                    .any(|&(name, v, h)| name == self.name && v == s.version && h == hash);
                Found::Older {
                    on_disk: s.version,
                    edited,
                }
            }
            _ => Found::UserFile,
        }
    }
}

/// Does not follow a link; None when larger than [`MAX_COMPARED_BYTES`].
pub fn read_for_compare(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match files::read(path, Links::Refuse, MAX_COMPARED_BYTES) {
        Err(e) if e.kind() == ErrorKind::FileTooLarge => Ok(None),
        read => read.map(Some),
    }
}

/// `path` is absolute, below `root`. False, and nothing written, when something is in the name's
/// place already. A write cut off (disk full) removes the file it created: being there, it would
/// never be written again.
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

/// False when something is at the path. The folder must exist.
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
    fn an_older_rule_file_is_untouched_only_with_a_released_hash() {
        // Untouched old, changed by hand, newer, and the current text.
        let t = TASKS_README;
        let old = "<!-- Kodare template tasks-README v3. Kodare creates this file -->\n# Tasks\n";
        let released = [("tasks-README", 3, sha256_hex(old.as_bytes()))];
        let released: Vec<_> = released
            .iter()
            .map(|(n, v, h)| (*n, *v, h.as_str()))
            .collect();
        assert_eq!(
            t.judge_in(old.as_bytes(), &released),
            Found::Older {
                on_disk: 3,
                edited: false
            }
        );
        let edited = format!("{old}Our own rule.\n");
        assert_eq!(
            t.judge_in(edited.as_bytes(), &released),
            Found::Older {
                on_disk: 3,
                edited: true
            }
        );
        // The hash of another version or template does not count.
        let as_v2 = [("tasks-README", 2, released[0].2)];
        let as_other = [("decisions-README", 3, released[0].2)];
        for r in [&as_v2[..], &as_other[..]] {
            assert!(matches!(
                t.judge_in(old.as_bytes(), r),
                Found::Older { edited: true, .. }
            ));
        }
        let newer = "<!-- Kodare template tasks-README v99. Kodare creates this file -->\n";
        assert_eq!(t.judge_in(newer.as_bytes(), &released), Found::UserFile);
        assert_eq!(t.judge(t.content.as_bytes()), Found::Existing);
    }

    #[test]
    fn every_bundled_rule_text_is_released() {
        // So the next Kodare knows the text as untouched.
        for t in RULES.iter().map(|r| r.template) {
            assert_eq!(t.kind, Kind::Stamped);
            let hash = sha256_hex(t.content.as_bytes());
            assert!(
                RELEASED.contains(&(t.name, t.version, hash.as_str())),
                "{} v{}: add (\"{}\", {}, \"{hash}\") to RELEASED",
                t.name,
                t.version,
                t.name,
                t.version
            );
        }
        for (name, version, hash) in RELEASED {
            assert!(RULES.iter().any(|r| r.template.name == *name), "{name}");
            assert_eq!(hash.len(), 64);
            let texts = RELEASED.iter().filter(|r| (r.0, r.1) == (*name, *version));
            assert_eq!(
                texts.count(),
                1,
                "{name}: a changed text is a new version, not v{version}"
            );
        }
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
