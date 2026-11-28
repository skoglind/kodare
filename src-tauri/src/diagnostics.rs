//! Local diagnostics (REQ-DIAG-01, D-131 J10, D-154): a small log of unexpected errors and "Copy diagnostics".
//!
//! - **The log** is `$XDG_STATE_HOME/kodare/kodare.log` (absolute only), else `$HOME/.local/state/kodare/kodare.log`;
//!   the folder is created private (0700) and the file 0600. Only unexpected errors are written: a Rust panic (the
//!   hook from [`install_panic_hook`]) and an unhandled error or rejected promise in the window (`diagnostics_log`).
//!   One entry is one line (`<UTC time> <source>: <message>`), at most [`MAX_ENTRY_CHARS`] characters, redacted
//!   ([`redact`]) before it is written. When the file has reached [`MAX_LOG_BYTES`] it becomes `kodare.log.1` (the
//!   previous one is dropped), so the log never takes more than twice that.
//! - **The report** (`diagnostics_report`) is plain text the user sees in full before anything is copied: Kodare's
//!   version, the system (distribution, kernel, architecture, desktop session) and the last [`REPORT_ENTRIES`] log
//!   entries — redacted once more. No project file contents, no settings, no environment dump.
//! - **Nothing is sent anywhere:** there is no telemetry and no upload; the user copies the text and decides where it
//!   goes.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use regex::Regex;

/// The log file's name in Kodare's state folder.
pub const LOG_NAME: &str = "kodare.log";
/// The rotated previous log.
pub const OLD_LOG_NAME: &str = "kodare.log.1";
/// The size at which the log is rotated.
pub const MAX_LOG_BYTES: u64 = 256 * 1024;
/// The longest entry kept (characters); a longer message is cut and marked.
pub const MAX_ENTRY_CHARS: usize = 4000;
/// How many of the newest entries a report holds.
pub const REPORT_ENTRIES: usize = 50;

/// The log in one folder. Appends are serialised, so concurrent entries never interleave.
#[derive(Debug)]
pub struct Log {
    dir: PathBuf,
    home: Option<String>,
    lock: Mutex<()>,
}

impl Log {
    /// The log for this user (`$XDG_STATE_HOME/kodare`, else `$HOME/.local/state/kodare`); None without either.
    pub fn system() -> Option<Self> {
        Self::from_env(
            std::env::var_os("XDG_STATE_HOME").map(PathBuf::from),
            std::env::var_os("HOME").map(PathBuf::from),
        )
    }

    pub fn from_env(state_home: Option<PathBuf>, home: Option<PathBuf>) -> Option<Self> {
        let home = home.filter(|p| p.is_absolute());
        let state = match state_home.filter(|p| p.is_absolute()) {
            Some(p) => p,
            None => home.as_ref()?.join(".local/state"),
        };
        Some(Self::new(
            state.join("kodare"),
            home.and_then(|h| h.to_str().map(str::to_owned)),
        ))
    }

    /// A log in `dir`; `home` is the home directory that [`redact`] replaces with `~`.
    pub fn new(dir: PathBuf, home: Option<String>) -> Self {
        Log {
            dir,
            home,
            lock: Mutex::new(()),
        }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(LOG_NAME)
    }

    pub fn home(&self) -> Option<&str> {
        self.home.as_deref()
    }

    /// Appends one entry from `source` (`panic`, `window`), redacted and on one line, with the current time.
    pub fn append(&self, source: &str, message: &str) -> io::Result<()> {
        self.append_at(SystemTime::now(), source, message)
    }

