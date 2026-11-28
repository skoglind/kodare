//! The project's activity events (REQ-ACT-01..03, AC-M12-01, AC-M12-02, T-M12-01, D-083).
//!
//! Kodare's own actions (a document saved, a Jira transition, later a decision answered and an initialization
//! delivered) and Claude Code session observations are appended to `<root>/.kodare/activity.jsonl`, one versioned
//! JSON object per line: `{version, ts, source, kind, data}` (`ts` in milliseconds since the epoch). Git commits are
//! read from Git and never stored here.
//!
//! - The file is capped at [`MAX_BYTES`]: an append that would pass the cap first renames the file to
//!   `activity.1.jsonl` (replacing the previous one), so at most two files exist.
//! - Appends are serialised per process ([`Activity`]) and opened with `O_APPEND | O_NOFOLLOW`; a `.kodare` that is
//!   a link, or an activity file that is one, is refused (the folder may come from a cloned repository).
//! - The reader is tolerant: a line that is not an event of a known version is skipped and counted, never fatal.
//! - Recording never fails the action it records: a failed append is reported on stderr only.
//! - An answer given in Kodare (`decision.answered`) is also kept in the never-rotated `answers.jsonl`, the record the
//!   decision UI's provenance is looked up in (T-DEC-05, D-159; see "Provenance of decision answers" below).

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::agents::Session;
use crate::aiws::context::Base;
use crate::fs::guard::{FileRef, RootKind};
use crate::project::registry::KODARE_DIR;

pub const FILE: &str = "activity.jsonl";
pub const ROTATED: &str = "activity.1.jsonl";
/// The cap of one activity file.
pub const MAX_BYTES: u64 = 1024 * 1024;
/// The line format's version; lines of another version are skipped by the reader.
pub const VERSION: u32 = 1;
/// A longer line (an event with oversized data) is not written.
pub const MAX_LINE: usize = 16 * 1024;
/// Text values in event data are cut to this many characters.
const MAX_TEXT: usize = 500;

/// Who produced the event: Kodare itself, or an observation of a Claude Code session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventSource {
    Kodare,
    Session,
}

/// One stored event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub version: u32,
    /// Milliseconds since the epoch; for a session observation, when Kodare observed it (REQ-ACT-02).
    pub ts: i64,
    pub source: EventSource,
    /// `document.saved`, `jira.transition`, `session.appeared`, `session.changed`, `session.disappeared`, …
    pub kind: String,
    pub data: serde_json::Value,
}

