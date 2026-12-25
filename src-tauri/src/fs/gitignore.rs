//! Git's own ignore rules for search and Ctrl+P: `.gitignore` in every folder from the repository's
//! top down, `.git/info/exclude` and the user's `core.excludesFile`; a nested repository starts
//! over with its own rules. The `ignore` crate matches, the walk is Kodare's. The project is
//! untrusted: its ignore files are read with a size limit and only when they are regular files, and
//! a `.gitignore` that is a link is not followed, as in Git since 2.32.

use std::path::Path;
use std::sync::Arc;

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::Match;
use kodare_core::files::{self, Links};
use kodare_core::gitdir;

/// Shallowest first, the deepest `.gitignore` last.
#[derive(Clone, Default)]
pub struct GitIgnore {
    rules: Arc<Vec<Arc<Gitignore>>>,
    /// Outside a work tree Git ignores nothing.
    in_repo: bool,
    /// Also the user's `core.excludesFile`; off in tests, where the machine's own file must not
    /// count.
    global: bool,
}

/// A larger file is not used. Git has no limit; real files are a few KiB.
pub const MAX_IGNORE_BYTES: u64 = 1024 * 1024;

/// A folder, or the pointer file of a worktree or submodule.
fn has_git(dir: &Path) -> bool {
    dir.join(".git").symlink_metadata().is_ok()
}

/// Lines that do not parse are skipped, as Git does. `links`: `.git/info/exclude` may be a link, a
/// `.gitignore` in the tree may not.
fn file_rules(dir: &Path, file: &Path, links: Links) -> Option<Arc<Gitignore>> {
    let bytes = files::read(file, links, MAX_IGNORE_BYTES).ok()?;
    let mut builder = GitignoreBuilder::new(dir);
    for (i, line) in bytes.split(|&b| b == b'\n').enumerate() {
        let Ok(line) = std::str::from_utf8(line) else {
            continue;
        };
        let line = line.strip_suffix('\r').unwrap_or(line);
        // Git skips a byte order mark at the start of the file.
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
    pub fn for_root(root: &Path) -> Self {
        Self::for_root_with(root, true)
    }

    /// `global`: with the user's `core.excludesFile`.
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
            // Entering the root reads the repository's rules.
            return outside;
        }
        let mut rules = Self::repository(top, global);
        // The root's own `.gitignore` is read as it is entered.
        let above: Vec<&Path> = root.ancestors().skip(1).take_while(|d| *d != top).collect();
        rules.extend(file_rules(top, &top.join(".gitignore"), Links::Refuse));
        for dir in above.into_iter().rev() {
            rules.extend(file_rules(dir, &dir.join(".gitignore"), Links::Refuse));
        }
        Self {
            rules: Arc::new(rules),
            in_repo: true,
            global,
        }
    }

    /// Before any `.gitignore`.
    fn repository(top: &Path, global: bool) -> Vec<Arc<Gitignore>> {
        let mut rules = Vec::new();
        if global {
            let (g, _) = GitignoreBuilder::new(top).build_global();
            if !g.is_empty() {
                rules.push(Arc::new(g));
            }
        }
        if let Some(git_dir) = gitdir::git_dir(top) {
            rules.extend(file_rules(
                top,
                &gitdir::common_dir(&git_dir).join("info").join("exclude"),
                Links::Follow,
            ));
        }
        rules
    }

    /// `dir`: the root, or a child of where `self` applies.
    pub fn enter(&self, dir: &Path) -> Self {
        if has_git(dir) {
            let mut rules = Self::repository(dir, self.global);
            rules.extend(file_rules(dir, &dir.join(".gitignore"), Links::Refuse));
            return Self {
                rules: Arc::new(rules),
                in_repo: true,
                global: self.global,
            };
        }
        if !self.in_repo {
            return self.clone();
        }
        match file_rules(dir, &dir.join(".gitignore"), Links::Refuse) {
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

    /// `path`: absolute, in the folder these rules were entered for. The deepest matching rule
    /// decides.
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
        // The root's own `.gitignore` is read once, also when the root is the top.
        let at_top = GitIgnore::for_root_with(&top, false).enter(&top);
        assert!(at_top.is_ignored(&top.join("anchored.txt"), false));
        assert!(at_top.is_ignored(&top.join(".git"), true));
    }

    // A `/proc` file claims size 0 but does not end for hundreds of GiB.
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
        // A nested repository whose `.git` file leads to an endless file.
        let nested = top.join("sub");
        std::fs::create_dir(&nested).unwrap();
        symlink("/proc/self/pagemap", nested.join(".git")).unwrap();
        let inner = g.enter(&nested);
        assert!(inner.is_ignored(&nested.join(".git"), false));
        assert!(started.elapsed() < Duration::from_secs(5));
        // Over the limit, then within it with CRLF line ends and a byte order mark.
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
