//! "New version available" (T-INV-27; SEC-04, STAB-16, PLAT-08; DEC-000016 `update_notice`: opt-in). The RPM from
//! Kodare's dnf repository is updated by dnf; the .deb and the AppImage are not updated by anything, so Kodare can
//! ask, when the user wants it to, whether a newer release exists:
//!
//! - **Off by default.** `updates.check` (global settings) turns on the automatic check: at most once a day
//!   ([`CHECK_INTERVAL`], the time of the last check is kept in `<state>/kodare/update-check.json`). About › "Check for
//!   updates" checks once on click, also while the setting is off.
//! - **What is sent:** one `GET https://kodare.app/latest.json` (a static file on Kodare's website) with the headers
//!   `Host: kodare.app`, `User-Agent: Kodare` (no version) and `Accept: */*` — nothing else: no query, no cookies (the
//!   client keeps none), no referrer, no compression header, redirects not followed. The website's host sees the IP
//!   address and the time, as for any request.
//! - **What is read:** `{"version": "26.4.380"}` (other fields are ignored). The release page opened from the notice
//!   is built from that version ([`release_page`]), never taken from the answer.
//! - **How the notice reads** depends on how this Kodare was installed ([`InstallKind`]): the AppImage
//!   (`$APPIMAGE`), the RPM (with or without Kodare's dnf repository) and the .deb at `/usr/bin/kodare`, a Flatpak
//!   (updated by `flatpak update` or the software centre, never by Kodare; TASK-000045), the macOS app
//!   (`Kodare.app`, from the .dmg or the Homebrew cask; TASK-000024: no self-update there either), or another place
//!   (a build of its own). Development builds (no `KODARE_VERSION`) never check by themselves.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{self, Source, Versioned};

/// The one address asked (a static file the release workflow writes on the website).
pub const LATEST_URL: &str = "https://kodare.app/latest.json";
/// A release's page; the version's tag (`v26.4.380`) is appended.
pub const RELEASE_PAGE: &str = "https://github.com/skoglind/kodare/releases/tag/v";
/// The User-Agent sent: the name only, no version (nothing that tells one installation from another).
pub const USER_AGENT: &str = "Kodare";
/// The automatic check runs at most this often.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// The largest answer read.
pub const MAX_ANSWER: usize = 16 * 1024;
/// The whole request's time limit.
const TIMEOUT: Duration = Duration::from_secs(15);
/// The record of the last check in Kodare's state folder.
pub const STATE_FILE: &str = "update-check.json";
/// Whether this is a release build (build/install-local.sh, build/release.sh); others are development builds.
pub const RELEASE_BUILD: bool = option_env!("KODARE_VERSION").is_some();

/// A version `YY.Q.BBBB` as numbers (the package form `26.4.380` and the display form `26.4.0380` are equal).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(pub u64, pub u64, pub u64);

impl Version {
    /// Three dot-separated parts of 1–6 ASCII digits; None for anything else (a `v`, a suffix, a fourth part).
    pub fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split('.');
        let mut next = || {
            let p = parts.next()?;
            (!p.is_empty() && p.len() <= 6 && p.bytes().all(|b| b.is_ascii_digit()))
                .then(|| p.parse::<u64>().ok())
                .flatten()
        };
        let v = Version(next()?, next()?, next()?);
        parts.next().is_none().then_some(v)
    }

    /// The display form: the build number with at least four digits (`26.4.0380`).
    pub fn display(&self) -> String {
        format!("{}.{}.{:04}", self.0, self.1, self.2)
    }

    /// The package form, as in the release tag (`26.4.380`).
    pub fn package(&self) -> String {
        format!("{}.{}.{}", self.0, self.1, self.2)
    }
}

/// The release page of `v` (on GitHub, where the packages are).
pub fn release_page(v: Version) -> String {
    format!("{RELEASE_PAGE}{}", v.package())
}

