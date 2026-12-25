//! The pictures Claude Code saves for the user, and those the user pastes for Claude Code, in the project's `.kodare/pictures/` (which Git does not see:
//! `crate::project::layout` never offers to share it): listed for the widget, marked to keep, judged by the
//! user (Claude Code reads the verdicts and comments in [`RECORD_FILE`]), and moved to the trash when they are old.
//!
//! What removes a picture without a click ([`sweep`]) goes no further than this:
//! - only regular files with a picture's extension, directly in that folder; `.kodare/` and `pictures/` are opened
//!   without following a link, and nothing is done when one of them is a link;
//! - never one marked to keep, also after a rename (the mark holds the file's number too), and nothing at all while
//!   the marks cannot be read;
//! - the age counts from when the file came to the folder or was last changed, whichever is later;
//! - only one that was old at an earlier sweep too, a day or more before ([`GRACE`]): a clock that is wrong for a while
//!   (a start before the network has set it) removes nothing;
//! - into the desktop's trash, never deleted; without a trash it stays.

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsStr;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::fs::{beneath, relpath};
use crate::paths::KODARE_DIR;
use crate::persist::{self, Versioned};
use crate::platform::sys::{self, AsFd, BorrowedFd, OwnedFd};
use crate::project::held;
use crate::settings::KeepDays;
use crate::sync::lock;
use crate::time;

/// In `.kodare/`.
pub const PICTURES_DIR: &str = "pictures";
/// In `.kodare/`: what is marked to keep, what was found old, and the user's verdicts.
pub const RECORD_FILE: &str = "pictures.json";
const EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
/// The newest are listed.
pub const MAX_LISTED: usize = 1_000;
/// Entries of the folder looked at.
const MAX_ENTRIES: usize = 20_000;
/// Moved to the trash at one sweep.
pub const MAX_MOVED: usize = 500;
const MAX_KEPT: usize = 5_000;
/// The oldest go first. With [`MAX_COMMENT`] far below what is read of the record.
pub const MAX_REVIEWS: usize = 500;
/// Characters.
pub const MAX_COMMENT: usize = 1_000;
/// The widget draws none that is larger.
pub const MAX_PASTED: usize = 16 * 1024 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
pub const GRACE: Duration = Duration::from_secs(24 * 3600);
const DAY_MS: i64 = 24 * 3600 * 1000;

/// The record is read, changed and written under it.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    /// The wire path from the project's root.
    pub path: String,
    pub size: u64,
    /// Milliseconds since the epoch.
    pub saved_at: i64,
    pub kept: bool,
    /// The user's, of the picture as it is saved now.
    pub review: Option<Reviewed>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Approved,
    Rejected,
    /// Sent with a comment; nothing was judged.
    Sent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reviewed {
    pub verdict: Verdict,
    pub comment: String,
    /// Counted over the project's pictures; none is given twice.
    pub version: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PictureList {
    /// The newest first.
    pub pictures: Vec<Picture>,
    /// How many older ones are not listed.
    pub more: usize,
    /// The newest version given to a verdict.
    pub reviewed: u32,
    /// Why the marks cannot be read; nothing is removed then.
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u32,
    /// By name, in wire form.
    kept: BTreeMap<String, Mark>,
    old: BTreeMap<String, Old>,
    #[serde(default, skip_serializing_if = "is_zero")]
    reviewed: u32,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    reviews: BTreeMap<String, Review>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// Of a picture as it was saved then: neither another file under the name nor the same written over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Review {
    verdict: Verdict,
    comment: String,
    version: u32,
    file: String,
    saved_at: i64,
}

impl Review {
    fn is_of(&self, f: &Found) -> bool {
        self.file == f.file && self.saved_at == f.modified_ms
    }
}

/// The file's number, as text: too large for JSON's numbers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Mark {
    file: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Old {
    file: String,
    /// When a sweep first found it old, in milliseconds since the epoch.
    since: i64,
}

impl Versioned for Record {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

fn record_path(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(RECORD_FILE)
}

/// A record that cannot be used is an error, never an empty one: its marks would be lost.
fn read_record(root: &Path) -> AppResult<Record> {
    let path = record_path(root);
    let unusable = |why: String| {
        AppError::Unavailable(format!(
            "{KODARE_DIR}/{RECORD_FILE}, which holds the pictures to keep, cannot be read: {why}"
        ))
    };
    let bytes = match persist::read_json_file(&path, persist::Source::Project) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Record {
                version: Record::VERSION,
                ..Record::default()
            })
        }
        Err(e) => return Err(unusable(e.to_string())),
    };
    let record: Record = serde_json::from_slice(&bytes).map_err(|e| unusable(e.to_string()))?;
    if record.version != Record::VERSION {
        return Err(unusable(format!("its version is {}", record.version)));
    }
    Ok(record)
}

