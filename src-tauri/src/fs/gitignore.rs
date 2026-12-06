//! Git ignore rules for search and Ctrl+P (REQ-SRCH-06, REQ-NAV-02, ADR-0015, D-131 H9).
//!
//! Search and the Ctrl+P file list skip what Git ignores, unless "Show excluded" is on (the deliberate way to include
//! ignored files). The rules are Git's own: `.gitignore` in every directory from the repository's top down (a deeper
//! file wins, `!` re-includes; a directory that is ignored is not entered, so nothing below it comes back),
//! `.git/info/exclude` and the user's `core.excludesFile` (default `$XDG_CONFIG_HOME/git/ignore`). The `.git`
//! directory itself is never listed. Outside a Git work tree nothing is ignored by these rules. A directory with its
//! own `.git` inside the project (a nested repository or submodule) starts over with that repository's rules, as Git
//! does. The matching is the `ignore` crate's (the one ripgrep uses); the walk stays Kodare's own (D-040).
//!
//! The project is untrusted (ADR-0002): its ignore files are read with a size cap ([`MAX_IGNORE_BYTES`], `.git`
//! pointer files [`MAX_POINTER_BYTES`]) and only when they are regular files, and a `.gitignore` that is a symbolic
//! link is not followed (as Git does since 2.32), so a link to `/proc/self/pagemap` or to a huge file cannot exhaust
//! memory (PR-A-01).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::Match;

/// The ignore rules in force in one directory of the walk: shallowest first, the deepest `.gitignore` last.
#[derive(Clone, Default)]
pub struct GitIgnore {
    rules: Arc<Vec<Arc<Gitignore>>>,
    /// The directory is inside a Git work tree (outside one, Git ignores nothing).
    in_repo: bool,
    /// Also read the user's `core.excludesFile` (off in tests, so the machine's own file cannot change them).
    global: bool,
}

/// An ignore file larger than this is not used (Git has no limit; real ones are a few KiB).
pub const MAX_IGNORE_BYTES: u64 = 1024 * 1024;
/// A `.git` file (`gitdir: …`) or a `commondir` file is one short line.
pub const MAX_POINTER_BYTES: u64 = 4096;

/// The bytes of `path` when it is a regular file of at most `max` bytes: read without blocking and never more than
/// `max` + 1 bytes, whatever size the file claims (`/proc` files claim 0). `follow`: a link at the last component is
/// followed.
fn read_capped(path: &Path, follow: bool, max: u64) -> Option<Vec<u8>> {
    let source = if follow {
        crate::persist::Source::Config
    } else {
        crate::persist::Source::Project
    };
    crate::persist::read_bounded(path, source, max).ok()
}

/// Whether `dir` holds a `.git` (a directory, or a file pointing to one: worktrees, submodules).
fn has_git(dir: &Path) -> bool {
    dir.join(".git").symlink_metadata().is_ok()
}

/// The Git directory shared by all worktrees of the repository whose top is `top` (where `info/exclude` lives).
fn common_git_dir(top: &Path) -> Option<PathBuf> {
    let dot_git = top.join(".git");
    let meta = dot_git.symlink_metadata().ok()?;
    let git_dir = if meta.is_dir() {
        dot_git
    } else {
        // `gitdir: <path>` (relative to `top` or absolute).
        let text = String::from_utf8(read_capped(&dot_git, true, MAX_POINTER_BYTES)?).ok()?;
        let line = text.lines().next()?.strip_prefix("gitdir:")?.trim();
        top.join(line)
    };
    // A linked worktree's Git directory names the shared one in `commondir`.
    match read_capped(&git_dir.join("commondir"), true, MAX_POINTER_BYTES)
        .and_then(|b| String::from_utf8(b).ok())
    {
        Some(common) => Some(git_dir.join(common.trim())),
        None => Some(git_dir),
    }
}