    pub fn append_at(&self, at: SystemTime, source: &str, message: &str) -> io::Result<()> {
        let line = format!(
            "{} {}: {}\n",
            utc_stamp(at),
            one_line(source, 32),
            one_line(&redact(message, self.home()), MAX_ENTRY_CHARS)
        );
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.dir)?;
        let path = self.path();
        if fs::metadata(&path).is_ok_and(|m| m.len() >= MAX_LOG_BYTES) {
            fs::rename(&path, self.dir.join(OLD_LOG_NAME))?;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)?;
        file.write_all(line.as_bytes())
    }

    /// The newest `n` entries, oldest first (the rotated file's included); none when there is no log.
    pub fn tail(&self, n: usize) -> Vec<String> {
        let mut lines: Vec<String> = Vec::new();
        for name in [OLD_LOG_NAME, LOG_NAME] {
            if let Ok(bytes) = fs::read(self.dir.join(name)) {
                lines.extend(
                    String::from_utf8_lossy(&bytes)
                        .lines()
                        .filter(|l| !l.is_empty())
                        .map(str::to_owned),
                );
            }
        }
        let skip = lines.len().saturating_sub(n);
        lines.split_off(skip)
    }
}

/// `message` on one line (line breaks become ` | `), at most `max` characters.
fn one_line(message: &str, max: usize) -> String {
    let joined = message
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" | ");
    if joined.chars().count() <= max {
        return joined;
    }
    let mut cut: String = joined.chars().take(max).collect();
    cut.push_str(" …[cut]");
    cut
}

/// `YYYY-MM-DDTHH:MM:SSZ` for `at` (UTC).
pub fn utc_stamp(at: SystemTime) -> String {
    let secs = at
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn token_patterns() -> &'static [(Regex, &'static str)] {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            // Known token shapes: GitHub, Anthropic, Atlassian, AWS, Slack.
            (
                r"\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{10,}",
                "[redacted]",
            ),
            (r"\bsk-ant-[A-Za-z0-9_-]{10,}", "[redacted]"),
            (r"\bATATT[A-Za-z0-9_=-]{10,}", "[redacted]"),
            (r"\bAKIA[0-9A-Z]{16}\b", "[redacted]"),
            (r"\bxox[abposr]-[A-Za-z0-9-]{10,}", "[redacted]"),
            // Credentials in headers, URLs and key=value pairs.
            (
                r"(?i)\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}",
                "$1 [redacted]",
            ),
            (r"://[^/@\s]+@", "://[redacted]@"),
            (
                r#"(?i)\b((?:access_?|api_?|auth_?|refresh_?)?(?:token|password|passwd|secret|api_?key)["']?\s*[:=]\s*["']?)[^\s"',;&]+"#,
                "$1[redacted]",
            ),
            // Any other long opaque string (a git commit id, 40 hex digits, stays).
            (r"[A-Za-z0-9_+=-]{41,}", "[redacted]"),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).expect("valid redaction pattern"), r))
        .collect()
    })
}

/// `text` without secrets and home paths: known token shapes, credentials in headers / URLs / `key=value` pairs and
/// long opaque strings become `[redacted]`; the home directory `home` becomes `~` and any other `/home/<name>`
/// becomes `/home/<user>`.
pub fn redact(text: &str, home: Option<&str>) -> String {
    let mut out = text.to_owned();
    if let Some(h) = home
        .map(|h| h.trim_end_matches('/'))
        .filter(|h| h.len() > 1)
    {
        out = out.replace(h, "~");
    }
    static OTHER_HOME: OnceLock<Regex> = OnceLock::new();
    let other_home = OTHER_HOME.get_or_init(|| Regex::new(r"/home/[^/\s:]+").expect("valid"));
    out = other_home.replace_all(&out, "/home/<user>").into_owned();
    for (re, with) in token_patterns() {
        out = re.replace_all(&out, *with).into_owned();
    }
    out
}

/// The system facts a report names; read from the machine by [`System::read`].
#[derive(Debug, Clone, Default, PartialEq)]
pub struct System {
    pub os: String,
    pub kernel: String,
    pub arch: String,
    pub desktop: String,
}