impl Event {
    pub fn new(source: EventSource, kind: &str, data: serde_json::Value) -> Self {
        Self {
            version: VERSION,
            ts: now_ms(),
            source,
            kind: kind.to_owned(),
            data,
        }
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Cuts a text value for event data.
pub fn text(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

/// The activity file of a project root.
pub fn file_of(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(FILE)
}

/// Session observations are kept in their own pair of files, so frequent status changes never rotate Kodare's own
/// events out of the budget (F-M12-R-02, D-085).
pub const SESSIONS_FILE: &str = "sessions.jsonl";
pub const SESSIONS_ROTATED: &str = "sessions.1.jsonl";

/// The kinds each source records; a stored line of another kind is not shown (F-M12-R-04).
pub const KODARE_KINDS: &[&str] = &[
    "document.saved",
    "jira.transition",
    "decision.answered",
    "initialization.delivered",
];
pub const SESSION_KINDS: &[&str] = &["session.appeared", "session.changed", "session.disappeared"];

/// The current and the rotated file of a source.
pub fn files(source: EventSource) -> (&'static str, &'static str) {
    match source {
        EventSource::Kodare => (FILE, ROTATED),
        EventSource::Session => (SESSIONS_FILE, SESSIONS_ROTATED),
    }
}

fn known(source: EventSource, kind: &str) -> bool {
    match source {
        EventSource::Kodare => KODARE_KINDS.contains(&kind),
        EventSource::Session => SESSION_KINDS.contains(&kind),
    }
}

// --- Authenticity (F-M12-S-02, D-086) ---

/// The per-install key lines are authenticated with (HMAC-SHA256). Kept in Kodare's config folder (0600), never in
/// the project: a line a repository ships, or anything else writes, without the key is not shown.
#[derive(Clone)]
pub struct Key([u8; 32]);

pub const KEY_FILE: &str = "activity.key";

impl Key {
    /// A fresh random key (the system's random source).
    pub fn random() -> Self {
        let mut k = [0u8; 32];
        if let Ok(mut f) = fs::File::open("/dev/urandom") {
            let _ = std::io::Read::read_exact(&mut f, &mut k);
        }
        if k == [0u8; 32] {
            // Never an all-zero key, even if the random source failed.
            let a = uuid::Uuid::new_v4();
            let b = uuid::Uuid::new_v4();
            k[..16].copy_from_slice(a.as_bytes());
            k[16..].copy_from_slice(b.as_bytes());
        }
        Key(k)
    }

    /// The key in `<config>/activity.key` (created 0600 when missing). Err: it cannot be read or written; the
    /// caller then uses a key for this run only.
    pub fn load_or_create(config_dir: &Path) -> std::io::Result<Self> {
        let path = config_dir.join(KEY_FILE);
        match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
        {
            Ok(mut f) => {
                let meta = f.metadata()?;
                use std::os::unix::fs::MetadataExt;
                if !meta.is_file() || meta.len() != 32 || meta.uid() != unsafe { libc::geteuid() } {
                    return Err(std::io::Error::other(
                        "activity.key is not Kodare's key file",
                    ));
                }
                let mut k = [0u8; 32];
                std::io::Read::read_exact(&mut f, &mut k)?;
                Ok(Key(k))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir_all(config_dir)?;
                let key = Key::random();
                let mut f = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .custom_flags(libc::O_NOFOLLOW)
                    .open(&path)?;
                f.write_all(&key.0)?;
                f.sync_all()?;
                Ok(key)
            }
            Err(e) => Err(e),
        }
    }

    fn mac(&self, bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        let mut ipad = [0x36u8; 64];
        let mut opad = [0x5cu8; 64];
        for (i, b) in self.0.iter().enumerate() {
            ipad[i] ^= b;
            opad[i] ^= b;
        }
        let inner = Sha256::new()
            .chain_update(ipad)
            .chain_update(bytes)
            .finalize();
        let outer = Sha256::new()
            .chain_update(opad)
            .chain_update(inner)
            .finalize();
        outer.iter().map(|b| format!("{b:02x}")).collect()
    }

    /// One stored line: the event's JSON with its `mac` as the last field.
    pub fn line(&self, event: &Event) -> std::io::Result<String> {
        let json = serde_json::to_string(event).map_err(std::io::Error::other)?;
        let mac = self.mac(json.as_bytes());
        Ok(format!("{},\"mac\":\"{mac}\"}}\n", &json[..json.len() - 1]))
    }

    /// The event of a stored line when its `mac` is this key's; None otherwise (or not an event).
    fn verify(&self, line: &[u8]) -> Option<Result<Event, u32>> {
        let mut v: serde_json::Value = serde_json::from_slice(line).ok()?;
        let version = v.get("version").and_then(serde_json::Value::as_u64);
        if version.is_some_and(|n| n != u64::from(VERSION)) {
            return Some(Err(version.unwrap_or(0) as u32));
        }
        let mac = v.as_object_mut()?.remove("mac")?;
        let event: Event = serde_json::from_value(v).ok()?;
        let json = serde_json::to_string(&event).ok()?;
        let expected = self.mac(json.as_bytes());
        // Compared in full; the MAC is not secret, a timing difference reveals nothing usable.
        (mac.as_str() == Some(expected.as_str())).then_some(Ok(event))
    }
}

// --- Files: opened relative to `.kodare` itself, never through a link, regular files only (F-M12-S-01, -03) ---

fn cstr(name: &str) -> std::io::Result<std::ffi::CString> {
    std::ffi::CString::new(name).map_err(std::io::Error::other)
}

/// `<root>/.kodare` as a directory descriptor (`O_NOFOLLOW`: a link there is refused).
fn open_kodare(root: &Path) -> std::io::Result<std::os::fd::OwnedFd> {
    use std::os::fd::FromRawFd;
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(root.join(KODARE_DIR).as_os_str().as_bytes())
        .map_err(std::io::Error::other)?;
    // SAFETY: a valid C string; the descriptor is owned by the returned value.
    let fd = unsafe {
        libc::open(
            path.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { std::os::fd::OwnedFd::from_raw_fd(fd) })
}

/// Opens `name` in `dir` without following a link and without blocking on a FIFO; anything but a regular file with
/// one link is refused (a hard link could make the write land in a file elsewhere).
fn open_at(
    dir: &std::os::fd::OwnedFd,
    name: &str,
    flags: libc::c_int,
) -> std::io::Result<fs::File> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::MetadataExt;
    let c = cstr(name)?;
    // SAFETY: a valid descriptor and C string; the new descriptor is owned by the returned File.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            c.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            0o600 as libc::c_uint,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let file = unsafe { fs::File::from_raw_fd(fd) };
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 {
        return Err(std::io::Error::other(format!("{name} is not a plain file")));
    }
    Ok(file)
}

fn rename_at(dir: &std::os::fd::OwnedFd, from: &str, to: &str) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let (a, b) = (cstr(from)?, cstr(to)?);
    // SAFETY: valid descriptor and C strings.
    let r = unsafe { libc::renameat(dir.as_raw_fd(), a.as_ptr(), dir.as_raw_fd(), b.as_ptr()) };
    if r < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// Appends one event, authenticated with `key`, to its source's file in `<root>/.kodare/` (`activity.jsonl` or
/// `sessions.jsonl`), rotating first when the cap would be passed. The caller serialises appends
/// ([`Activity::record`]); `.kodare` must exist (Kodare creates it when the project opens).
pub fn append(root: &Path, key: &Key, event: &Event) -> std::io::Result<()> {
    let (current, rotated) = files(event.source);
    append_line(root, &key.line(event)?, current, Some(rotated), MAX_BYTES)
}

/// Appends a stored line to `<root>/.kodare/<current>`. Past `cap` the file is first renamed to `rotated`, or, for a
/// file that is never rotated (`None`), the append is refused.
fn append_line(
    root: &Path,
    line: &str,
    current: &str,
    rotated: Option<&str>,
    cap: u64,
) -> std::io::Result<()> {
    if line.len() > MAX_LINE {
        return Err(std::io::Error::other("activity event too large"));
    }
    let dir = open_kodare(root)?;
    let flags = libc::O_WRONLY | libc::O_APPEND | libc::O_CREAT;
    let mut f = open_at(&dir, current, flags)?;
    let size = f.metadata()?.len();
    if size > 0 && size + line.len() as u64 > cap {
        let Some(rotated) = rotated else {
            return Err(std::io::Error::other(format!("{current} is full")));
        };
        drop(f);
        rename_at(&dir, current, rotated)?;
        f = open_at(&dir, current, flags)?;
    }
    f.write_all(line.as_bytes())
}

/// Calls `each` with every non-blank line of `<.kodare>/<name>`, read up to `limit` bytes. Ok(false): the file does
/// not exist; Err: it cannot be opened (a link, not a plain file) or read to the end.
fn each_line(
    dir: &std::os::fd::OwnedFd,
    name: &str,
    limit: u64,
    mut each: impl FnMut(&[u8]),
) -> Result<bool, ()> {
    let file = match open_at(dir, name, libc::O_RDONLY) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(()),
    };
    let reader = BufReader::new(std::io::Read::take(file, limit));
    for line in reader.split(b'\n') {
        let Ok(line) = line else {
            return Err(());
        };
        if !line.iter().all(|b| b.is_ascii_whitespace()) {
            each(&line);
        }
    }
    Ok(true)
}

/// What [`read`] found.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRead {
    /// Oldest first; at most [`MAX_SHOWN`] per source (the newest).
    pub events: Vec<Event>,
    /// Lines not shown: corrupt, not authenticated by this Kodare's key (shipped with a repository, written by
    /// something else, or by Kodare on another machine), or a source or kind Kodare does not record.
    pub skipped: usize,
    /// Lines of another format version (a newer Kodare): not shown, noted without alarm (F-M12-Q-04).
    pub other_version: usize,
}

/// A stored time later than this far ahead of now is not believed (F-M12-S-02).
const FUTURE_SLACK_MS: i64 = 5 * 60 * 1000;

/// Reads both sources' files (rotated, then current). A missing file is empty; an unreadable one counts as
/// skipped.
pub fn read(root: &Path, key: &Key) -> ActivityRead {
    let mut out = ActivityRead {
        events: Vec::new(),
        skipped: 0,
        other_version: 0,
    };
    let Ok(dir) = open_kodare(root) else {
        return out;
    };
    let latest = now_ms() + FUTURE_SLACK_MS;
    for source in [EventSource::Kodare, EventSource::Session] {
        let (current, rotated) = files(source);
        let mut events = Vec::new();
        for name in [rotated, current] {
            let (mut skipped, mut other_version) = (0, 0);
            // Bounded: the writer keeps each file under the cap; a larger file is read up to twice the cap.
            let read = each_line(&dir, name, 2 * MAX_BYTES, |line| match key.verify(line) {
                Some(Err(_)) => other_version += 1,
                Some(Ok(e))
                    if e.source == source
                        && known(source, &e.kind)
                        && e.ts > 0
                        && e.ts <= latest =>
                {
                    events.push(e)
                }
                _ => skipped += 1,
            });
            out.skipped += skipped + usize::from(read.is_err());
            out.other_version += other_version;
        }
        let cut = events.len().saturating_sub(MAX_SHOWN);
        out.events.extend(events.drain(cut..));
    }
    // Stable: equal times keep file order.
    out.events.sort_by_key(|e| e.ts);
    out
}

// --- Provenance of decision answers (T-DEC-05, D-159, REQ-DEC-18) ---
//
// The answer files in `<aiws>/decisions/` are the source of truth for what was answered; this record only says whether
// the bytes of an answer file were written through Kodare's UI on this machine. When the answer command (T-M6-04) has
// created an answer file exclusively, it records `decision.answered` (source `kodare`) with the file's SHA-256 —
// in `activity.jsonl` (shown in the Activity stream) and in `answers.jsonl`, which is never rotated, so provenance does
// not age out of the activity budget (D-159). Both lines carry this install's MAC (D-086): a record copied from another
// machine or shipped with a repository does not verify. An answer file with no verified record of its exact bytes —
// written by hand or by an agent, answered in Kodare on another machine or in a fresh clone, edited after it was
// written, or answered while the append failed — is `external`. The CLI records nothing (Q3, D-132).

/// The never-rotated provenance file in `<root>/.kodare/`.
pub const ANSWERS_FILE: &str = "answers.jsonl";
/// `answers.jsonl` is not rotated: past this size an append is refused and reported (about 25 000 answers of
/// ~330 bytes), so the file stays bounded; later answers then show as external.
pub const ANSWERS_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// The event kind of an answer given in Kodare.
pub const DECISION_ANSWERED: &str = "decision.answered";

/// The data of a `decision.answered` event (protocol spec §8, T-DEC-05).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredData {
    /// `DEC-NNNNNN`.
    pub decision_id: String,
    /// 1 for `DEC-NNNNNN.answer.yaml`, n for the correction `DEC-NNNNNN.answer.<n>.yaml` (D-158).
    pub answer_version: u32,
    /// The answer file's name in `decisions/`.
    pub answer_file: String,
    /// SHA-256 of the answer file's bytes as written (lower-case hex): what the lookup matches.
    pub answer_sha256: String,
    /// SHA-256 of the decision file the answer answered.
    pub decision_sha256: String,
    /// A correction (`answer_version` > 1).
    pub corrected: bool,
    /// An accepted proposal in auto mode (D-165, T-M6-04): the countdown that ran out, in seconds. Absent for the
    /// user's answers (and in records written before it existed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_countdown_seconds: Option<u32>,
}

fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_decision_id(s: &str) -> bool {
    s.len() == 10 && s.starts_with("DEC-") && s[4..].bytes().all(|b| b.is_ascii_digit())
}

impl AnsweredData {
    /// The record of answer version `answer_version` of `decision_id`, written as `answer_file`.
    pub fn new(
        decision_id: &str,
        answer_version: u32,
        answer_file: &str,
        answer_bytes: &[u8],
        decision_bytes: &[u8],
    ) -> Self {
        Self {
            decision_id: decision_id.to_owned(),
            answer_version,
            answer_file: answer_file.to_owned(),
            answer_sha256: sha256_hex(answer_bytes),
            decision_sha256: sha256_hex(decision_bytes),
            corrected: answer_version > 1,
            auto_countdown_seconds: None,
        }
    }

    /// The record of an accepted proposal (`answered_by: claude_auto`, version 1) after a countdown of `seconds`.
    pub fn automatic(mut self, seconds: u32) -> Self {
        self.auto_countdown_seconds = Some(seconds);
        self
    }

    /// Well formed: a decision id, a version ≥ 1 agreeing with `corrected`, a plain file name of that decision, two
    /// SHA-256 values. Anything else is neither recorded nor believed.
    pub fn valid(&self) -> bool {
        let prefix = format!("{}.answer.", self.decision_id);
        is_decision_id(&self.decision_id)
            && self.answer_version >= 1
            && self.corrected == (self.answer_version > 1)
            && self.answer_file.len() <= 64
            && self.answer_file.starts_with(&prefix)
            && self.answer_file.ends_with(".yaml")
            && !self.answer_file.contains('/')
            && is_sha256(&self.answer_sha256)
            && is_sha256(&self.decision_sha256)
            && self
                .auto_countdown_seconds
                .is_none_or(|s| self.answer_version == 1 && (3..=120).contains(&s))
    }
}