/// A picture file as found in the folder.
struct Found {
    /// In wire form.
    name: String,
    file: String,
    size: u64,
    modified_ms: i64,
    /// When it came to the folder or was last changed.
    arrived_ms: i64,
}

fn is_picture_name(name: &OsStr) -> bool {
    let path = Path::new(name);
    !name.as_encoded_bytes().starts_with(b".")
        && path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

fn is_dir(st: &sys::stat) -> bool {
    st.st_mode & sys::S_IFMT == sys::S_IFDIR
}

/// None when there is none. A link in its place is refused.
fn open_folder(root: &Path) -> AppResult<Option<OwnedFd>> {
    let mut at = beneath::open_root(root).map_err(|e| AppError::io_at(root, e))?;
    let mut path = root.to_path_buf();
    for name in [KODARE_DIR, PICTURES_DIR] {
        path.push(name);
        let st = match beneath::lstat_at(at.as_fd(), OsStr::new(name)) {
            Ok(st) => st,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(AppError::io_at(&path, e)),
        };
        if !is_dir(&st) {
            return Err(AppError::Invalid(format!(
                "{} is not a folder (a link or a file)",
                path.display()
            )));
        }
        at = beneath::open_child(
            at.as_fd(),
            OsStr::new(name),
            sys::O_RDONLY | sys::O_DIRECTORY,
        )
        .map_err(|e| AppError::io_at(&path, e))?;
    }
    Ok(Some(at))
}

/// None unless it is a regular file now.
fn look(root: &Path, dir: BorrowedFd, name: &OsStr) -> Option<Found> {
    let st = beneath::lstat_at(dir, name).ok()?;
    if st.st_mode & sys::S_IFMT != sys::S_IFREG {
        return None;
    }
    let modified_ms = ms(i128::from(st.st_mtime), i128::from(st.st_mtime_nsec));
    Some(Found {
        name: relpath::encode(Path::new(name)),
        file: st.st_ino.to_string(),
        size: u64::try_from(st.st_size).unwrap_or(0),
        modified_ms,
        arrived_ms: modified_ms.max(came_ms(root, name, &st)),
    })
}

fn ms(secs: i128, nanos: i128) -> i64 {
    i64::try_from(secs * 1000 + nanos / 1_000_000).unwrap_or(i64::MAX)
}

/// `mv` and `cp -p` keep the time of the last change; the inode's own time is of the file here.
#[cfg(unix)]
fn came_ms(_root: &Path, _name: &OsStr, st: &sys::stat) -> i64 {
    ms(i128::from(st.st_ctime), i128::from(st.st_ctime_nsec))
}

#[cfg(windows)]
fn came_ms(root: &Path, name: &OsStr, _st: &sys::stat) -> i64 {
    std::fs::symlink_metadata(root.join(KODARE_DIR).join(PICTURES_DIR).join(name))
        .and_then(|m| m.created())
        // Unknown: it counts as new.
        .map_or(i64::MAX, time::ms)
}

fn found(root: &Path, dir: BorrowedFd) -> AppResult<Vec<Found>> {
    let listing = beneath::entries(dir, MAX_ENTRIES, &|| false)
        .map_err(|e| AppError::io_at(&root.join(KODARE_DIR).join(PICTURES_DIR), e))?;
    Ok(listing
        .entries
        .iter()
        .filter(|e| is_picture_name(&e.name))
        .filter_map(|e| look(root, dir, &e.name))
        .collect())
}

fn wire_path(name: &str) -> String {
    format!("{KODARE_DIR}/{PICTURES_DIR}/{name}")
}

impl Record {
    /// By its name (a picture saved anew under it stays marked) or by the file's number (renamed).
    fn keeps(&self, f: &Found) -> bool {
        self.kept.contains_key(&f.name) || self.kept.values().any(|m| m.file == f.file)
    }

    /// The marks follow renamed files and get the number of files saved anew. One whose file is gone stays: the file
    /// may come back from the trash.
    fn follow(&mut self, all: &[Found]) {
        let names: HashSet<&str> = all.iter().map(|f| f.name.as_str()).collect();
        let before = self.kept.clone();
        for f in all.iter().filter(|f| !before.contains_key(&f.name)) {
            let mut renamed = false;
            for (name, _) in before.iter().filter(|(_, m)| m.file == f.file) {
                renamed = true;
                if !names.contains(name.as_str()) {
                    self.kept.remove(name);
                }
            }
            if renamed {
                let file = f.file.clone();
                self.kept.insert(f.name.clone(), Mark { file });
            }
        }
        for f in all {
            if let Some(mark) = self.kept.get_mut(&f.name) {
                mark.file.clone_from(&f.file);
            }
        }
        let mut reviews = BTreeMap::new();
        for (name, review) in std::mem::take(&mut self.reviews) {
            match all.iter().find(|f| review.is_of(f)) {
                Some(f) => reviews.insert(f.name.clone(), review),
                None if names.contains(name.as_str()) => None,
                None => reviews.insert(name, review),
            };
        }
        self.reviews = reviews;
    }

    fn review_of(&self, f: &Found) -> Option<Reviewed> {
        let review = self.reviews.values().find(|r| r.is_of(f))?;
        Some(Reviewed {
            verdict: review.verdict,
            comment: review.comment.clone(),
            version: review.version,
        })
    }
}

pub fn list(root: &Path) -> AppResult<PictureList> {
    let Some(dir) = open_folder(root)? else {
        return Ok(PictureList {
            reviewed: read_record(root).map_or(0, |r| r.reviewed),
            ..PictureList::default()
        });
    };
    let mut all = found(root, dir.as_fd())?;
    all.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.name.cmp(&b.name))
    });
    let (record, problem) = match read_record(root) {
        Ok(record) => (record, None),
        Err(e) => (Record::default(), Some(e.to_string())),
    };
    let more = all.len().saturating_sub(MAX_LISTED);
    all.truncate(MAX_LISTED);
    let by_file: HashSet<&str> = record.kept.values().map(|m| m.file.as_str()).collect();
    Ok(PictureList {
        pictures: all
            .iter()
            .map(|f| Picture {
                path: wire_path(&f.name),
                size: f.size,
                saved_at: f.modified_ms,
                kept: record.kept.contains_key(&f.name) || by_file.contains(f.file.as_str()),
                review: record.review_of(f),
            })
            .collect(),
        more,
        reviewed: record.reviewed,
        problem,
    })
}