impl System {
    pub fn read() -> Self {
        let os = fs::read_to_string("/etc/os-release")
            .ok()
            .and_then(|t| os_name(&t))
            .unwrap_or_else(|| "unknown".into());
        let kernel = fs::read_to_string("/proc/sys/kernel/osrelease")
            .map(|k| k.trim().to_owned())
            .unwrap_or_else(|_| "unknown".into());
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let desktop = format!(
            "{} ({})",
            var("XDG_CURRENT_DESKTOP").unwrap_or_else(|| "unknown desktop".into()),
            var("XDG_SESSION_TYPE").unwrap_or_else(|| "unknown session".into())
        );
        System {
            os,
            kernel,
            arch: std::env::consts::ARCH.into(),
            desktop,
        }
    }
}

/// `PRETTY_NAME` (else `NAME` + `VERSION_ID`) from the text of `/etc/os-release`.
pub fn os_name(os_release: &str) -> Option<String> {
    let value = |key: &str| {
        os_release.lines().find_map(|l| {
            l.strip_prefix(key)
                .and_then(|r| r.strip_prefix('='))
                .map(|v| v.trim().trim_matches('"').to_owned())
                .filter(|v| !v.is_empty())
        })
    };
    value("PRETTY_NAME").or_else(|| {
        let name = value("NAME")?;
        Some(match value("VERSION_ID") {
            Some(v) => format!("{name} {v}"),
            None => name,
        })
    })
}

/// The text "Copy diagnostics" shows and copies: `version` (from the window: version, build, commit), the system and
/// the newest log entries, redacted as a whole.
pub fn report(log: Option<&Log>, version: &str, system: &System) -> String {
    let mut out = String::new();
    out.push_str("Kodare diagnostics (copied by you; Kodare sends nothing by itself)\n\n");
    out.push_str(&format!("Version: {}\n", one_line(version, 200)));
    out.push_str(&format!("System: {}\n", system.os));
    out.push_str(&format!("Kernel: {} ({})\n", system.kernel, system.arch));
    out.push_str(&format!("Desktop: {}\n", system.desktop));
    out.push_str(&format!("Tauri: {}\n", tauri::VERSION));
    match log {
        None => out.push_str("\nNo log: neither XDG_STATE_HOME nor HOME is set.\n"),
        Some(log) => {
            let entries = log.tail(REPORT_ENTRIES);
            out.push_str(&format!(
                "\nLog: {} — {}\n",
                log.path().display(),
                if entries.is_empty() {
                    "no errors recorded".to_owned()
                } else {
                    format!("the newest {} entries", entries.len())
                }
            ));
            for e in entries {
                out.push_str(&e);
                out.push('\n');
            }
        }
    }
    redact(&out, log.and_then(Log::home))
}

static LOG: OnceLock<Option<Arc<Log>>> = OnceLock::new();

/// The process's log ([`Log::system`]), shared by the panic hook and the commands.
pub fn log() -> Option<Arc<Log>> {
    LOG.get_or_init(|| Log::system().map(Arc::new)).clone()
}

/// Writes every panic to `log` (with the thread and the place), then runs the hook that was there before (which
/// prints it to stderr). Writing never panics itself.
pub fn install_panic_hook(log: Option<Arc<Log>>) {
    let Some(log) = log else { return };
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "(no message)".into());
        let place = info
            .location()
            .map(|l| format!(" at {}:{}", l.file(), l.line()))
            .unwrap_or_default();
        let thread = std::thread::current();
        let name = thread.name().unwrap_or("unnamed");
        let _ = log.append("panic", &format!("thread '{name}'{place}: {payload}"));
        previous(info);
    }));
}

/// An unhandled error or rejected promise in the window (REQ-DIAG-01): one entry from `window`. Failing to write is
/// reported to stderr only (the window has nothing better to do with it).
#[tauri::command]
pub fn diagnostics_log(message: String) {
    if let Some(log) = log() {
        if let Err(e) = log.append("window", &message) {
            eprintln!(
                "kodare: cannot write the diagnostics log {}: {e}",
                log.path().display()
            );
        }
    }
}