/// A verified `decision.answered` record: when it was recorded, and its data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredRecord {
    /// Milliseconds since the epoch.
    pub ts: i64,
    #[serde(flatten)]
    pub data: AnsweredData,
}

/// Where an answer version came from, as far as this machine can tell (D-159). The decision UI (T-M7-03, T-M7-04)
/// words it as the protocol spec §8 says: `kodare` → "Answered in Kodare" ("Answered automatically by Claude Code"
/// when the file's `answered_by` is `claude_auto`: Kodare wrote the accepted proposal, D-165); `external` → "External
/// — no Kodare record on this machine" with "Written by hand or by an agent, or answered in Kodare on another machine
/// or in another copy of the project." `answered_by` alone is a claim and never shown as provenance.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Provenance {
    /// This machine's authenticated record matches the file's bytes.
    Kodare,
    /// No such record here.
    External,
}

/// Lower-case hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The provenance of an answer file whose bytes hash to `answer_sha256`, by the records of
/// [`Activity::answer_records`].
pub fn provenance(records: &HashMap<String, AnsweredRecord>, answer_sha256: &str) -> Provenance {
    if records.contains_key(&answer_sha256.to_ascii_lowercase()) {
        Provenance::Kodare
    } else {
        Provenance::External
    }
}

/// The verified `decision.answered` records of the project at `root`, by answer SHA-256 (the earliest when the same
/// bytes were recorded twice): from `activity.1.jsonl`, `activity.jsonl` and `answers.jsonl`, each line checked with
/// `key` as for display. Unreadable files, lines of another key and malformed data are left out.
pub fn answer_records(root: &Path, key: &Key) -> HashMap<String, AnsweredRecord> {
    let mut out: HashMap<String, AnsweredRecord> = HashMap::new();
    let Ok(dir) = open_kodare(root) else {
        return out;
    };
    let latest = now_ms() + FUTURE_SLACK_MS;
    for (name, limit) in [
        (ROTATED, 2 * MAX_BYTES),
        (FILE, 2 * MAX_BYTES),
        (ANSWERS_FILE, 2 * ANSWERS_MAX_BYTES),
    ] {
        let _ = each_line(&dir, name, limit, |line| {
            let Some(Ok(e)) = key.verify(line) else {
                return;
            };
            if e.source != EventSource::Kodare
                || e.kind != DECISION_ANSWERED
                || e.ts <= 0
                || e.ts > latest
            {
                return;
            }
            let Ok(data) = serde_json::from_value::<AnsweredData>(e.data) else {
                return;
            };
            if !data.valid() {
                return;
            }
            let record = AnsweredRecord { ts: e.ts, data };
            match out.get(&record.data.answer_sha256) {
                Some(seen) if seen.ts <= record.ts => {}
                _ => {
                    out.insert(record.data.answer_sha256.clone(), record);
                }
            }
        });
    }
    out
}

