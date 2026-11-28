//! Explorer exclude globs (`explorer.exclude`, REQ-EXP-04; semantics D-027).
//!
//! - A pattern without `/` matches an entry's **name** at any depth (`node_modules`, `*.log`).
//! - A pattern with `/` matches the **path relative to the root** (`docs/build`, `src/**/*.snap`); a leading `/`
//!   only anchors (it is dropped).
//! - A trailing `/` restricts the pattern to directories (`build/`).
//! - `*` and `?` never cross `/`; `**` does. Matching is case-sensitive (Linux file names are).
//! - An entry is excluded when it or any of its parent directories matches, so everything below an excluded
//!   directory is excluded too.
//! - "Directory" means a directory or a link to one inside the root; a link pointing outside the root is never
//!   resolved, so only name/path patterns without a trailing `/` match it.
//! - `settings.rs` drops invalid patterns and bounds the list (500 patterns of ≤ 500 characters) with a notice; if
//!   compiling a set still fails, nothing is excluded (with a notice).

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Component, Path};
use std::sync::{Arc, LazyLock, Mutex};

use globset::{Glob, GlobBuilder, GlobSet, GlobSetBuilder};

/// Compiled exclude patterns.
#[derive(Debug)]
pub struct Exclude {
    name_any: GlobSet,
    name_dir: GlobSet,
    path_any: GlobSet,
    path_dir: GlobSet,
    empty: bool,
}

/// Why a pattern cannot be used, for the settings notice.
pub fn check_pattern(pattern: &str) -> Result<(), String> {
    compile(split(pattern).0)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn split(pattern: &str) -> (&str, bool) {
    let dir_only = pattern.len() > 1 && pattern.ends_with('/');
    let p = if dir_only {
        &pattern[..pattern.len() - 1]
    } else {
        pattern
    };
    (p.strip_prefix('/').unwrap_or(p), dir_only)
}

fn compile(pattern: &str) -> Result<Glob, globset::Error> {
    GlobBuilder::new(pattern)
        .literal_separator(true)
        .backslash_escape(true)
        .build()
}

impl Exclude {
    /// Compiles `patterns`; unusable ones are skipped (settings reports them, see [`check_pattern`]).
    pub fn new<S: AsRef<str>>(patterns: &[S]) -> Self {
        Self::build(patterns).0
    }

    /// Why the patterns cannot be used together (a set too large or complex to build), if so; settings reports it
    /// instead of excluding nothing silently (F-M3-S-09).
    pub fn problem<S: AsRef<str>>(patterns: &[S]) -> Option<String> {
        compiled(patterns).1.clone()
    }

    /// `patterns` compiled once per distinct list (T-M4-05): every listing and search reads the settings again, so a
    /// changed exclude list applies at once, but the same list is not compiled again.
    pub fn shared<S: AsRef<str>>(patterns: &[S]) -> Arc<Self> {
        Arc::clone(&compiled(patterns).0)
    }

    fn build<S: AsRef<str>>(patterns: &[S]) -> (Self, Option<String>) {
        let mut sets = [
            GlobSetBuilder::new(),
            GlobSetBuilder::new(),
            GlobSetBuilder::new(),
            GlobSetBuilder::new(),
        ];
        let mut empty = true;
        for raw in patterns {
            let raw = raw.as_ref();
            let (p, dir_only) = split(raw);
            if p.is_empty() {
                continue;
            }
            let Ok(glob) = compile(p) else { continue };
            // Anchored by a slash anywhere but at the end → path pattern; else name pattern.
            let by_path = raw.trim_end_matches('/').contains('/');
            let i = usize::from(by_path) * 2 + usize::from(dir_only);
            sets[i].add(glob);
            empty = false;
        }
        let mut problem = None;
        let [a, b, c, d] = sets.map(|s| {
            s.build().unwrap_or_else(|e| {
                problem.get_or_insert_with(|| e.to_string());
                GlobSet::empty()
            })
        });
        // One set that cannot be built empties them all, so what is excluded is all or nothing, as the notice says
        // (F-T-M4-05-11).
        if problem.is_some() {
            let none = Exclude {
                name_any: GlobSet::empty(),
                name_dir: GlobSet::empty(),
                path_any: GlobSet::empty(),
                path_dir: GlobSet::empty(),
                empty: true,
            };
            return (none, problem);
        }
        let exclude = Exclude {
            name_any: a,
            name_dir: b,
            path_any: c,
            path_dir: d,
            empty,
        };
        (exclude, problem)
    }

    pub fn is_empty(&self) -> bool {
        self.empty
    }

    /// Whether `rel` (relative to the root; `is_dir` says what it is) or any directory above it is excluded.
    pub fn is_excluded(&self, rel: &Path, is_dir: bool) -> bool {
        if self.empty {
            return false;
        }
        let names: Vec<&OsStr> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(n) => Some(n),
                _ => None,
            })
            .collect();
        let mut prefix = std::path::PathBuf::new();
        for (i, name) in names.iter().enumerate() {
            prefix.push(name);
            let dir = i + 1 < names.len() || is_dir;
            if self.matches(name, &prefix, dir) {
                return true;
            }
        }
        false
    }

    fn matches(&self, name: &OsStr, path: &Path, is_dir: bool) -> bool {
        self.name_any.is_match(name)
            || self.path_any.is_match(path)
            || (is_dir && (self.name_dir.is_match(name) || self.path_dir.is_match(path)))
    }
}

/// Compiled pattern lists by their patterns; a few are kept (one per project's effective list, typically).
type Compiled = Arc<(Arc<Exclude>, Option<String>)>;
static COMPILED: LazyLock<Mutex<HashMap<Vec<String>, Compiled>>> = LazyLock::new(Default::default);
const KEPT_LISTS: usize = 16;

fn compiled<S: AsRef<str>>(patterns: &[S]) -> Compiled {
    let key: Vec<String> = patterns.iter().map(|p| p.as_ref().to_owned()).collect();
    if let Some(hit) = COMPILED.lock().expect("exclude cache poisoned").get(&key) {
        return Arc::clone(hit);
    }
    // Compiled outside the lock: a large list must not hold up other listings.
    let (exclude, problem) = Exclude::build(&key);
    let value: Compiled = Arc::new((Arc::new(exclude), problem));
    let mut cache = COMPILED.lock().expect("exclude cache poisoned");
    if cache.len() >= KEPT_LISTS {
        cache.clear();
    }
    cache.insert(key, Arc::clone(&value));
    value
}
