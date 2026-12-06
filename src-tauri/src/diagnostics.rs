//! Local diagnostics (REQ-DIAG-01, D-131 J10, D-154): a small log of unexpected errors and "Copy diagnostics".
//!
//! - **The log** is `$XDG_STATE_HOME/kodare/kodare.log` (absolute only), else `$HOME/.local/state/kodare/kodare.log`;
//!   the folder is created private (0700) and the file 0600. Only unexpected errors are written: a Rust panic (the
//!   hook from [`install_panic_hook`]), an unhandled error or rejected promise in the window (`diagnostics_log`), and
//!   a problem the backend handled but a bug report needs ([`warn`], `backend/<source>`, STAB-04).
//!   One entry is one line (`<UTC time> <source>: <message>`), at most [`MAX_ENTRY_CHARS`] characters, redacted
//!   ([`redact`]) before it is written. When the file has reached [`MAX_LOG_BYTES`] it becomes `kodare.log.1` (the
//!   previous one is dropped), so the log never takes more than twice that.
//! - **The report** (`diagnostics_report`) is plain text the user sees in full before anything is copied: Kodare's
//!   version, the system (distribution, kernel, architecture, desktop session), how long the last start took and how
//!   much memory Kodare's processes hold (T-INV-71, STAB-19, STAB-21) and the last [`REPORT_ENTRIES`] log entries —
//!   redacted once more. No project file contents, no settings, no environment dump.
//! - **Nothing is sent anywhere:** there is no telemetry and no upload; the user copies the text and decides where it
//!   goes.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use kodare_core::platform::os::{DirBuilderExt, OpenOptionsExt};
use kodare_core::platform::sys;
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
        Self::from_env(crate::xdg::base_var("XDG_STATE_HOME"), crate::xdg::home())
    }

    pub fn from_env(state_home: Option<PathBuf>, home: Option<PathBuf>) -> Option<Self> {
        let home = home.filter(|p| p.is_absolute());
        let state = match state_home.filter(|p| p.is_absolute()) {
            Some(p) => p,
            // Per component: the report shows this path, with Windows' own separators there (TASK-000132).
            None => home.as_ref()?.join(".local").join("state"),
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
            .custom_flags(sys::O_NOFOLLOW)
            .open(&path)?;
        // Windows opens a link at the name itself rather than refusing it (`OpenOptionsExt::custom_flags`): only a
        // plain file is written to (TASK-000132).
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("{} is not a plain file", path.display()),
            ));
        }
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
    /// How this Kodare was installed ([`install_line`], TASK-000045): the package, or the Flatpak and its runtime.
    pub install: String,
    /// WebKit's web-process sandbox (T-INV-29): on, off and why.
    pub web_sandbox: String,
    /// WebKit's rendering (T-INV-72): the workaround in force and the rendering variables the environment sets.
    pub rendering: String,
    /// How long this start took to the main window's first paint ([`startup_line`], T-INV-71, STAB-21).
    pub startup: String,
    /// The resident memory of Kodare's processes ([`memory_line`], T-INV-71, STAB-19).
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
            install: install_line(
                crate::update_check::install_kind(),
                system::flatpak_info().as_deref(),
            ),
            web_sandbox: crate::platform::web_sandbox::state()
                .map(crate::platform::web_sandbox::State::describe)
                .unwrap_or_else(|| "not decided".into()),
            rendering: crate::platform::rendering::report_line(),
            startup: startup_line(READY_MS.get().copied()),
            memory: memory_line(),
        }
    }
}

/// "Flatpak, runtime org.gnome.Platform/aarch64/51 (branch stable, Flatpak 1.16.1)", "RPM (Kodare's dnf
/// repository)", …: how this Kodare was installed, with the Flatpak's runtime from `/.flatpak-info` (`flatpak_info`).
pub fn install_line(kind: crate::update_check::InstallKind, flatpak_info: Option<&str>) -> String {
    use crate::update_check::InstallKind;
    match kind {
        InstallKind::AppImage => "AppImage".into(),
        InstallKind::DnfRepository => "RPM (Kodare's dnf repository)".into(),
        InstallKind::Rpm => "RPM".into(),
        InstallKind::Deb => ".deb".into(),
        InstallKind::Flatpak => format!(
            "Flatpak, runtime {}",
            flatpak_info
                .and_then(crate::platform::system::flatpak_runtime)
                .unwrap_or_else(|| "unknown".into())
        ),
        InstallKind::MacApp => "macOS app (.dmg)".into(),
        InstallKind::Homebrew => "macOS app (Homebrew cask)".into(),
        InstallKind::Other => "no package (a build of its own, or copied by hand)".into(),
    }
}