/// The managed recorder: serialises appends, holds the key and keeps the previous session poll for observations.
/// Clones share it. `Default` uses a key for this run only (tests); the app uses [`Activity::load`].
#[derive(Clone)]
pub struct Activity {
    inner: Arc<Inner>,
}

struct Inner {
    key: Key,
    lock: Mutex<()>,
    sessions: Mutex<Option<Observed>>,
}

impl Default for Activity {
    fn default() -> Self {
        Self::with_key(Key::random())
    }
}

impl Activity {
    pub fn with_key(key: Key) -> Self {
        Self {
            inner: Arc::new(Inner {
                key,
                lock: Mutex::new(()),
                sessions: Mutex::new(None),
            }),
        }
    }

    /// With the key from Kodare's config folder; without one, a key for this run (its events are not shown after a
    /// restart) and a note on stderr.
    pub fn load(config_dir: Option<&Path>) -> Self {
        match config_dir.map(Key::load_or_create) {
            Some(Ok(key)) => Self::with_key(key),
            other => {
                let why = match other {
                    Some(Err(e)) => e.to_string(),
                    _ => "no config folder".to_owned(),
                };
                eprintln!(
                    "kodare: activity key not available ({why}); events are kept for this run only"
                );
                Self::default()
            }
        }
    }

