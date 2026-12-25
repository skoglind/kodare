//! The authenticated line format of a project's Activity files, and where decision answers came
//! from as far as this machine can tell. The `kodare-decision` CLI reads the key ([`Key::load`])
//! but never creates or changes it, and writes no signed line; it only notes an answer given in the
//! chat ([`record_chat_answer`]).

use crate::decisions::model::is_decision_id;
use crate::files;
use crate::fs::beneath;
use crate::platform::os;
use crate::platform::sys::{self, AsFd};
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::hex::hex;
pub use crate::hex::sha256_hex;
use crate::paths::KODARE_DIR;
use crate::time::now_ms;

pub const FILE: &str = "activity.jsonl";
pub const ROTATED: &str = "activity.1.jsonl";
pub const MAX_BYTES: u64 = 1024 * 1024;
/// Lines of another version are skipped by the reader.
pub const VERSION: u32 = 1;
/// A longer line (an event with oversized data) is not written.
pub const MAX_LINE: usize = 16 * 1024;

/// A line of another source fails to parse and is skipped: older versions wrote some.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventSource {
    Kodare,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub version: u32,
    /// Milliseconds since the epoch.
    pub ts: i64,
    pub source: EventSource,
    /// `document.saved`, `jira.transition`, `decision.answered`, …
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

/// HMAC-SHA256, kept in Kodare's config folder (0600) and never in the project: a line a repository
/// ships is not shown.
#[derive(Clone)]
pub struct Key([u8; 32]);

pub const KEY_FILE: &str = "activity.key";

