//! Local diagnostics.
//! - The log (`$XDG_STATE_HOME/kodare/kodare.log`, else under `$HOME/.local/state`; 0600 in a 0700
//!   folder) takes only unexpected errors: a panic, an unhandled error in the window, a handled
//!   problem a bug report needs ([`log_warning`]). One line each, redacted before it is written; the file
//!   is rotated once.
//! - The report is shown to the user in full before it is copied, and redacted once more: no file
//!   contents, no settings, no environment.
//! - Nothing is ever sent.

use kodare_core::files::{self, Links};
use kodare_core::sync::lock;
use kodare_core::time::{now_ms, rfc3339_utc};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;

use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use kodare_core::platform::os::OpenOptionsExt;
use kodare_core::platform::sys;

use regex::Regex;

/// In Kodare's state folder.
pub const LOG_NAME: &str = "kodare.log";
pub const OLD_LOG_NAME: &str = "kodare.log.1";
pub const MAX_LOG_BYTES: u64 = 256 * 1024;
/// Characters; a longer message is cut and marked.
pub const MAX_ENTRY_CHARS: usize = 4000;
/// The newest ones.
pub const REPORT_ENTRIES: usize = 50;

/// Appends are serialised, so entries never interleave.
#[derive(Debug)]
pub struct Log {
    dir: PathBuf,
    home: Option<String>,
    lock: Mutex<()>,
}

impl Log {
    /// None without a state or home folder.
    pub fn system() -> Option<Self> {
        let home = crate::xdg::home().and_then(|h| h.to_str().map(str::to_owned));
        Some(Self::new(crate::xdg::state_dir()?, home))
    }

    /// [`redact`] replaces `home` with `~`.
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

    /// Redacted, on one line, with the current time.
    pub fn append(&self, source: &str, message: &str) -> io::Result<()> {
        self.append_at(SystemTime::now(), source, message)
    }

    pub fn append_at(&self, at: SystemTime, source: &str, message: &str) -> io::Result<()> {
        let line = format!(
            "{} {}: {}\n",
            rfc3339_utc(at),
            one_line(source, 32),
            one_line(&redact(message, self.home()), MAX_ENTRY_CHARS)
        );
        let _held = lock(&self.lock);
        files::create_private_dir(&self.dir)?;
        let path = self.path();
        if fs::metadata(&path).is_ok_and(|m| m.len() >= MAX_LOG_BYTES) {
            fs::rename(&path, self.dir.join(OLD_LOG_NAME))?;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(sys::O_NOFOLLOW)
            .open(&path)?;
        // Windows opens a link itself rather than refusing it: only a plain file is written to.
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("{} is not a plain file", path.display()),
            ));
        }
        file.write_all(line.as_bytes())
    }

    /// Oldest first, the rotated file's included.
    pub fn tail(&self, n: usize) -> Vec<String> {
        let mut lines: Vec<String> = Vec::new();
        for name in [OLD_LOG_NAME, LOG_NAME] {
            if let Ok(bytes) = files::read(&self.dir.join(name), Links::Refuse, 4 * MAX_LOG_BYTES) {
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

/// Lines are joined with ` | `; at most `max` characters.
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
            // Any other long opaque string; a commit id (40 hex digits) stays.
            (r"[A-Za-z0-9_+=-]{41,}", "[redacted]"),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).expect("valid redaction pattern"), r))
        .collect()
    })
}

/// `home` as a whole path: not the start of another's (`/home/al` in `/home/alice`).
fn without_home(text: &str, home: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(home) {
        let after = &rest[at + home.len()..];
        let goes_on = after.starts_with(|c: char| c.is_alphanumeric() || "_-.@$ ".contains(c));
        out.push_str(&rest[..at]);
        out.push_str(if goes_on { home } else { "~" });
        rest = after;
    }
    out + rest
}

/// Any user's home folder on the three systems, also with the `\\` of JSON. A name with spaces is known on Windows by what
/// follows it.
fn other_homes() -> &'static [(Regex, &'static str)] {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            (r"/home/[^/\s:]+", "/home/<user>"),
            (r"/Users/[^/\s:]+", "/Users/<user>"),
            (
                r#"(?i)\b([a-z]:(?:\\+|/)Users(?:\\+|/))(?:[^\\/:*?"<>|\r\n]+([\\/])|[^\\/\s:*?"<>|]+)"#,
                "$1<user>$2",
            ),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).expect("valid home pattern"), r))
        .collect()
    })
}