/// The latest version from the website's answer: a JSON object with a `version` string.
pub fn parse_latest(body: &[u8]) -> Result<Version, String> {
    #[derive(Deserialize)]
    struct Latest {
        version: String,
    }
    let latest: Latest = serde_json::from_slice(body)
        .map_err(|_| "the answer is not the expected version file".to_owned())?;
    Version::parse(latest.version.trim())
        .ok_or_else(|| "the answer names no usable version".to_owned())
}

/// How this Kodare was installed, which decides what the notice says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallKind {
    /// Runs from an AppImage (`$APPIMAGE`): the new AppImage is downloaded from the release page.
    AppImage,
    /// The RPM at `/usr/bin/kodare` with Kodare's dnf repository configured: dnf updates it.
    DnfRepository,
    /// The RPM without the repository: the new RPM is installed by hand (or the repository added).
    Rpm,
    /// The .deb (dpkg knows the package): the new .deb is installed by hand.
    Deb,
    /// A Flatpak (`/.flatpak-info`, TASK-000045): `flatpak update` (or the software centre) updates it from its remote.
    Flatpak,
    /// The macOS app (`<name>.app/Contents/MacOS/kodare`) from the .dmg: the new .dmg is downloaded (TASK-000024).
    MacApp,
    /// The macOS app installed by the Homebrew cask (a `Caskroom/kodare` folder): `brew upgrade --cask kodare`.
    Homebrew,
    /// Anywhere else (a build of its own, `~/.local/bin`): the release page only.
    Other,
}

/// The installed `kodare` binary of the RPM and the .deb.
const PACKAGE_EXE: &str = "/usr/bin/kodare";
/// The text a `.repo` file of Kodare's dnf repository holds (`https://kodare.app/rpm/kodare.repo`).
const DNF_REPOSITORY: &str = "kodare.app/rpm";
/// Homebrew's cask folders (Apple silicon, Intel), relative to the root; the cask's own folder is `kodare` in one.
const CASKROOMS: [&str; 2] = ["opt/homebrew/Caskroom", "usr/local/Caskroom"];

/// This Kodare's install kind.
pub fn install_kind() -> InstallKind {
    if crate::xdg::flatpak() {
        return InstallKind::Flatpak;
    }
    let exe = std::env::current_exe().unwrap_or_default();
    install_kind_at(
        &exe,
        std::env::var_os("APPIMAGE").map(PathBuf::from),
        std::env::var_os("APPDIR").map(PathBuf::from),
        Path::new("/"),
    )
}

/// The install kind of the binary at `exe`, with the AppImage variables and the system's files under `root`.
pub fn install_kind_at(
    exe: &Path,
    appimage: Option<PathBuf>,
    appdir: Option<PathBuf>,
    root: &Path,
) -> InstallKind {
    if crate::statusline_install::appimage_exe(exe, appimage, appdir).is_some() {
        return InstallKind::AppImage;
    }
    if in_mac_app(exe) {
        return if CASKROOMS
            .iter()
            .any(|c| root.join(c).join("kodare").is_dir())
        {
            InstallKind::Homebrew
        } else {
            InstallKind::MacApp
        };
    }
    if exe != Path::new(PACKAGE_EXE) {
        return InstallKind::Other;
    }
    if root.join("var/lib/dpkg/info/kodare.list").is_file() {
        return InstallKind::Deb;
    }
    if dnf_repository(root) {
        return InstallKind::DnfRepository;
    }
    if root.join("usr/lib/sysimage/rpm").is_dir() || root.join("var/lib/rpm").is_dir() {
        return InstallKind::Rpm;
    }
    InstallKind::Other
}

/// Whether `exe` is the binary of a macOS app bundle: `<name>.app/Contents/MacOS/<exe>`.
fn in_mac_app(exe: &Path) -> bool {
    let Some(macos) = exe.parent() else {
        return false;
    };
    let Some(contents) = macos.parent() else {
        return false;
    };
    macos.file_name().is_some_and(|n| n == "MacOS")
        && contents.file_name().is_some_and(|n| n == "Contents")
        && contents
            .parent()
            .and_then(Path::extension)
            .is_some_and(|x| x == "app")
}