impl Key {
    pub fn random() -> Self {
        let mut k = [0u8; 32];
        if let Ok(mut f) = fs::File::open("/dev/urandom") {
            let _ = f.read_exact(&mut k);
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

    /// Never creates or tightens the key. Ok(None): there is none. Err: not Kodare's key file (a
    /// link, another size or owner), or others can read or write it, and then it is not believed.
    pub fn load(config_dir: &Path) -> std::io::Result<Option<Self>> {
        let path = config_dir.join(KEY_FILE);
        let mut f = match os::nofollow(OpenOptions::new().read(true), 0o600).open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let meta = f.metadata()?;
        if !meta.is_file() || meta.len() != 32 || !os::private_owner_ok(&meta) {
            return Err(std::io::Error::other(
                "activity.key is not Kodare's key file",
            ));
        }
        if os::mode_of(&meta) & 0o077 != 0 {
            return Err(std::io::Error::other("activity.key is readable by others"));
        }
        let mut k = [0u8; 32];
        f.read_exact(&mut k)?;
        Ok(Some(Key(k)))
    }

    /// Err: the caller then uses a key for this run only.
    pub fn load_or_create(config_dir: &Path) -> std::io::Result<Self> {
        let path = config_dir.join(KEY_FILE);
        match os::nofollow(OpenOptions::new().read(true), 0o600).open(&path) {
            Ok(mut f) => {
                let meta = f.metadata()?;
                if !meta.is_file() || meta.len() > 32 || !os::private_owner_ok(&meta) {
                    return Err(std::io::Error::other(
                        "activity.key is not Kodare's key file",
                    ));
                }
                // A crash or a full disk while it was made: a short key has signed nothing.
                if meta.len() < 32 {
                    drop(f);
                    fs::remove_file(&path)?;
                    return Self::load_or_create(config_dir);
                }
                // Made private on the open file, or not used.
                if os::mode_of(&meta) & 0o077 != 0 {
                    os::set_file_mode(&f, 0o600)
                        .map_err(|e| {
                            std::io::Error::other(format!(
                                "activity.key is readable by others and could not be made private ({e})"
                            ))
                        })?;
                }
                let mut k = [0u8; 32];
                f.read_exact(&mut k)?;
                Ok(Key(k))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                files::create_private_dir(config_dir)?;
                let key = Key::random();
                files::write_new(&path, &key.0, Some(0o600))?;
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
        hex(&outer)
    }

    /// The event's JSON with its `mac` as the last field.
    pub fn line(&self, event: &Event) -> std::io::Result<String> {
        let json = serde_json::to_string(event).map_err(std::io::Error::other)?;
        let mac = self.mac(json.as_bytes());
        Ok(format!("{},\"mac\":\"{mac}\"}}\n", &json[..json.len() - 1]))
    }

    /// None: the `mac` is not this key's, or it is not an event. `Err`: the line's other version.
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
        // The MAC is not secret: a timing difference reveals nothing usable.
        (mac.as_str() == Some(expected.as_str())).then_some(Ok(event))
    }
}

/// A link there is refused.
pub fn open_kodare(root: &Path) -> std::io::Result<crate::platform::sys::OwnedFd> {
    beneath::open_path(
        &root.join(KODARE_DIR),
        sys::O_RDONLY | sys::O_DIRECTORY | sys::O_NOFOLLOW,
    )
}

/// Never waits on a FIFO; a file with more than one link is refused, as a hard link could make the
/// write land in a file elsewhere.
fn open_at(
    dir: &crate::platform::sys::OwnedFd,
    name: &str,
    flags: sys::c_int,
) -> std::io::Result<fs::File> {
    let fd = beneath::open_at(
        dir.as_fd(),
        Path::new(name),
        flags | sys::O_NOFOLLOW | sys::O_NONBLOCK,
        0o600,
    )?;
    let file = fs::File::from(fd);
    let meta = file.metadata()?;
    if !meta.is_file() || beneath::fstat(file.as_fd())?.st_nlink != 1 {
        return Err(std::io::Error::other(format!("{name} is not a plain file")));
    }
    Ok(file)
}

fn rename_at(dir: &crate::platform::sys::OwnedFd, from: &str, to: &str) -> std::io::Result<()> {
    beneath::rename_at(
        dir.as_fd(),
        OsStr::new(from),
        dir.as_fd(),
        OsStr::new(to),
        false,
    )
}

/// The caller serialises appends; `.kodare` must exist.
pub fn append(root: &Path, key: &Key, event: &Event) -> std::io::Result<()> {
    append_line(root, &key.line(event)?, FILE, Some(ROTATED), MAX_BYTES)
}

/// Past `cap` the file is first renamed to `rotated`; without one the append is refused.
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
    let flags = sys::O_RDWR | sys::O_APPEND | sys::O_CREAT;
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
    // A write cut short left no newline: end that line so this record is not glued to it.
    if f.seek(SeekFrom::End(0))? > 0 {
        f.seek(SeekFrom::End(-1))?;
        let mut last = [0u8];
        f.read_exact(&mut last)?;
        if last != *b"\n" {
            return f.write_all(format!("\n{line}").as_bytes());
        }
    }
    f.write_all(line.as_bytes())
}

/// Ok(false): the file does not exist.
pub fn each_line(
    dir: &crate::platform::sys::OwnedFd,
    name: &str,
    limit: u64,
    mut each: impl FnMut(&[u8]),
) -> std::io::Result<bool> {
    let file = match open_at(dir, name, sys::O_RDONLY) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let reader = BufReader::new(file.take(limit));
    for line in reader.split(b'\n') {
        let line = line?;
        if !line.iter().all(|b| b.is_ascii_whitespace()) {
            each(&line);
        }
    }
    Ok(true)
}

/// A stored time later than this far ahead of now is not believed.
pub const FUTURE_SLACK_MS: i64 = 5 * 60 * 1000;

/// Never rotated, so where an answer came from does not age out with the Activity file.
pub const ANSWERS_FILE: &str = "answers.jsonl";
/// Past this size an append is refused and reported, and later answers show as external.
pub const ANSWERS_MAX_BYTES: u64 = 8 * 1024 * 1024;
pub const DECISION_ANSWERED: &str = "decision.answered";

/// The data of a `decision.answered` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredData {
    /// `DEC-NNNNNN`.
    pub decision_id: String,
    /// 1 for `DEC-NNNNNN.answer.yaml`, n for the correction `DEC-NNNNNN.answer.<n>.yaml`.
    pub answer_version: u32,
    pub answer_file: String,
    /// Of the answer file's bytes as written: what the lookup matches.
    pub answer_sha256: String,
    pub decision_sha256: String,
    pub corrected: bool,
    /// Only in records from the time of auto mode; kept so that those signed records still verify.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_countdown_seconds: Option<u32>,
}

fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl AnsweredData {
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

    /// Anything else is neither recorded nor believed.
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsweredRecord {
    /// Milliseconds since the epoch.
    pub ts: i64,
    #[serde(flatten)]
    pub data: AnsweredData,
}

/// Where an answer version came from. The file's own `answered_by` is a claim and never shown as
/// this.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Provenance {
    /// This machine's authenticated record matches the file's bytes.
    Kodare,
    /// Written by `kodare-decision answer` on this machine.
    Chat,
    /// No such record here: written by hand or by an agent, answered on another machine or in a
    /// fresh clone, or edited since.
    External,
}

impl Provenance {
    pub fn or_chat(self, chat: &HashSet<String>, answer_sha256: &str) -> Self {
        match self {
            Provenance::External if chat.contains(&answer_sha256.to_ascii_lowercase()) => {
                Provenance::Chat
            }
            other => other,
        }
    }
}

/// The SHA-256 of each answer given in the chat, one a line, in Kodare's config folder: outside
/// every project, so an answer file that comes with a repository cannot pass for one, and unsigned,
/// so the command needs no [`Key`] to write.
pub const CHAT_ANSWERS_FILE: &str = "chat-answers";

pub fn record_chat_answer(config_dir: &Path, answer_sha256: &str) -> std::io::Result<()> {
    files::create_private_dir(config_dir)?;
    let mut options = OpenOptions::new();
    os::nofollow(options.append(true).create(true), 0o600)
        .open(config_dir.join(CHAT_ANSWERS_FILE))?
        .write_all(format!("{answer_sha256}\n").as_bytes())
}

/// None when the file cannot be read or is not this user's own.
pub fn chat_answers(config_dir: &Path) -> HashSet<String> {
    let path = config_dir.join(CHAT_ANSWERS_FILE);
    let bytes = files::read_own(&path, files::OTHERS, ANSWERS_MAX_BYTES).unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    text.lines().map(str::to_owned).collect()
}

pub fn provenance(records: &HashMap<String, AnsweredRecord>, answer_sha256: &str) -> Provenance {
    if records.contains_key(&answer_sha256.to_ascii_lowercase()) {
        Provenance::Kodare
    } else {
        Provenance::External
    }
}

/// By answer SHA-256, the earliest when the same bytes were recorded twice. Unreadable files, lines
/// of another key and malformed data are left out.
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn event() -> Event {
        Event::new(
            EventSource::Kodare,
            DECISION_ANSWERED,
            serde_json::json!({}),
        )
    }