/// Process start to the main window's first paint, in milliseconds: set by its first heartbeat ([`note_ready`]).
static READY_MS: OnceLock<u64> = OnceLock::new();
/// A start slower than this is written to the log (T-INV-71, STAB-21).
pub const SLOW_START_MS: u64 = 5_000;

/// The main window's first heartbeat, sent after its first paint (T-INV-71, STAB-21): the time since the process
/// started is kept for the report, and written to the log when it is over [`SLOW_START_MS`]. Later calls do nothing.
pub fn note_ready() {
    if READY_MS.get().is_some() {
        return;
    }
    let Some(ms) = process_age_ms() else { return };
    if READY_MS.set(ms).is_ok() && ms > SLOW_START_MS {
        warn(
            "startup",
            &format!("kodare: a slow start: ready in {ms} ms"),
        );
    }
}

/// How long ago this process started, in milliseconds, to the clock tick (10 ms; [`crate::platform::process`]).
pub fn process_age_ms() -> Option<u64> {
    crate::platform::process::own_age_ms()
}

/// "ready in 840 ms (process start to the main window's first paint)", or why there is no number.
pub fn startup_line(ready_ms: Option<u64>) -> String {
    match ready_ms {
        Some(ms) => format!("ready in {ms} ms (process start to the main window's first paint)"),
        None => "not measured (the main window has not painted yet)".into(),
    }
}