/// The text "Copy diagnostics" shows before it is copied (REQ-DIAG-01); `version` is the window's build line.
#[tauri::command]
pub async fn diagnostics_report(version: String) -> String {
    let log = log();
    tauri::async_runtime::spawn_blocking(move || report(log.as_deref(), &version, &System::read()))
        .await
        .unwrap_or_else(|e| format!("Kodare diagnostics could not be gathered: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::time::Duration;

    /// Fake secrets and home folders are put together at run time, so the source itself holds none of the shapes
    /// the export check and secret scanners look for.
    fn fake(parts: &[&str]) -> String {
        parts.concat()
    }

    fn canary() -> String {
        fake(&["ghp", "_CANARYcanary0123456789abcdefABCDEF"])
    }

    #[test]
    fn locates_the_log_like_the_xdg_spec() {
        let at = |s: Option<&str>, h: Option<&str>| {
            Log::from_env(s.map(PathBuf::from), h.map(PathBuf::from)).map(|l| l.path())
        };
        assert_eq!(
            at(Some("/s"), Some("/h")),
            Some(PathBuf::from("/s/kodare/kodare.log"))
        );
        assert_eq!(
            at(Some("rel"), Some("/h")),
            Some(PathBuf::from("/h/.local/state/kodare/kodare.log"))
        );
        assert_eq!(at(None, None), None);
        assert_eq!(at(None, Some("rel")), None);
    }

    #[test]
    fn formats_utc_stamps() {
        assert_eq!(utc_stamp(UNIX_EPOCH), "1970-01-01T00:00:00Z");
        let t = UNIX_EPOCH + Duration::from_secs(1_795_869_045);
        assert_eq!(utc_stamp(t), "2026-11-28T12:30:45Z");
        let leap = UNIX_EPOCH + Duration::from_secs(951_782_400);
        assert_eq!(utc_stamp(leap), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn redacts_tokens_credentials_and_home_paths() {
        let alice = fake(&["/home", "/alice"]);
        let home = Some(alice.as_str());
        let cases = [
            (canary(), "[redacted]"),
            (
                fake(&["key sk-", "ant-api03-abcdefghijklmnop end"]),
                "key [redacted] end",
            ),
            (
                "Authorization: Bearer abc.def.ghi123".into(),
                "Authorization: Bearer [redacted]",
            ),
            (
                fake(&["https://user:hunter2", "@example.com/x"]),
                "https://[redacted]@example.com/x",
            ),
            ("token=abc123secret&x=1".into(), "token=[redacted]&x=1"),
            (
                "{\"password\": \"pw-1\"}".into(),
                "{\"password\": \"[redacted]\"}",
            ),
            ("api_key: K1".into(), "api_key: [redacted]"),
            (fake(&["ATA", "TT3xFfGF0abcdefghijkl"]), "[redacted]"),
            (fake(&["AK", "IAABCDEFGHIJKLMNOP"]), "[redacted]"),
            (format!("{alice}/src/p/main.rs:3"), "~/src/p/main.rs:3"),
            (fake(&["/home", "/bob/x"]), "/home/<user>/x"),
        ];
        for (input, want) in cases {
            assert_eq!(redact(&input, home), want, "{input}");
        }
        // A commit id and an ordinary message stay.
        let sha = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(redact(sha, home), sha);
        assert_eq!(redact("cannot read x.txt", home), "cannot read x.txt");
    }

    #[test]
    fn appends_redacted_one_line_entries_privately() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().to_str().unwrap().to_owned();
        let log = Log::new(t.path().join("state/kodare"), Some(home.clone()));
        let at = UNIX_EPOCH + Duration::from_secs(60);
        log.append_at(
            at,
            "window",
            &format!("TypeError: x\n  at {home}/a.js:1\n token {}", canary()),
        )
        .unwrap();
        log.append_at(at, "panic", "boom").unwrap();
        let text = fs::read_to_string(log.path()).unwrap();
        assert_eq!(
            text,
            "1970-01-01T00:01:00Z window: TypeError: x |   at ~/a.js:1 |  token [redacted]\n\
             1970-01-01T00:01:00Z panic: boom\n"
        );
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&log.path()), 0o600);
        assert_eq!(mode(&t.path().join("state/kodare")), 0o700);
        assert_eq!(log.tail(1), vec!["1970-01-01T00:01:00Z panic: boom"]);
    }

    #[test]
    fn cuts_long_entries_and_rotates_the_file() {
        let t = tempfile::tempdir().unwrap();
        let log = Log::new(t.path().to_path_buf(), None);
        log.append("window", &"é".repeat(MAX_ENTRY_CHARS + 10))
            .unwrap();
        let first = fs::read_to_string(log.path()).unwrap();
        assert!(first.trim_end().ends_with("…[cut]"));
        // Fill past the limit: the next entry starts a new file and the full one becomes .1.
        fs::write(log.path(), vec![b'x'; MAX_LOG_BYTES as usize]).unwrap();
        log.append("panic", "after").unwrap();
        assert_eq!(
            fs::metadata(t.path().join(OLD_LOG_NAME)).unwrap().len(),
            MAX_LOG_BYTES
        );
        assert!(fs::read_to_string(log.path())
            .unwrap()
            .ends_with("panic: after\n"));
        // tail() reads both files, oldest first.
        assert_eq!(log.tail(2).len(), 2);
        assert!(log.tail(2)[1].ends_with("panic: after"));
    }

    #[test]
    fn refuses_a_link_in_the_logs_place() {
        let t = tempfile::tempdir().unwrap();
        let log = Log::new(t.path().to_path_buf(), None);
        let target = t.path().join("elsewhere");
        std::os::unix::fs::symlink(&target, log.path()).unwrap();
        assert!(log.append("window", "x").is_err());
        assert!(!target.exists());
    }

    #[test]
    fn reads_the_distribution_name() {
        assert_eq!(
            os_name("NAME=\"Fedora Linux\"\nPRETTY_NAME=\"Fedora Linux 44 (KDE Plasma)\"\n")
                .as_deref(),
            Some("Fedora Linux 44 (KDE Plasma)")
        );
        assert_eq!(
            os_name("NAME=Debian\nVERSION_ID=\"12\"\n").as_deref(),
            Some("Debian 12")
        );
        assert_eq!(os_name("").as_deref(), None);
    }

    #[test]
    fn a_report_holds_the_system_and_the_newest_entries_redacted() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().to_str().unwrap().to_owned();
        let log = Log::new(t.path().join(".local/state/kodare"), Some(home.clone()));
        let system = System {
            os: "Fedora Linux 44".into(),
            kernel: "6.1".into(),
            arch: "x86_64".into(),
            desktop: "KDE (wayland)".into(),
        };
        let empty = report(Some(&log), "0.1.0 · build 1", &system);
        assert!(empty.contains("Version: 0.1.0 · build 1\n"));
        assert!(empty.contains("System: Fedora Linux 44\n"));
        assert!(empty.contains("Kernel: 6.1 (x86_64)\n"));
        assert!(empty.contains("Log: ~/.local/state/kodare/kodare.log — no errors recorded\n"));
        for i in 0..(REPORT_ENTRIES + 5) {
            log.append("window", &format!("error {i}")).unwrap();
        }
        let full = report(Some(&log), &format!("v {} {home}", canary()), &system);
        assert!(!full.contains(&canary()) && !full.contains(&home));
        assert!(full.contains("the newest 50 entries"));
        assert!(!full.contains("window: error 4\n") && full.contains("window: error 5\n"));
        assert!(full.ends_with(&format!("window: error {}\n", REPORT_ENTRIES + 4)));
        assert!(report(None, "v", &system).contains("No log"));
    }
}