/// Changes the record for the picture at `rel`, directly in the folder.
fn change<T>(
    root: &Path,
    rel: &Path,
    how: impl FnOnce(&mut Record, Found) -> AppResult<T>,
) -> AppResult<T> {
    let name = rel
        .file_name()
        .filter(|n| {
            rel.as_os_str() == Path::new(KODARE_DIR).join(PICTURES_DIR).join(n).as_os_str()
                && is_picture_name(n)
        })
        .ok_or_else(|| {
            AppError::Invalid(format!(
                "{} is not a picture in {KODARE_DIR}/{PICTURES_DIR}/",
                crate::fs::guard::shown(rel)
            ))
        })?;
    held::check(root)?;
    let _guard = lock(&LOCK);
    let gone = || AppError::NotFound(crate::fs::guard::shown(rel));
    let dir = open_folder(root)?.ok_or_else(gone)?;
    let this = look(root, dir.as_fd(), name).ok_or_else(gone)?;
    let mut record = read_record(root)?;
    record.follow(&found(root, dir.as_fd())?);
    let done = how(&mut record, this)?;
    persist::save_versioned(&record_path(root), &record)?;
    Ok(done)
}

/// Saves a PNG of the user's under a name of its own, `<kind>-<date>-<time>.png`; the wire path. `.kodare/` must be there
/// already.
pub fn save(root: &Path, kind: &str, png: &[u8], now: SystemTime) -> AppResult<String> {
    if !png.starts_with(PNG) {
        return Err(AppError::Invalid("it is not a PNG picture".into()));
    }
    if png.len() > MAX_PASTED {
        return Err(AppError::TooLarge(format!(
            "the picture is larger than {} MiB",
            MAX_PASTED / (1024 * 1024)
        )));
    }
    held::check(root)?;
    let at = root.join(KODARE_DIR).join(PICTURES_DIR);
    let failed = |e| AppError::io_at(&at, e);
    let dir = match open_folder(root)? {
        Some(dir) => dir,
        None => {
            beneath::mkdir(root, &at, 0o777).map_err(|e| match e.kind() {
                std::io::ErrorKind::NotFound => {
                    AppError::NotFound(format!("the project has no {KODARE_DIR} folder yet"))
                }
                _ => failed(e),
            })?;
            open_folder(root)?.ok_or_else(|| AppError::NotFound(at.display().to_string()))?
        }
    };
    let stamp: String = time::local_date_time(now)
        .chars()
        .filter(|c| *c != ':')
        .map(|c| if c == 'T' || c == ' ' { '-' } else { c })
        .collect();
    let mut n = 1;
    let (name, mut file) = loop {
        let name = match n {
            1 => format!("{kind}-{stamp}.png"),
            n => format!("{kind}-{stamp}-{n}.png"),
        };
        match beneath::create_new(dir.as_fd(), OsStr::new(&name), sys::O_WRONLY, 0o600) {
            Ok(file) => break (name, file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 100 => n += 1,
            Err(e) => return Err(failed(e)),
        }
    };
    if let Err(e) = file.write_all(png) {
        drop(file);
        let _ = beneath::unlink_at(dir.as_fd(), OsStr::new(&name));
        return Err(failed(e));
    }
    Ok(wire_path(&name))
}

/// Marks or unmarks it.
pub fn keep(root: &Path, rel: &Path, on: bool) -> AppResult<()> {
    change(root, rel, |record, this| {
        if on {
            if record.kept.len() >= MAX_KEPT {
                return Err(AppError::TooLarge(format!(
                    "at most {MAX_KEPT} pictures can be marked"
                )));
            }
            record.kept.insert(this.name, Mark { file: this.file });
        } else {
            record
                .kept
                .retain(|name, m| *name != this.name && m.file != this.file);
            // A day to change one's mind.
            record.old.remove(&this.name);
        }
        Ok(())
    })
}

/// Without hidden characters; line breaks and tabs stay.
fn plain_comment(text: &str) -> AppResult<String> {
    let text = text.replace("\r\n", "\n");
    let text = crate::text::without_hidden(&text);
    let text = text.trim();
    if text.chars().count() > MAX_COMMENT {
        return Err(AppError::TooLarge(format!(
            "a comment has at most {MAX_COMMENT} characters"
        )));
    }
    Ok(text.to_owned())
}

/// The user's verdict on the picture that was saved at `saved_at` when they saw it; None takes it back. Returns its
/// version.
pub fn review(
    root: &Path,
    rel: &Path,
    saved_at: i64,
    verdict: Option<Verdict>,
    comment: &str,
) -> AppResult<Option<u32>> {
    let comment = plain_comment(comment)?;
    change(root, rel, |record, this| {
        let Some(verdict) = verdict else {
            record.reviews.remove(&this.name);
            return Ok(None);
        };
        if this.modified_ms != saved_at {
            return Err(AppError::Changed(
                "the picture was saved anew: look at it again".into(),
            ));
        }
        let version = record.reviewed.saturating_add(1);
        record.reviewed = version;
        record.reviews.insert(
            this.name,
            Review {
                verdict,
                comment,
                version,
                file: this.file,
                saved_at,
            },
        );
        while record.reviews.len() > MAX_REVIEWS {
            let oldest = record.reviews.iter().min_by_key(|(_, r)| r.version);
            let Some(oldest) = oldest.map(|(name, _)| name.clone()) else {
                break;
            };
            record.reviews.remove(&oldest);
        }
        Ok(Some(version))
    })
}

/// Moves what is older than `keep` to the trash with `to_trash`, which takes a path from the root; returns how many.
/// The first that cannot be moved ends it.
pub fn sweep(
    root: &Path,
    keep: KeepDays,
    now: SystemTime,
    to_trash: &dyn Fn(&Path) -> AppResult<()>,
) -> AppResult<usize> {
    let KeepDays::Days(days) = keep else {
        return Ok(0);
    };
    if held::is_held(root) {
        return Ok(0);
    }
    let _guard = lock(&LOCK);
    let Some(dir) = open_folder(root)? else {
        return Ok(0);
    };
    let before = read_record(root)?;
    let all = found(root, dir.as_fd())?;
    let mut record = before.clone();
    record.follow(&all);
    let now = time::ms(now);
    let grace = i64::try_from(GRACE.as_millis()).unwrap_or(i64::MAX);
    let mut old = BTreeMap::new();
    let mut due = Vec::new();
    for f in &all {
        let age = now.saturating_sub(f.arrived_ms);
        if record.keeps(f) || age < i64::from(days.max(1)) * DAY_MS {
            continue;
        }
        // Another file under the name, or a clock that has gone back: from now on.
        let since = record
            .old
            .get(&f.name)
            .filter(|o| o.file == f.file && o.since <= now)
            .map_or(now, |o| o.since);
        if now - since >= grace && due.len() < MAX_MOVED {
            due.push(f);
        }
        let file = f.file.clone();
        old.insert(f.name.clone(), Old { file, since });
    }
    record.old = old;
    if record != before {
        persist::save_versioned(&record_path(root), &record)?;
    }
    let mut moved = 0;
    for f in due {
        let name = relpath::decode(&f.name)?;
        // The trash takes a path: the folder and the file there must still be those looked at.
        let still = open_folder(root)?
            .filter(|now| same_folder(now.as_fd(), dir.as_fd()))
            .and_then(|now| look(root, now.as_fd(), name.as_os_str()))
            .is_some_and(|n| n.file == f.file && n.arrived_ms == f.arrived_ms);
        if !still {
            continue;
        }
        to_trash(&Path::new(KODARE_DIR).join(PICTURES_DIR).join(&name))?;
        moved += 1;
    }
    Ok(moved)
}

fn same_folder(a: BorrowedFd, b: BorrowedFd) -> bool {
    match (beneath::fstat(a), beneath::fstat(b)) {
        (Ok(a), Ok(b)) => a.st_dev == b.st_dev && a.st_ino == b.st_ino,
        _ => false,
    }
}