/// Secrets become `[redacted]`, `home` becomes `~`, and the name in any other home folder `<user>`.
pub fn redact(text: &str, home: Option<&str>) -> String {
    let mut out = text.to_owned();
    if let Some(h) = home
        .map(|h| h.trim_end_matches(['/', '\\']))
        .filter(|h| h.len() > 1)
    {
        out = without_home(&out, h);
    }
    for (re, with) in other_homes().iter().chain(token_patterns()) {
        out = re.replace_all(&out, *with).into_owned();
    }
    out
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct System {
    pub os: String,
    pub kernel: String,
    pub arch: String,
    pub desktop: String,
    /// [`install_line`].
    pub install: String,
    /// On, or off and why.
    pub web_sandbox: String,
    /// The workaround in force and the rendering variables the environment sets.
    pub rendering: String,
    /// [`startup_line`].
    pub startup: String,
    /// [`memory_line`].
    pub memory: String,
}

impl System {
    pub fn read() -> Self {
        use crate::platform::system;
        let os = system::os_release()
            .and_then(|t| os_name(&t))
            .unwrap_or_else(|| "unknown".into());
        let kernel = system::kernel_release().unwrap_or_else(|| "unknown".into());
        let desktop = system::desktop();
        System {
            os,
            kernel,
            arch: std::env::consts::ARCH.into(),
            desktop,
            install: install_line(crate::install_kind::install_kind()),
            web_sandbox: crate::platform::web_sandbox::state()
                .map(crate::platform::web_sandbox::State::describe)
                .unwrap_or_else(|| "not decided".into()),
            rendering: crate::platform::rendering::report_line(),
            startup: startup_line(READY_MS.get().copied()),
            memory: memory_line(),
        }
    }
}

/// "RPM (Kodare's dnf repository)", ".deb", …
pub fn install_line(kind: crate::install_kind::InstallKind) -> String {
    use crate::install_kind::InstallKind;
    match kind {
        InstallKind::AppImage => "AppImage".into(),
        InstallKind::DnfRepository => "RPM (Kodare's dnf repository)".into(),
        InstallKind::Rpm => "RPM".into(),
        InstallKind::Deb => ".deb".into(),
        InstallKind::MacApp => "macOS app (.dmg)".into(),
        InstallKind::Other => "no package (a build of its own, or copied by hand)".into(),
    }
}

/// Process start to the main window's first paint; set by its first heartbeat.
static READY_MS: OnceLock<u64> = OnceLock::new();
/// A slower start is written to the log.
pub const SLOW_START_MS: u64 = 5_000;

/// The main window's first heartbeat, sent after its first paint. Later calls do nothing.
pub fn note_ready() {
    if READY_MS.get().is_some() {
        return;
    }
    let Some(ms) = process_age_ms() else { return };
    if READY_MS.set(ms).is_ok() && ms > SLOW_START_MS {
        kodare_core::warn::warn(
            "startup",
            &format!("kodare: a slow start: ready in {ms} ms"),
        );
    }
}

/// To the clock tick (10 ms).
pub fn process_age_ms() -> Option<u64> {
    crate::platform::process::own_age_ms()
}

/// Or why there is no number.
pub fn startup_line(ready_ms: Option<u64>) -> String {
    match ready_ms {
        Some(ms) => format!("ready in {ms} ms (process start to the main window's first paint)"),
        None => "not measured (the main window has not painted yet)".into(),
    }
}

/// Resident: this process and the web view's helper processes.
pub fn memory_line() -> String {
    use crate::platform::process;
    let Some(backend) = process::resident_kib(None) else {
        return "unknown".into();
    };
    let (mut web, mut count) = (0u64, 0usize);
    for pid in process::webkit_helpers() {
        if let Some(kib) = process::resident_kib(Some(pid)) {
            web += kib;
            count += 1;
        }
    }
    let mib = |kib: u64| kib.div_ceil(1024);
    format!(
        "Kodare {} MB, {count} WebKit process{} {} MB (resident)",
        mib(backend),
        if count == 1 { "" } else { "es" },
        mib(web)
    )
}

/// `PRETTY_NAME`, else `NAME` and `VERSION_ID`, of `/etc/os-release`.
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

/// `version`: the window's line of version, build and commit. Redacted as a whole.
pub fn report(log: Option<&Log>, version: &str, system: &System) -> String {
    let mut out = String::new();
    out.push_str("Kodare diagnostics (copied by you; Kodare sends nothing by itself)\n\n");
    out.push_str(&format!("Version: {}\n", one_line(version, 200)));
    out.push_str(&format!("System: {}\n", system.os));
    out.push_str(&format!("Kernel: {} ({})\n", system.kernel, system.arch));
    out.push_str(&format!("Desktop: {}\n", system.desktop));
    out.push_str(&format!("Installed as: {}\n", system.install));
    out.push_str(&format!("Web process sandbox: {}\n", system.web_sandbox));
    out.push_str(&format!("Rendering: {}\n", system.rendering));
    out.push_str(&format!("Start-up: {}\n", system.startup));
    out.push_str(&format!("Memory: {}\n", system.memory));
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

pub fn log() -> Option<Arc<Log>> {
    LOG.get_or_init(|| Log::system().map(Arc::new)).clone()
}

/// Every panic with its thread and place, then the hook that was there before. Writing never
/// panics.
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

/// So a repeating failure cannot fill the log; stderr still gets every one.
pub const WARNINGS_PER_HOUR: u32 = 60;

/// The hour, and the warnings written in it.
static WARNED: Mutex<(u64, u32)> = Mutex::new((0, 0));
/// Of the window's own lines.
static TOLD: Mutex<(u64, u32)> = Mutex::new((0, 0));

fn allowed_now(counted: &Mutex<(u64, u32)>) -> bool {
    let now = now_ms().unsigned_abs() / 1000;
    warning_allowed(&mut lock(counted), now)
}

/// `now`: seconds since the epoch. Counts the warning when it is allowed.
pub fn warning_allowed(state: &mut (u64, u32), now: u64) -> bool {
    let hour = now / 3600;
    if state.0 != hour {
        *state = (hour, 0);
    }
    state.1 += 1;
    match state.1.cmp(&WARNINGS_PER_HOUR) {
        std::cmp::Ordering::Less | std::cmp::Ordering::Equal => true,
        std::cmp::Ordering::Greater => false,
    }
}

/// Takes a warning (`kodare_core::warn`) to the log as `backend/<source>`, at most [`WARNINGS_PER_HOUR`].
pub fn log_warning(source: &str, message: &str) {
    if !logs_warnings() {
        return;
    }
    if !allowed_now(&WARNED) {
        return;
    }
    if let Some(log) = log() {
        let text = message.strip_prefix("kodare: ").unwrap_or(message);
        let _ = log.append(&format!("backend/{source}"), text);
    }
}

/// Not in a test build, whose expected failures would fill the developer's own log, unless it is
/// the E2E app, which has a state folder of its own.
fn logs_warnings() -> bool {
    !(cfg!(test) || cfg!(feature = "test-support")) || std::env::var_os("KODARE_DBUS_ID").is_some()
}

/// Of the window, at most [`WARNINGS_PER_HOUR`]. A failure to write goes to stderr only.
#[tauri::command(async)]
pub fn diagnostics_log(message: String) {
    if let Some(log) = log().filter(|_| allowed_now(&TOLD)) {
        if let Err(e) = log.append("window", &message) {
            eprintln!(
                "kodare: cannot write the diagnostics log {}: {e}",
                log.path().display()
            );
        }
    }
}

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

    /// Put together at run time, so the source holds none of the shapes that secret scanners look
    /// for.
    fn fake(parts: &[&str]) -> String {
        parts.concat()
    }

    fn canary() -> String {
        fake(&["ghp", "_CANARYcanary0123456789abcdefABCDEF"])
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
        // Another's home that begins as this one's.
        assert_eq!(
            redact(&fake(&["/home", "/alice2/y and ", "/home", "/alice"]), home),
            "/home/<user>/y and ~"
        );
        assert_eq!(
            redact(&fake(&["/Users", "/bob/x"]), home),
            "/Users/<user>/x"
        );
        let windows = fake(&[r"C:\Users", r"\Al Bo"]);
        for (input, want) in [
            (format!(r"{windows}\src\a.rs:3"), r"~\src\a.rs:3"),
            (fake(&[r"c:\Users", r"\Eve Li\x"]), r"c:\Users\<user>\x"),
            (
                fake(&[r"D:\Users", r"\eve is not there"]),
                r"D:\Users\<user> is not there",
            ),
            (
                fake(&[r#"{"p":"C:\\Users"#, r#"\\eve\\x"}"#]),
                r#"{"p":"C:\\Users\\<user>\\x"}"#,
            ),
        ] {
            assert_eq!(redact(&input, Some(&windows)), want, "{input}");
        }
        // A commit id and an ordinary message stay.
        let sha = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(redact(sha, home), sha);
        assert_eq!(redact("cannot read x.txt", home), "cannot read x.txt");
    }

    #[test]
    fn refuses_a_link_in_the_logs_place() {
        let t = tempfile::tempdir().unwrap();
        let log = Log::new(t.path().to_path_buf(), None);
        let target = t.path().join("elsewhere");
        kodare_core::platform::os::symlink(&target, log.path()).unwrap();
        assert!(log.append("window", "x").is_err());
        assert!(!target.exists());
    }
}