    pub fn key(&self) -> &Key {
        &self.inner.key
    }

    /// Appends `event` to the project at `root`; a failure is reported on stderr, never returned.
    pub fn record(&self, root: &Path, event: &Event) {
        let _guard = self.inner.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = append(root, &self.inner.key, event) {
            eprintln!(
                "kodare: activity event {} not recorded in {}: {e}",
                event.kind,
                root.display()
            );
        }
    }

    /// Records an answer given through Kodare's UI (T-DEC-05; called by the answer command, T-M6-04, after the
    /// exclusive create succeeded): `decision.answered` in `activity.jsonl` and in the never-rotated `answers.jsonl`.
    /// Never fails the answer: a failed append is reported on stderr and the answer then shows as external. Malformed
    /// data is not recorded.
    pub fn record_answer(&self, root: &Path, data: &AnsweredData) {
        if !data.valid() {
            eprintln!("kodare: decision.answered not recorded: malformed record");
            return;
        }
        let Ok(json) = serde_json::to_value(data) else {
            return;
        };
        let event = Event::new(EventSource::Kodare, DECISION_ANSWERED, json);
        let _guard = self.inner.lock.lock().unwrap_or_else(|e| e.into_inner());
        let written = append(root, &self.inner.key, &event).and_then(|()| {
            let line = self.inner.key.line(&event)?;
            append_line(root, &line, ANSWERS_FILE, None, ANSWERS_MAX_BYTES)
        });
        if let Err(e) = written {
            eprintln!(
                "kodare: decision.answered for {} not recorded in {}: {e}",
                data.answer_file,
                root.display()
            );
        }
    }

    /// [`answer_records`] with this install's key.
    pub fn answer_records(&self, root: &Path) -> HashMap<String, AnsweredRecord> {
        answer_records(root, &self.inner.key)
    }