/// Whether a `.repo` file in `<root>/etc/yum.repos.d` names Kodare's dnf repository.
fn dnf_repository(root: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(root.join("etc/yum.repos.d")) else {
        return false;
    };
    entries.flatten().take(500).any(|e| {
        let path = e.path();
        path.extension().is_some_and(|x| x == "repo")
            && persist::read_bounded(&path, Source::Config, 64 * 1024)
                .is_ok_and(|b| String::from_utf8_lossy(&b).contains(DNF_REPOSITORY))
    })
}

/// The result of a check (`update_check`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    /// This Kodare's version (display form; the placeholder in a development build).
    pub current: String,
    /// The latest release (display form, `26.4.0380`).
    pub latest: String,
    /// The latest release is newer than this one (never in a development build).
    pub available: bool,
    /// A development build: not compared.
    pub development: bool,
    /// The latest release's page.
    pub url: String,
    pub install: InstallKind,
}

/// What is compared: this Kodare's version, whether it is a release build, how it was installed.
#[derive(Debug, Clone)]
pub struct Running {
    pub version: String,
    pub release: bool,
    pub install: InstallKind,
}

impl Running {
    pub fn this() -> Self {
        Running {
            version: crate::KODARE_VERSION.to_owned(),
            release: RELEASE_BUILD,
            install: install_kind(),
        }
    }

    /// The check's result for `latest`.
    pub fn compare(&self, latest: Version) -> UpdateCheck {
        let current = Version::parse(&self.version).filter(|_| self.release);
        UpdateCheck {
            current: current.map_or_else(|| self.version.clone(), |v| v.display()),
            latest: latest.display(),
            available: current.is_some_and(|c| latest > c),
            development: current.is_none(),
            url: release_page(latest),
            install: self.install,
        }
    }
}

/// Whether the automatic check is due: never checked, the interval passed, or the clock went back past the last one.
pub fn due(last_ms: u64, now_ms: u64) -> bool {
    last_ms == 0 || now_ms < last_ms || now_ms - last_ms >= CHECK_INTERVAL.as_millis() as u64
}

/// `update-check.json`: when the last check was made (Unix ms). Additive fields only (D-199).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckRecord {
    pub version: u32,
    #[serde(default)]
    pub checked_ms: u64,
}

impl Versioned for CheckRecord {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

/// The once-a-day gate: the record in Kodare's state folder.
#[derive(Debug, Clone)]
pub struct Gate {
    dir: PathBuf,
}

impl Gate {
    /// For this user (`$XDG_STATE_HOME/kodare`, else `$HOME/.local/state/kodare`); none without either.
    pub fn system() -> Option<Self> {
        Self::from_env(crate::xdg::base_var("XDG_STATE_HOME"), crate::xdg::home())
    }

    pub fn from_env(state_home: Option<PathBuf>, home: Option<PathBuf>) -> Option<Self> {
        let state = match state_home.filter(|p| p.is_absolute()) {
            Some(p) => p,
            None => home.filter(|p| p.is_absolute())?.join(".local/state"),
        };
        Some(Self::at(state.join("kodare")))
    }

    pub fn at(dir: PathBuf) -> Self {
        Gate { dir }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(STATE_FILE)
    }

    /// When the last check was made (0: never, or the record cannot be used).
    pub fn last_ms(&self) -> u64 {
        persist::load_app_state::<CheckRecord>(&self.path(), Source::Config)
            .value
            .checked_ms
    }

    pub fn due(&self, now_ms: u64) -> bool {
        due(self.last_ms(), now_ms)
    }

    /// Records a check at `now_ms` (the folder 0700, the file 0600). A file of a newer Kodare is not replaced.
    pub fn record(&self, now_ms: u64) -> AppResult<()> {
        crate::paths::create_private_dir(&self.dir).map_err(|e| AppError::io_at(&self.dir, e))?;
        persist::save_versioned_private(
            &self.path(),
            &CheckRecord {
                version: CheckRecord::VERSION,
                checked_ms: now_ms,
            },
        )
    }
}

/// The client that asks for the latest version.
pub struct Fetcher {
    http: reqwest::Client,
    url: reqwest::Url,
}

impl Fetcher {
    /// The website's version file, over https only.
    pub fn kodare() -> Result<Self, String> {
        Self::build(LATEST_URL, true)
    }