/// The rules of one ignore file, anchored at `dir`; lines that do not parse (or are not UTF-8) are skipped, as Git
/// does. `follow`: the file may be a link (`.git/info/exclude`); a `.gitignore` in the tree may not (Git ≥ 2.32
/// ignores a symlinked one). A file over [`MAX_IGNORE_BYTES`] is not used.
fn file_rules(dir: &Path, file: &Path, follow: bool) -> Option<Arc<Gitignore>> {
    let bytes = read_capped(file, follow, MAX_IGNORE_BYTES)?;
    let mut builder = GitignoreBuilder::new(dir);
    for (i, line) in bytes.split(|&b| b == b'\n').enumerate() {
        let Ok(line) = std::str::from_utf8(line) else {
            continue;
        };
        let line = line.strip_suffix('\r').unwrap_or(line);
        // Git skips a UTF-8 byte order mark at the start of the file.
        let line = if i == 0 {
            line.trim_start_matches('\u{feff}')
        } else {
            line
        };
        let _ = builder.add_line(Some(file.to_path_buf()), line);
    }
    builder.build().ok().filter(|g| !g.is_empty()).map(Arc::new)
}

impl GitIgnore {
    /// The rules for the walk's root `root` (canonical), before the root itself is entered ([`Self::enter`]).
    pub fn for_root(root: &Path) -> Self {
        Self::for_root_with(root, true)
    }

    /// As [`Self::for_root`]; `global` false leaves out the user's `core.excludesFile` (tests).
    pub fn for_root_with(root: &Path, global: bool) -> Self {
        let outside = Self {
            rules: Arc::default(),
            in_repo: false,
            global,
        };
        let Some(top) = root.ancestors().find(|d| has_git(d)) else {
            return outside;
        };
        if top == root {
            // The root is the top: entering it reads the repository's rules.
            return outside;
        }
        let mut rules = Self::repository(top, global);
        // `.gitignore` files from the top down to the root's parent (the root's own is read as it is entered).
        let above: Vec<&Path> = root.ancestors().skip(1).take_while(|d| *d != top).collect();
        rules.extend(file_rules(top, &top.join(".gitignore"), false));
        for dir in above.into_iter().rev() {
            rules.extend(file_rules(dir, &dir.join(".gitignore"), false));
        }
        Self {
            rules: Arc::new(rules),
            in_repo: true,
            global,
        }
    }

    /// A repository's own rules, before any `.gitignore`: the user's excludes, then `.git/info/exclude`.
    fn repository(top: &Path, global: bool) -> Vec<Arc<Gitignore>> {
        let mut rules = Vec::new();
        if global {
            let (g, _) = GitignoreBuilder::new(top).build_global();
            if !g.is_empty() {
                rules.push(Arc::new(g));
            }
        }
        if let Some(git_dir) = common_git_dir(top) {
            rules.extend(file_rules(top, &git_dir.join("info").join("exclude"), true));
        }
        rules
    }

    /// The rules inside directory `dir` (the root, or a child of where `self` applies): its `.gitignore` added, or
    /// a fresh start with that repository's rules when it holds a `.git` (the top, a nested repository).
    pub fn enter(&self, dir: &Path) -> Self {
        if has_git(dir) {
            let mut rules = Self::repository(dir, self.global);
            rules.extend(file_rules(dir, &dir.join(".gitignore"), false));
            return Self {
                rules: Arc::new(rules),
                in_repo: true,
                global: self.global,
            };
        }
        if !self.in_repo {
            return self.clone();
        }
        match file_rules(dir, &dir.join(".gitignore"), false) {
            Some(g) => {
                let mut rules = (*self.rules).clone();
                rules.push(g);
                Self {
                    rules: Arc::new(rules),
                    in_repo: true,
                    global: self.global,
                }
            }
            None => self.clone(),
        }
    }