    /// Records the changes since the previous poll of the live sessions (`roots`: the open projects).
    pub fn observe_sessions(&self, sessions: &[Session], roots: &[(String, PathBuf)]) {
        let now = Observed::of(sessions, roots);
        let changes = {
            let mut prev = self
                .inner
                .sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let changes = prev
                .as_ref()
                .map(|p| observe(p, &now, now_ms()))
                .unwrap_or_default();
            *prev = Some(now);
            changes
        };
        for (project, event) in changes {
            if let Some((_, root)) = roots.iter().find(|(id, _)| *id == project) {
                self.record(root, &event);
            }
        }
    }
}

/// What one poll of the live sessions saw: per open project, its sessions by identity.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Observed {
    pub projects: HashSet<String>,
    pub sessions: HashMap<String, HashMap<String, Seen>>,
}

/// The parts of a session an observation reports. Not its name: Claude Code may have generated it (REQ-WS-06,
/// F-M12-A-03).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub id: Option<String>,
    pub session_id: Option<String>,
    pub kind: Option<String>,
    pub state: Option<String>,
    pub status: Option<String>,
}

/// A session's identity across polls: the background job id, else the session id, else the process id.
fn identity(s: &Session) -> Option<String> {
    s.id.as_ref()
        .map(|i| format!("job:{i}"))
        .or_else(|| s.session_id.as_ref().map(|i| format!("session:{i}")))
        .or_else(|| s.pid.map(|p| format!("pid:{p}")))
}

impl Observed {
    pub fn of(sessions: &[Session], roots: &[(String, PathBuf)]) -> Self {
        let mut o = Observed {
            projects: roots.iter().map(|(id, _)| id.clone()).collect(),
            sessions: HashMap::new(),
        };
        for s in sessions {
            let Some(key) = identity(s) else { continue };
            for p in &s.projects {
                o.sessions.entry(p.clone()).or_default().insert(
                    key.clone(),
                    Seen {
                        id: s.id.clone(),
                        session_id: s.session_id.clone(),
                        kind: s.kind.clone(),
                        state: s.state.clone(),
                        status: s.status.clone(),
                    },
                );
            }
        }
        o
    }
}

fn seen_data(s: &Seen) -> serde_json::Map<String, serde_json::Value> {
    let mut m = serde_json::Map::new();
    m.insert("observed".into(), true.into());
    let mut put = |k: &str, v: &Option<String>| {
        if let Some(v) = v {
            m.insert(k.into(), text(v).into());
        }
    };
    put("id", &s.id);
    put("sessionId", &s.session_id);
    put("sessionKind", &s.kind);
    put("state", &s.state);
    put("status", &s.status);
    m
}

/// The observations between two polls (AC-M12-02): per project, a session that appeared, changed state or status,
/// or disappeared. A project not open at the previous poll gets no observations yet (its sessions are its baseline),
/// and a project closed since gets none. Sorted for a stable order.
pub fn observe(prev: &Observed, now: &Observed, ts: i64) -> Vec<(String, Event)> {
    let empty = HashMap::new();
    let mut out = Vec::new();
    let mut projects: Vec<&String> = now
        .projects
        .iter()
        .filter(|p| prev.projects.contains(*p))
        .collect();
    projects.sort();
    for project in projects {
        let before = prev.sessions.get(project).unwrap_or(&empty);
        let after = now.sessions.get(project).unwrap_or(&empty);
        let mut keys: Vec<&String> = before.keys().chain(after.keys()).collect();
        keys.sort();
        keys.dedup();
        for key in keys {
            let (kind, data) = match (before.get(key), after.get(key)) {
                (None, Some(a)) => ("session.appeared", seen_data(a)),
                (Some(b), None) => ("session.disappeared", seen_data(b)),
                (Some(b), Some(a)) if b.state != a.state || b.status != a.status => {
                    let mut d = seen_data(a);
                    let mut was = serde_json::Map::new();
                    if let Some(v) = &b.state {
                        was.insert("state".into(), text(v).into());
                    }
                    if let Some(v) = &b.status {
                        was.insert("status".into(), text(v).into());
                    }
                    d.insert("before".into(), was.into());
                    ("session.changed", d)
                }
                _ => continue,
            };
            out.push((
                project.clone(),
                Event {
                    version: VERSION,
                    ts,
                    source: EventSource::Session,
                    kind: kind.into(),
                    data: data.into(),
                },
            ));
        }
    }
    out
}