    /// A local test server (`http://127.0.0.1:<port>/…` only); refuses any other address. Only in a build with the
    /// `test-support` feature: never in a release (SEC-15, D-263).
    #[cfg(feature = "test-support")]
    pub fn local_for_tests(url: &str) -> Result<Self, String> {
        let parsed = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
        if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
            return Err("only a local test server".into());
        }
        Self::build(url, false)
    }

    fn build(url: &str, https_only: bool) -> Result<Self, String> {
        let url = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
        // No cookie store (reqwest's `cookies` feature is off), no referrer, no redirects: the request is the same
        // for everyone (T-INV-27).
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .redirect(reqwest::redirect::Policy::none())
            .referer(false)
            .https_only(https_only)
            .timeout(TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Fetcher { http, url })
    }

    /// The latest released version.
    pub async fn latest(&self) -> Result<Version, String> {
        let host = self.url.host_str().unwrap_or("the website").to_owned();
        let mut resp = self.http.get(self.url.clone()).send().await.map_err(|e| {
            if e.is_timeout() {
                format!("{host} did not answer in time")
            } else {
                format!("{host} could not be reached")
            }
        })?;
        let status = resp.status();
        if status != reqwest::StatusCode::OK {
            return Err(format!("{host} answered {}", status.as_u16()));
        }
        if resp.content_length().is_some_and(|n| n > MAX_ANSWER as u64) {
            return Err("the answer is too large".into());
        }
        let mut body = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|_| format!("the answer from {host} broke off"))?
        {
            if body.len() + chunk.len() > MAX_ANSWER {
                return Err("the answer is too large".into());
            }
            body.extend_from_slice(&chunk);
        }
        parse_latest(&body)
    }
}

/// Who asks: the automatic check (with the setting's value) or the user's click in About.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    Automatic { enabled: bool },
    Manual,
}

