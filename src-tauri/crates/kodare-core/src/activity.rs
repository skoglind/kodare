//! The authenticated record format of a project's Activity files (D-083, D-086) and the provenance of decision
//! answers read from them (T-DEC-05, D-159): the line format, the per-install key, the files opened relative to
//! `<root>/.kodare` without following a link, and the `decision.answered` records. Moved here from the app
//! (`kodare_lib::activity` re-exports it) so the `kodare-decision` CLI can mark answers the same way the decision UI
//! does (T-INV-49, SEC-12, DEC-000013 `cli_provenance`) — read-only: the CLI loads the key with [`Key::load`], which
//! never creates or changes it, and writes no record.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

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
/// Session observations are kept in their own pair of files, so frequent status changes never rotate Kodare's own
/// events out of the budget (F-M12-R-02, D-085).
pub const SESSIONS_FILE: &str = "sessions.jsonl";
pub const SESSIONS_ROTATED: &str = "sessions.1.jsonl";

/// The current and the rotated file of a source.
pub fn files(source: EventSource) -> (&'static str, &'static str) {
    match source {
        EventSource::Kodare => (FILE, ROTATED),
        EventSource::Session => (SESSIONS_FILE, SESSIONS_ROTATED),
    }
}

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

    /// The key in `<config>/activity.key`, read-only (the `kodare-decision` CLI, T-INV-49): never created, never
    /// made private. Ok(None): there is none (Kodare has not run on this machine as this user). Err: it is not
    /// Kodare's key file (a link, another size or owner) or others can read or write it — a key that is not private
    /// is not believed here; Kodare tightens it at its next start (SEC-09).
    pub fn load(config_dir: &Path) -> std::io::Result<Option<Self>> {
        use std::os::unix::fs::MetadataExt;
        let path = config_dir.join(KEY_FILE);
        let mut f = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let meta = f.metadata()?;
        if !meta.is_file() || meta.len() != 32 || meta.uid() != unsafe { libc::geteuid() } {
            return Err(std::io::Error::other(
                "activity.key is not Kodare's key file",
            ));
        }
        if meta.mode() & 0o077 != 0 {
            return Err(std::io::Error::other("activity.key is readable by others"));
        }
        let mut k = [0u8; 32];
        std::io::Read::read_exact(&mut f, &mut k)?;
        Ok(Some(Key(k)))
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
                // Readable or writable by others: made private on the open file, or not used (SEC-09).
                if meta.mode() & 0o077 != 0 {
                    use std::os::unix::fs::PermissionsExt;
                    f.set_permissions(fs::Permissions::from_mode(0o600))
                        .map_err(|e| {
                            std::io::Error::other(format!(
                                "activity.key is readable by others and could not be made private ({e})"
                            ))
                        })?;
                }
                let mut k = [0u8; 32];
                std::io::Read::read_exact(&mut f, &mut k)?;
                Ok(Key(k))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                crate::paths::create_private_dir(config_dir)?;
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
    pub fn verify(&self, line: &[u8]) -> Option<Result<Event, u32>> {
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
pub fn open_kodare(root: &Path) -> std::io::Result<std::os::fd::OwnedFd> {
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
/// (the app's `Activity::record`); `.kodare` must exist (Kodare creates it when the project opens).
pub fn append(root: &Path, key: &Key, event: &Event) -> std::io::Result<()> {
    let (current, rotated) = files(event.source);
    append_line(root, &key.line(event)?, current, Some(rotated), MAX_BYTES)
}

/// Appends a stored line to `<root>/.kodare/<current>`. Past `cap` the file is first renamed to `rotated`, or, for a
/// file that is never rotated (`None`), the append is refused.
pub fn append_line(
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
pub fn each_line(
    dir: &std::os::fd::OwnedFd,
    name: &str,
    limit: u64,
    mut each: impl FnMut(&[u8]),
) -> std::io::Result<bool> {
    let file = match open_at(dir, name, libc::O_RDONLY) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let reader = BufReader::new(std::io::Read::take(file, limit));
    for line in reader.split(b'\n') {
        let line = line?;
        if !line.iter().all(|b| b.is_ascii_whitespace()) {
            each(&line);
        }
    }
    Ok(true)
}

/// A stored time later than this far ahead of now is not believed (F-M12-S-02).
pub const FUTURE_SLACK_MS: i64 = 5 * 60 * 1000;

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
/// [`answer_records`] (the app: `Activity::answer_records`).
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    // T-INV-49: the CLI's read-only key load never creates, tightens or believes a key others can read.
    #[test]
    fn the_read_only_key_load() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("kodare");
        assert!(Key::load(&config).unwrap().is_none());
        assert!(!config.exists(), "load created the config folder");
        let made = Key::load_or_create(&config).unwrap();
        let read = Key::load(&config).unwrap().unwrap();
        let event = Event::new(
            EventSource::Kodare,
            DECISION_ANSWERED,
            serde_json::json!({}),
        );
        let line = made.line(&event).unwrap();
        assert_eq!(read.line(&event).unwrap(), line);
        assert!(read
            .verify(line.trim_end().as_bytes())
            .is_some_and(|e| e.is_ok()));
        assert!(Key::random().verify(line.trim_end().as_bytes()).is_none());

        let path = config.join(KEY_FILE);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let err = Key::load(&config).err().unwrap();
        assert!(err.to_string().contains("readable by others"), "{err}");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        // The app's load tightens it.
        Key::load_or_create(&config).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(Key::load(&config).unwrap().is_some());

        // A link in its place is not followed; a file of another size is not Kodare's key.
        fs::remove_file(&path).unwrap();
        let elsewhere = tmp.path().join("elsewhere");
        fs::write(&elsewhere, [7u8; 32]).unwrap();
        fs::set_permissions(&elsewhere, fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &path).unwrap();
        assert!(Key::load(&config).is_err());
        fs::remove_file(&path).unwrap();
        fs::write(&path, [7u8; 31]).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(Key::load(&config).is_err());
    }
}