/// The resident memory of this process and of the WebKit processes below it (the web page, network, GPU; a sandboxed
/// one under its `bwrap`), from `/proc` ([`crate::platform::process`]); on macOS WKWebView's helper processes that
/// work for Kodare; on Windows WebView2's `msedgewebview2.exe` processes below Kodare (TASK-000132).
pub fn memory_line() -> String {
    use crate::platform::process;
    let Some(backend) = process::resident_kib(None) else {
        return "unknown (no /proc)".into();
    };
    // macOS (TASK-000122): WKWebView's helpers are launchd's children, found by the process they work for. Windows
    // (TASK-000132): WebView2's processes, named `msedgewebview2.exe`, not "WebKit…".
    #[cfg(any(target_os = "macos", windows))]
    let helpers = process::webkit_helpers();
    #[cfg(not(any(target_os = "macos", windows)))]
    let helpers = webkit_below(&process::table(), std::process::id());
    let (mut web, mut count) = (0u64, 0usize);
    for pid in helpers {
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

/// The WebKit processes (`WebKitWebProces`, `WebKitNetworkP`, …) among `processes` that descend from `root`.
pub fn webkit_below(processes: &[(u32, u32, String)], root: u32) -> Vec<u32> {
    let parent = |pid: u32| processes.iter().find(|p| p.0 == pid).map(|p| p.1);
    processes
        .iter()
        .filter(|(_, _, comm)| comm.starts_with("WebKit"))
        .filter(|(pid, _, _)| {
            // Up the parents, at most 16 steps (a loop in the table cannot hold it).
            let mut at = *pid;
            for _ in 0..16 {
                match parent(at) {
                    Some(p) if p == root => return true,
                    Some(p) if p > 1 => at = p,
                    _ => return false,
                }
            }
            false
        })
        .map(|p| p.0)
        .collect()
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

/// Backend warnings written to the log per hour at most (STAB-04): a repeating failure cannot fill it; stderr still
/// gets every one.
pub const WARNINGS_PER_HOUR: u32 = 60;

/// Counts warnings for [`WARNINGS_PER_HOUR`]: (the hour, warnings written in it).
static WARNED: Mutex<(u64, u32)> = Mutex::new((0, 0));

/// Whether a warning at `now` (seconds since the epoch) may still be written this hour; counts it when so.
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

/// A problem the backend handled but the user may need to know about in a bug report (STAB-04): printed to stderr as
/// before and written to the log as `backend/<source>` (redacted; a leading "kodare: " dropped), at most
/// [`WARNINGS_PER_HOUR`] an hour. Never fails or panics. Use it through [`crate::diag_warn!`].
pub fn warn(source: &str, message: &str) {
    eprintln!("{message}");
    if !logs_warnings() {
        return;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let allowed = WARNED
        .lock()
        .map(|mut s| warning_allowed(&mut s, now))
        .unwrap_or(false);
    if !allowed {
        return;
    }
    if let Some(log) = log() {
        let text = message.strip_prefix("kodare: ").unwrap_or(message);
        let _ = log.append(&format!("backend/{source}"), text);
    }
}

/// Whether [`warn`] writes to the log: not in a test build (`cargo test`, the `test-support` feature) unless it is the
/// E2E app, which runs with its own `KODARE_DBUS_ID` and a state folder of the run. Otherwise the tests' expected
/// failures (a record in a temporary folder, an invalid path) filled the developer's own `kodare.log` (2026-11-30).
fn logs_warnings() -> bool {
    !(cfg!(test) || cfg!(feature = "test-support")) || std::env::var_os("KODARE_DBUS_ID").is_some()
}

/// `diag_warn!("window", "kodare: could not … {e}")`: [`warn`] with `format!` arguments (STAB-04).
#[macro_export]
macro_rules! diag_warn {
    ($source:expr, $($arg:tt)*) => {
        $crate::diagnostics::warn($source, &format!($($arg)*))
    };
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
        let abs = crate::test_abs;
        let at = |s: Option<PathBuf>, h: Option<PathBuf>| Log::from_env(s, h).map(|l| l.path());
        assert_eq!(
            at(Some(abs("/s")), Some(abs("/h"))),
            Some(abs("/s/kodare/kodare.log"))
        );
        assert_eq!(
            at(Some("rel".into()), Some(abs("/h"))),
            Some(abs("/h/.local/state/kodare/kodare.log"))
        );
        assert_eq!(at(None, None), None);
        assert_eq!(at(None, Some("rel".into())), None);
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
        let mode = |p: &Path| kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777;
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
        kodare_core::platform::os::symlink(&target, log.path()).unwrap();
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
    fn process_age_memory_and_webkit_children_from_proc_texts() {
        // The `/proc` texts themselves are parsed in `platform::process` (its tests, T-INV-84).
        // A direct child, one under its sandbox (bwrap), and neither a stranger's nor another program.
        let p = |pid: u32, ppid: u32, comm: &str| (pid, ppid, comm.to_owned());
        let procs = [
            p(4242, 1, "kodare"),
            p(777, 4242, "WebKitNetworkP"),
            p(800, 4242, "bwrap"),
            p(801, 800, "WebKitWebProces"),
            p(900, 1, "WebKitWebProces"),
            p(901, 4242, "bash"),
        ];
        assert_eq!(webkit_below(&procs, 4242), [777, 801]);
        assert_eq!(
            startup_line(None),
            "not measured (the main window has not painted yet)"
        );
        // This process: a real age and a real line.
        assert!(process_age_ms().is_some());
        assert!(memory_line().starts_with("Kodare "));
    }

    #[test]
    fn the_install_line_names_the_package_or_the_flatpak_and_its_runtime() {
        use crate::update_check::InstallKind;
        let info = "[Application]\nruntime=runtime/org.gnome.Platform/aarch64/51\nbranch=stable\n";
        // The runtime is read on Linux only; macOS has no Flatpak (TASK-000023).
        let runtime = if cfg!(target_os = "linux") {
            "org.gnome.Platform/aarch64/51 (branch stable)"
        } else {
            "unknown"
        };
        assert_eq!(
            install_line(InstallKind::Flatpak, Some(info)),
            format!("Flatpak, runtime {runtime}")
        );
        assert_eq!(
            install_line(InstallKind::Flatpak, None),
            "Flatpak, runtime unknown"
        );
        assert_eq!(
            install_line(InstallKind::DnfRepository, Some(info)),
            "RPM (Kodare's dnf repository)"
        );
        assert_eq!(install_line(InstallKind::Deb, None), ".deb");
    }

    #[test]
    fn a_report_holds_the_system_and_the_newest_entries_redacted() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().to_str().unwrap().to_owned();
        let state = |p: &Path| p.join(".local").join("state").join("kodare");
        let log = Log::new(state(t.path()), Some(home.clone()));
        let system = System {
            os: "Fedora Linux 44".into(),
            kernel: "6.1".into(),
            arch: "x86_64".into(),
            desktop: "KDE (wayland)".into(),
            install: "RPM".into(),
            web_sandbox: "on (bubblewrap)".into(),
            rendering: "default (GPU buffers)".into(),
            startup: startup_line(Some(840)),
            memory: "Kodare 80 MB, 3 WebKit processes 400 MB (resident)".into(),
        };
        let empty = report(Some(&log), "0.1.0 · build 1", &system);
        assert!(empty.contains("Version: 0.1.0 · build 1\n"));
        assert!(empty.contains("System: Fedora Linux 44\n"));
        assert!(empty.contains("Kernel: 6.1 (x86_64)\n"));
        assert!(empty.contains("Installed as: RPM\n"));
        assert!(empty.contains("Web process sandbox: on (bubblewrap)\n"));
        assert!(empty.contains("Rendering: default (GPU buffers)\n"));
        assert!(empty.contains(
            "Start-up: ready in 840 ms (process start to the main window's first paint)\n"
        ));
        assert!(empty.contains("Memory: Kodare 80 MB, 3 WebKit processes 400 MB (resident)\n"));
        // `~/.local/state/kodare/kodare.log`, with the platform's separators.
        let shown = state(Path::new("~")).join(LOG_NAME);
        assert!(empty.contains(&format!("Log: {} — no errors recorded\n", shown.display())));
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