/// One check. Automatic: only when the setting is on, in a release build, with a usable record and once the interval
/// has passed — else None without a request; the record is written before the request, so a failing one is not
/// repeated within the interval. Manual: always asks; the record is written when it can be.
pub async fn check(
    running: &Running,
    fetcher: &Fetcher,
    gate: Option<&Gate>,
    trigger: Trigger,
    now_ms: u64,
) -> Result<Option<UpdateCheck>, String> {
    match trigger {
        Trigger::Automatic { enabled } => {
            let Some(gate) = gate.filter(|_| enabled && running.release) else {
                return Ok(None);
            };
            // Without a record the check could repeat at every start: then it does not run by itself.
            if !gate.due(now_ms) || gate.record(now_ms).is_err() {
                return Ok(None);
            }
        }
        Trigger::Manual => {
            if let Some(gate) = gate {
                let _ = gate.record(now_ms);
            }
        }
    }
    let latest = fetcher.latest().await?;
    Ok(Some(running.compare(latest)))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Asks whether a newer Kodare exists (T-INV-27). `manual`: About's "Check for updates" (always asks); otherwise the
/// automatic check, which asks only while `updates.check` is on and at most once a day (None when it did not ask).
#[tauri::command]
pub async fn update_check(manual: bool) -> AppResult<Option<UpdateCheck>> {
    let trigger = if manual {
        Trigger::Manual
    } else {
        let config = crate::paths::config_dir();
        let enabled = tauri::async_runtime::spawn_blocking(move || {
            crate::settings::load(config.as_deref(), None)
                .settings
                .updates
                .check
        })
        .await
        .unwrap_or(false);
        Trigger::Automatic { enabled }
    };
    let running = tauri::async_runtime::spawn_blocking(Running::this)
        .await
        .map_err(|e| AppError::Io(e.to_string()))?;
    let fetcher = Fetcher::kodare().map_err(AppError::Unavailable)?;
    check(
        &running,
        &fetcher,
        Gate::system().as_ref(),
        trigger,
        now_ms(),
    )
    .await
    .map_err(|e| AppError::Unavailable(format!("Could not check for a new version: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_parse_in_both_forms_and_compare_as_numbers() {
        assert_eq!(Version::parse("26.4.373"), Some(Version(26, 4, 373)));
        assert_eq!(Version::parse("26.4.0373"), Version::parse("26.4.373"));
        assert!(Version::parse("26.4.1000") > Version::parse("26.4.999"));
        assert!(Version::parse("27.1.400") > Version::parse("26.4.999"));
        for bad in [
            "",
            "v26.4.373",
            "26.4",
            "26.4.373.1",
            "26.4.373-dirty",
            "26..373",
            " 26.4.373",
        ] {
            assert_eq!(Version::parse(bad), None, "{bad}");
        }
        assert_eq!(Version(26, 4, 380).display(), "26.4.0380");
        assert_eq!(Version(26, 4, 12345).display(), "26.4.12345");
        assert_eq!(Version(26, 4, 380).package(), "26.4.380");
    }

    #[test]
    fn the_release_page_is_built_from_the_version() {
        assert_eq!(
            release_page(Version(26, 4, 380)),
            "https://github.com/skoglind/kodare/releases/tag/v26.4.380"
        );
    }

    #[test]
    fn the_answer_needs_a_version_string() {
        assert_eq!(
            parse_latest(br#"{"version":"26.4.380","url":"https://example.com"}"#),
            Ok(Version(26, 4, 380))
        );
        assert!(parse_latest(br#"{"version":26}"#).is_err());
        assert!(parse_latest(br#"{"version":"latest"}"#).is_err());
        assert!(parse_latest(b"<html>").is_err());
        assert!(parse_latest(b"[]").is_err());
    }

    fn running(version: &str, release: bool) -> Running {
        Running {
            version: version.into(),
            release,
            install: InstallKind::Deb,
        }
    }

    #[test]
    fn compare_says_available_only_for_a_newer_release() {
        let newer = running("26.4.373", true).compare(Version(26, 4, 380));
        assert!(newer.available && !newer.development);
        assert_eq!(newer.current, "26.4.0373");
        assert_eq!(newer.latest, "26.4.0380");
        assert_eq!(newer.install, InstallKind::Deb);
        assert!(
            !running("26.4.380", true)
                .compare(Version(26, 4, 380))
                .available
        );
        assert!(
            !running("26.4.390", true)
                .compare(Version(26, 4, 380))
                .available
        );
        let dev = running("0.1.0", false).compare(Version(26, 4, 380));
        assert!(dev.development && !dev.available);
        assert_eq!(dev.current, "0.1.0");
    }

    #[test]
    fn due_once_a_day_and_after_the_clock_went_back() {
        let day = CHECK_INTERVAL.as_millis() as u64;
        let t = 1_800_000_000_000;
        assert!(due(0, t));
        assert!(!due(t, t));
        assert!(!due(t, t + day - 1));
        assert!(due(t, t + day));
        assert!(due(t, t - 1));
    }

    #[test]
    fn a_flatpak_is_its_own_kind_for_the_frontend() {
        assert_eq!(
            serde_json::to_value(InstallKind::Flatpak).unwrap(),
            serde_json::json!("flatpak")
        );
        // Outside a sandbox (the tests' case) the kind comes from the binary's place, never Flatpak.
        if !crate::xdg::flatpak() {
            assert_ne!(install_kind(), InstallKind::Flatpak);
        }
    }

    #[test]
    fn install_kinds() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        let pkg = Path::new(PACKAGE_EXE);
        assert_eq!(
            install_kind_at(Path::new("/home/u/.local/bin/kodare"), None, None, r),
            InstallKind::Other
        );
        // Neither dpkg nor rpm knows it: another package manager, said as "other".
        assert_eq!(install_kind_at(pkg, None, None, r), InstallKind::Other);
        std::fs::create_dir_all(r.join("usr/lib/sysimage/rpm")).unwrap();
        assert_eq!(install_kind_at(pkg, None, None, r), InstallKind::Rpm);
        std::fs::create_dir_all(r.join("etc/yum.repos.d")).unwrap();
        std::fs::write(r.join("etc/yum.repos.d/fedora.repo"), "[fedora]\n").unwrap();
        assert_eq!(install_kind_at(pkg, None, None, r), InstallKind::Rpm);
        std::fs::write(
            r.join("etc/yum.repos.d/kodare.repo"),
            "[kodare]\nbaseurl=https://kodare.app/rpm/$basearch\n",
        )
        .unwrap();
        assert_eq!(
            install_kind_at(pkg, None, None, r),
            InstallKind::DnfRepository
        );
        std::fs::create_dir_all(r.join("var/lib/dpkg/info")).unwrap();
        std::fs::write(r.join("var/lib/dpkg/info/kodare.list"), "/usr/bin/kodare\n").unwrap();
        assert_eq!(install_kind_at(pkg, None, None, r), InstallKind::Deb);
        // The AppImage: the binary inside the AppImage's own mount (Linux's; the mount's path is not absolute on
        // Windows).
        let image = r.join("Kodare.AppImage");
        std::fs::write(&image, "").unwrap();
        #[cfg(unix)]
        assert_eq!(
            install_kind_at(
                Path::new("/tmp/.mount_KodareX/usr/bin/kodare"),
                Some(image.clone()),
                Some("/tmp/.mount_KodareX".into()),
                r
            ),
            InstallKind::AppImage
        );
        // The macOS app: from the .dmg, or from the Homebrew cask (TASK-000024).
        let app = Path::new("/Applications/Kodare.app/Contents/MacOS/kodare");
        assert_eq!(install_kind_at(app, None, None, r), InstallKind::MacApp);
        assert_eq!(
            install_kind_at(
                Path::new("/Applications/Kodare/MacOS/kodare"),
                None,
                None,
                r
            ),
            InstallKind::Other
        );
        std::fs::create_dir_all(r.join("opt/homebrew/Caskroom/kodare")).unwrap();
        assert_eq!(install_kind_at(app, None, None, r), InstallKind::Homebrew);
        // Variables inherited from another AppImage do not make an installed Kodare one.
        assert_eq!(
            install_kind_at(pkg, Some(image), Some("/tmp/.mount_Other".into()), r),
            InstallKind::Deb
        );
    }

    #[test]
    fn the_gate_records_in_the_state_folder() {
        let state = tempfile::tempdir().unwrap();
        let gate = Gate::from_env(Some(state.path().into()), None).unwrap();
        assert_eq!(gate.path(), state.path().join("kodare/update-check.json"));
        let t = 1_800_000_000_000;
        assert!(gate.due(t));
        gate.record(t).unwrap();
        assert!(!gate.due(t + 1000));
        assert!(gate.due(t + CHECK_INTERVAL.as_millis() as u64));
        let text = std::fs::read_to_string(gate.path()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json, serde_json::json!({ "version": 1, "checkedMs": t }));
        let mode =
            |p: &Path| kodare_core::platform::os::mode_of(&std::fs::metadata(p).unwrap()) & 0o777;
        assert_eq!(mode(&gate.path()), 0o600);
        assert_eq!(mode(&state.path().join("kodare")), 0o700);
    }

    #[test]
    fn a_newer_record_is_kept_and_stops_the_automatic_check() {
        let dir = tempfile::tempdir().unwrap();
        let gate = Gate::at(dir.path().into());
        let newer = r#"{ "version": 2, "checkedMs": 5 }"#;
        std::fs::write(gate.path(), newer).unwrap();
        assert!(gate.record(10).is_err());
        assert_eq!(std::fs::read_to_string(gate.path()).unwrap(), newer);
    }
}