    /// Whether Git ignores `path` (absolute, an entry of the directory these rules were entered for). The deepest
    /// rule that matches decides; `.git` itself is always left out inside a repository.
    pub fn is_ignored(&self, path: &Path, is_dir: bool) -> bool {
        if !self.in_repo {
            return false;
        }
        if path.file_name().is_some_and(|n| n == ".git") {
            return true;
        }
        for rules in self.rules.iter().rev() {
            match rules.matched(path, is_dir) {
                Match::Ignore(_) => return true,
                Match::Whitelist(_) => return false,
                Match::None => {}
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kodare_core::platform::os::Canonical;

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn outside_a_repository_nothing_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonical().unwrap();
        write(&root, ".gitignore", "*.txt\n");
        let g = GitIgnore::for_root_with(&root, false).enter(&root);
        assert!(!g.is_ignored(&root.join("a.txt"), false));
    }

    #[test]
    fn rules_from_the_top_info_exclude_and_negation() {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().canonical().unwrap();
        std::fs::create_dir_all(top.join(".git/info")).unwrap();
        write(&top, ".git/info/exclude", "secret.txt\n");
        write(&top, ".gitignore", "*.log\n!keep.log\n/anchored.txt\n");
        // The project is a subfolder of the repository: the top's rules still apply.
        let root = top.join("sub");
        write(&root, ".gitignore", "local/\n");
        let g = GitIgnore::for_root_with(&root, false).enter(&root);
        assert!(g.is_ignored(&root.join("x.log"), false));
        assert!(!g.is_ignored(&root.join("keep.log"), false));
        assert!(g.is_ignored(&root.join("secret.txt"), false));
        // Anchored to the top, not to the project root.
        assert!(!g.is_ignored(&root.join("anchored.txt"), false));
        assert!(g.is_ignored(&root.join("local"), true));
        assert!(!g.is_ignored(&root.join("local"), false));
        assert!(!g.is_ignored(&root.join("main.rs"), false));
        // The root's own `.gitignore` is read once (entering it), the top's when the root is the top.
        let at_top = GitIgnore::for_root_with(&top, false).enter(&top);
        assert!(at_top.is_ignored(&top.join("anchored.txt"), false));
        assert!(at_top.is_ignored(&top.join(".git"), true));
    }

    #[test]
    fn a_nested_repository_starts_over() {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().canonical().unwrap();
        std::fs::create_dir_all(top.join(".git")).unwrap();
        write(&top, ".gitignore", "*.gen\n");
        let nested = top.join("vendor/lib");
        write(&nested, ".git", "gitdir: ../../.git/modules/lib\n");
        write(&nested, ".gitignore", "out/\n");
        let g = GitIgnore::for_root_with(&top, false).enter(&top);
        assert!(g.is_ignored(&top.join("a.gen"), false));
        let inner = g.enter(&top.join("vendor")).enter(&nested);
        assert!(!inner.is_ignored(&nested.join("a.gen"), false));
        assert!(inner.is_ignored(&nested.join("out"), true));
    }

    // PR-A-01: an untrusted project's ignore files cannot make the walk read without bound. A symlinked `.gitignore`
    // is not followed (as Git), and every ignore or pointer file is read with a cap — also a `/proc` file that claims
    // size 0 but does not end for hundreds of GiB.
    #[test]
    fn ignore_files_are_read_with_a_cap_and_a_linked_gitignore_is_not_followed() {
        use kodare_core::platform::os::symlink;
        use std::time::{Duration, Instant};
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().canonical().unwrap();
        std::fs::create_dir_all(top.join(".git/info")).unwrap();
        write(&top, "rules", "*.log\n");
        symlink(top.join("rules"), top.join(".gitignore")).unwrap();
        symlink("/proc/self/pagemap", top.join(".git/info/exclude")).unwrap();
        let started = Instant::now();
        let g = GitIgnore::for_root_with(&top, false).enter(&top);
        assert!(!g.is_ignored(&top.join("a.log"), false));
        // A nested repository whose `.git` file leads to an endless file: not read past the cap.
        let nested = top.join("sub");
        std::fs::create_dir(&nested).unwrap();
        symlink("/proc/self/pagemap", nested.join(".git")).unwrap();
        let inner = g.enter(&nested);
        assert!(inner.is_ignored(&nested.join(".git"), false));
        assert!(started.elapsed() < Duration::from_secs(5));
        // Over the cap: not used. Within it: used, with CRLF line ends and a byte order mark handled.
        std::fs::remove_file(top.join(".gitignore")).unwrap();
        let mut big = "*.big\n".to_owned();
        big.push_str(&"#".repeat(MAX_IGNORE_BYTES as usize));
        write(&top, ".gitignore", &big);
        let g = GitIgnore::for_root_with(&top, false).enter(&top);
        assert!(!g.is_ignored(&top.join("a.big"), false));
        write(&top, ".gitignore", "\u{feff}*.tmp\r\nkeep/\r\n");
        let g = GitIgnore::for_root_with(&top, false).enter(&top);
        assert!(g.is_ignored(&top.join("a.tmp"), false));
        assert!(g.is_ignored(&top.join("keep"), true));
    }
}