/// At most this many stored events per source are sent to the widget (the newest).
pub const MAX_SHOWN: usize = 1000;
/// Git commits shown in the Activity stream (AC-M12-03).
pub const GIT_COMMITS: usize = 100;

/// What the Activity widget shows (`activity_read`, T-M12-02).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityView {
    /// The newest stored events, oldest first.
    pub events: Vec<Event>,
    pub skipped: usize,
    pub other_version: usize,
    /// The last commits (None with `git_error`).
    pub git: Option<crate::git::GitLog>,
    pub git_error: Option<String>,
    /// `<aiws>/worklog/worklog.md` with its root (the project's, or the AI workspace's outside it, T-M5-06) when it is
    /// a file there; None: "No worklog".
    pub worklog: Option<FileRef>,
}

/// The project's Activity with its AI workspace's files read under `aiws` (None: it cannot be read): stored events,
/// the last Git commits, the worklog.
pub fn view(root: &Path, aiws: Option<&Base>, key: &Key) -> ActivityView {
    let read = read(root, key);
    let (git, git_error) = match crate::git::log(root, crate::git::LogRange::Last(GIT_COMMITS)) {
        Ok(log) => (Some(log), None),
        Err(e) => (None, Some(e.0)),
    };
    ActivityView {
        events: read.events,
        skipped: read.skipped,
        other_version: read.other_version,
        git,
        git_error,
        worklog: aiws.and_then(|b| {
            b.file(&Path::new(crate::worklog::WORKLOG_DIR).join(crate::worklog::WORKLOG_NAME))
        }),
    }
}

#[tauri::command]
pub async fn activity_read(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, Activity>,
    id: String,
) -> crate::error::AppResult<ActivityView> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let activity = activity.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        view(&root, ctx.base.as_ref(), activity.key())
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))
}

// --- The producers (T-M12-01), as functions the commands call and the tests reach (F-M12-Q-01). ---

/// A document write: recorded as `document.saved {path}` when it saved (a conflict wrote nothing).
pub fn record_write(
    activity: &Activity,
    root: &Path,
    path: &str,
    outcome: &crate::fs::write::WriteOutcome,
) {
    record_write_in(activity, root, RootKind::Project, path, outcome);
}

/// [`record_write`] for a file under `kind` of the project at `root`: a file in the AI workspace outside the project
/// is recorded in the project's Activity with `root: "aiWorkspace"` (T-M5-02), so its path is not taken for a
/// project path.
pub fn record_write_in(
    activity: &Activity,
    root: &Path,
    kind: RootKind,
    path: &str,
    outcome: &crate::fs::write::WriteOutcome,
) {
    if matches!(outcome, crate::fs::write::WriteOutcome::Saved { .. }) {
        let data = if kind.is_project() {
            serde_json::json!({ "path": text(path) })
        } else {
            serde_json::json!({ "path": text(path), "root": kind })
        };
        let event = Event::new(EventSource::Kodare, "document.saved", data);
        activity.record(root, &event);
    }
}

/// A done Jira transition: recorded in `project` when it is an open project (`root_of` answers None otherwise).
pub fn record_transition(
    activity: &Activity,
    root_of: impl Fn(&str) -> Option<PathBuf>,
    project: Option<&str>,
    key: &str,
    id: &str,
    to: Option<&str>,
) {
    if let Some(root) = project.and_then(root_of) {
        let event = Event::new(
            EventSource::Kodare,
            "jira.transition",
            crate::jira::transition_data(key, id, to),
        );
        activity.record(&root, &event);
    }
}

/// An `agents_list` answer: only the live list (`all` false) is observed; the list with completed jobs would make
/// every finished job "appear" and "disappear" (D-083).
pub fn observe_answer(
    activity: &Activity,
    all: bool,
    sessions: &[Session],
    roots: &[(String, PathBuf)],
) {
    if !all {
        activity.observe_sessions(sessions, roots);
    }
}