    #[test]
    fn a_torn_line_does_not_take_the_next_record_with_it() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir(tmp.path().join(KODARE_DIR)).unwrap();
        let file = tmp.path().join(KODARE_DIR).join(FILE);
        fs::write(&file, "{\"version\":1,\"ts").unwrap();
        let key = Key::random();
        append(tmp.path(), &key, &event()).unwrap();
        append(tmp.path(), &key, &event()).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        let good = text.lines().filter(|l| key.verify(l.as_bytes()).is_some());
        assert_eq!(good.count(), 2, "{text}");
    }

    /// The key proves that an answer was given in Kodare: an agent's own must not take its place.
    #[test]
    fn only_a_whole_key_that_nobody_else_can_read_is_used() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("kodare");
        let path = config.join(KEY_FILE);
        assert!(Key::load(&config).unwrap().is_none());
        assert!(!config.exists(), "reading makes none");
        let line = Key::load_or_create(&config)
            .unwrap()
            .line(&event())
            .unwrap();
        let line = line.trim_end().as_bytes();
        let read = Key::load(&config).unwrap().unwrap();
        assert!(read.verify(line).is_some_and(|e| e.is_ok()));
        assert!(Key::random().verify(line).is_none());

        let mode = |mode| fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
        mode(0o640);
        assert!(Key::load(&config).is_err());
        mode(0o600);
        let elsewhere = tmp.path().join("elsewhere");
        fs::rename(&path, &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &path).unwrap();
        assert!(Key::load(&config).is_err());
        // Half written: replaced.
        fs::remove_file(&path).unwrap();
        fs::write(&path, [7u8; 5]).unwrap();
        mode(0o600);
        assert!(Key::load(&config).is_err());
        Key::load_or_create(&config).unwrap();
        assert!(Key::load(&config).unwrap().is_some());
    }
}
