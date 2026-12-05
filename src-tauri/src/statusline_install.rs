//! Installing `kodare statusline` as Claude Code's statusline (REQ-USE-02, ADR-0014, AC-M13-03, T-M13-02).
//!
//! Opt-in and reversible: Settings shows the `statusLine` value of Claude Code's `settings.json` before and after; an
//! install writes that one key (every other key and value kept, in order) only if the file is still the one previewed
//! (its SHA-256), and keeps the previous value in `<config>/statusline.json` (0600) for the hook to chain and for the
//! removal. Removal puts the previous value back exactly (or removes the key when there was none) — refused when the
//! user changed `statusLine` since (then Kodare's value is not there to take away).
//!
//! The file is the user's (§4G, T-P10-02, D-141): it is `$CLAUDE_CONFIG_DIR/settings.json` when that is an absolute
//! path (S-D1), else `~/.claude/settings.json`. Before every write the whole file is copied to
//! `<config>/backups/claude-settings/` (0600, timestamped, the newest [`BACKUPS_KEPT`] kept; S-D2), and nothing is
//! written when the copy fails. Only the `statusLine` member's text is changed ([`crate::json_edit`]); the file is
//! re-serialised only when that edit cannot be verified, and then the backup is the way back. The temporary file and
//! the result get explicit modes (the file's own, or 0600 for a new one; never umask-derived, S-D3), and the file is
//! read again just before the rename: a change by Claude Code in between refuses the write (S-D4).

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::json_edit;

const KEY: &str = "statusLine";
/// How many whole-file backups of Claude Code's settings are kept (the newest).
pub const BACKUPS_KEPT: usize = 20;

/// Where Claude Code's settings are, and why not where `CLAUDE_CONFIG_DIR` says.
#[derive(Debug, Clone, PartialEq)]
pub struct SettingsLocation {
    /// None without an absolute HOME (and no usable `CLAUDE_CONFIG_DIR`).
    pub path: Option<PathBuf>,
    /// Set when `CLAUDE_CONFIG_DIR` was ignored (not an absolute path).
    pub note: Option<String>,
}

/// Claude Code's settings for `CLAUDE_CONFIG_DIR` = `config_dir` and `HOME` = `home` (S-D1): the variable when it is
/// an absolute path; a relative one is ignored (it would depend on the folder each program starts in), with a note.
pub fn settings_location_from(
    config_dir: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> SettingsLocation {
    let from_home = || {
        home.clone()
            .map(PathBuf::from)
            .filter(|h| h.is_absolute())
            .map(|h| h.join(".claude").join("settings.json"))
    };
    match config_dir.filter(|d| !d.is_empty()).map(PathBuf::from) {
        Some(dir) if dir.is_absolute() => SettingsLocation {
            path: Some(dir.join("settings.json")),
            note: None,
        },
        Some(dir) => SettingsLocation {
            path: from_home(),
            note: Some(format!(
                "CLAUDE_CONFIG_DIR ({}) is not an absolute path; Kodare ignores it and uses ~/.claude, but Claude \
                 Code may read its settings from another place",
                dir.display()
            )),
        },
        None => SettingsLocation {
            path: from_home(),
            note: None,
        },
    }
}

/// Claude Code's settings for this process's environment (Claude Code started in Kodare inherits it).
pub fn settings_location() -> SettingsLocation {
    settings_location_from(
        std::env::var_os("CLAUDE_CONFIG_DIR"),
        crate::xdg::home().map(PathBuf::into_os_string),
    )
}

/// Claude Code's `settings.json` (None without a usable `CLAUDE_CONFIG_DIR` or HOME).
pub fn claude_settings_path() -> Option<PathBuf> {
    settings_location().path
}

/// Where the whole-file backups of Claude Code's settings go.
pub fn backup_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("backups").join("claude-settings")
}

/// What Settings shows (`statusline_status`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallStatus {
    /// Claude Code's `settings.json`, as shown.
    pub path: String,
    /// Why the file is not where `CLAUDE_CONFIG_DIR` says (a relative path is ignored, S-D1).
    pub note: Option<String>,
    /// Where a copy of the whole file is kept before every change (§4G, S-D2); null without a config folder.
    pub backup_dir: Option<String>,
    /// Kodare's hook for this Kodare is the statusline now.
    pub installed: bool,
    /// Kodare's hook is the statusline, but for another path (a moved or older install): Install repairs it
    /// (F-M13-R-07).
    pub other_path: bool,
    /// What a removal puts back (pretty JSON); null: it removes the key.
    pub restores: Option<String>,
    /// Kodare's record of the previous statusline is missing or unreadable: a removal can only remove the key
    /// (F-M13-R-08).
    pub record_missing: bool,
    /// The `statusLine` value now (pretty JSON), null when the key is not set.
    pub current: Option<String>,
    /// What an install would write (pretty JSON).
    pub proposed: String,
    /// The file's version (SHA-256; null: no file), the baseline of an install or removal.
    pub version: Option<String>,
    /// Why nothing can be installed (an unreadable or non-object file, no HOME).
    pub problem: Option<String>,
}

fn version_of(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The shell word for `path` (single quotes).
#[cfg(unix)]
pub(crate) fn quoted(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

/// The shell word for `path` on Windows (TASK-000132), where Claude Code runs a hook's or the statusline's command
/// with Git Bash: double quotes around the path with `/` for `\` (no backslash for Bash to read), and `$`, `` ` ``
/// and `"` escaped (they can be in a Windows file name, but `"` cannot). The same word also runs in `cmd.exe`, which
/// takes `/` in a quoted program path, as long as the path holds no `$` or `` ` ``.
#[cfg(windows)]
pub(crate) fn quoted(path: &Path) -> String {
    let mut word = String::from("\"");
    for c in path.to_string_lossy().chars() {
        match c {
            '\\' => word.push('/'),
            '$' | '`' | '"' => {
                word.push('\\');
                word.push(c);
            }
            c => word.push(c),
        }
    }
    word.push('"');
    word
}

/// The small hook binary installed next to Kodare (D-090).
pub const HOOK_BINARY: &str = "kodare-statusline";

/// [`HOOK_BINARY`]'s file name (`kodare-statusline.exe` on Windows).
pub fn hook_binary_file() -> String {
    format!("{HOOK_BINARY}{}", std::env::consts::EXE_SUFFIX)
}

/// The binary path without the " (deleted)" Linux appends to a running binary that was replaced (an upgrade while
/// Kodare runs): the new file is at the plain path (F-M13-R-07).
pub(crate) fn live_path(exe: &Path) -> PathBuf {
    let s = exe.to_string_lossy();
    PathBuf::from(s.strip_suffix(" (deleted)").unwrap_or(&s).to_owned())
}

/// The command that runs the small helper from the Flatpak `app_id` (T-PUB-07d, TASK-000044): Claude Code runs on the
/// host, where the app's `/app/bin` does not exist, so the helper is started in the app's sandbox. It sees the same
/// configuration and runtime folders as the app.
pub fn flatpak_helper(app_id: &str) -> String {
    format!("flatpak run --command={HOOK_BINARY} {app_id}")
}

/// The Flatpak application id Kodare runs as, when it runs in a Flatpak sandbox.
pub(crate) fn flatpak_app() -> Option<String> {
    crate::platform::host::sandboxed().then(crate::platform::host::app_id)
}

/// The `statusLine` value Kodare installs for the binary at `exe`: the small `kodare-statusline` next to it when it is
/// there (D-090), else `kodare statusline`; from the Flatpak, [`flatpak_helper`].
pub fn hook_value(exe: &Path) -> Value {
    hook_value_for(exe, flatpak_app().as_deref())
}

/// [`hook_value`] for the Flatpak `app_id` (None: not in a Flatpak).
pub fn hook_value_for(exe: &Path, app_id: Option<&str>) -> Value {
    let exe = live_path(exe);
    let small = exe.with_file_name(hook_binary_file());
    let command = if let Some(app_id) = app_id {
        flatpak_helper(app_id)
    } else if small.is_file() {
        quoted(&small)
    } else {
        format!("{} statusline", quoted(&exe))
    };
    serde_json::json!({ "type": "command", "command": command })
}

/// Whether `command` is [`flatpak_helper`] for some application id (letters, digits, `.`, `_`, `-`).
fn is_flatpak_helper(command: &str) -> bool {
    command.strip_prefix(&flatpak_helper("")).is_some_and(|id| {
        !id.is_empty()
            && id.contains('.')
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    })
}

/// Kodare's hook, from this or another Kodare binary (a moved install still counts as Kodare's; Install repairs it).
/// Only the forms Kodare writes: a single-quoted path whose file name is `kodare…`, then ` statusline` — or the
/// quoted `kodare-statusline`, or the Flatpak's [`flatpak_helper`].
fn is_hook(v: &Value) -> bool {
    if v.get("type").and_then(Value::as_str) != Some("command") {
        return false;
    }
    let Some(c) = v.get("command").and_then(Value::as_str) else {
        return false;
    };
    if is_flatpak_helper(c) {
        return true;
    }
    #[cfg(unix)]
    let (q, small_end) = ('\'', format!("/{HOOK_BINARY}'"));
    // Windows: the double-quoted word of `quoted`, the binary with its `.exe`.
    #[cfg(windows)]
    let (q, small_end) = ('"', format!("/{}\"", hook_binary_file()));
    let path = c
        .strip_suffix(" statusline")
        .filter(|p| p.starts_with(q) && p.ends_with(q))
        .map(|p| (p, false))
        .or_else(|| (c.starts_with(q) && c.ends_with(&small_end)).then_some((c, true)));
    path.is_some_and(|(p, small)| {
        let name = p.trim_matches(q).rsplit('/').next().unwrap_or("");
        // Case-insensitive: Tauri names the AppImage `Kodare_<version>_<arch>.AppImage`.
        small || name.to_ascii_lowercase().starts_with("kodare")
    })
}

pub(crate) struct Read {
    pub(crate) path: PathBuf,
    pub(crate) root: Value,
    /// The file's text as read (None: no file).
    pub(crate) text: Option<String>,
    /// The file's permission bits (None: no file).
    pub(crate) mode: Option<u32>,
    pub(crate) version: Option<String>,
}

/// The file at `path` now: its bytes (None: there is none).
fn read_bytes(path: &Path) -> AppResult<Option<Vec<u8>>> {
    match crate::persist::read_json_file(path, crate::persist::Source::Config) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::io_at(path, e)),
    }
}

/// Reads the Claude settings (through a link, as Claude Code does). A missing file is `{}` with no version. A link
/// whose target is missing is refused: writing would replace the user's link with a file (PR-A-06).
pub(crate) fn read(link: &Path) -> AppResult<Read> {
    let path = match kodare_core::platform::os::canonicalize(link) {
        Ok(path) => path,
        Err(_) if std::fs::symlink_metadata(link).is_ok_and(|m| m.file_type().is_symlink()) => {
            return Err(AppError::Invalid(format!(
                "{} is a symbolic link to a file that does not exist; Kodare does not replace the link. Create \
                 the file it points to (or remove the link), then try again",
                link.display()
            )))
        }
        Err(_) => link.to_path_buf(),
    };
    match read_bytes(&path)? {
        Some(bytes) => match (
            serde_json::from_slice::<Value>(&bytes),
            String::from_utf8(bytes.clone()),
        ) {
            (Ok(root @ Value::Object(_)), Ok(text)) => Ok(Read {
                mode: std::fs::metadata(&path)
                    .ok()
                    .map(|m| kodare_core::platform::os::mode_of(&m)),
                path,
                root,
                text: Some(text),
                version: Some(version_of(&bytes)),
            }),
            _ => Err(AppError::Invalid(format!(
                "{} is not a JSON object; Kodare does not change it",
                link.display()
            ))),
        },
        None => Ok(Read {
            path,
            root: serde_json::json!({}),
            text: None,
            mode: None,
            version: None,
        }),
    }
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// The install state of `settings` for the binary `exe`.
pub fn status(settings: &Path, config_dir: Option<&Path>, exe: &Path) -> InstallStatus {
    let base = |problem: Option<String>| InstallStatus {
        path: settings.display().to_string(),
        note: None,
        backup_dir: config_dir.map(|c| backup_dir(c).display().to_string()),
        installed: false,
        other_path: false,
        restores: None,
        record_missing: false,
        current: None,
        proposed: pretty(&hook_value(exe)),
        version: None,
        problem,
    };
    match read(settings) {
        Ok(r) => {
            let current = r.root.get(KEY);
            let ours = current.is_some_and(is_hook);
            let installed = current == Some(&hook_value(exe));
            let record = config_dir.and_then(read_record);
            InstallStatus {
                installed,
                other_path: ours && !installed,
                restores: record
                    .as_ref()
                    .and_then(|r| r.get("previous"))
                    .filter(|p| !p.is_null())
                    .map(pretty),
                record_missing: ours && record.is_none(),
                current: current.map(pretty),
                version: r.version,
                ..base(None)
            }
        }
        Err(e) => base(Some(e.to_string())),
    }
}

/// Kodare's record of an install, `<config>/statusline.json`.
fn record_path(config_dir: &Path) -> PathBuf {
    config_dir.join(crate::statusline::PREVIOUS_FILE)
}

/// Kodare's record (`{"version": 1, "previous": …, "installed": …}`, and `previousText`: the previous value's text as
/// it was in the file), None when missing, unreadable, or failing the hook's checks (owner, mode, no link, regular
/// file; F-M13-S-07): Remove then only removes the key, a repair keeps no previous statusline.
fn read_record(config_dir: &Path) -> Option<Value> {
    crate::statusline::read_record(config_dir).filter(|v| {
        v.get("version").and_then(Value::as_u64) == Some(RECORD_VERSION)
            && v.get("previous").is_some()
    })
}

/// The record's format version.
pub const RECORD_VERSION: u64 = 1;

/// Err when the record is a newer Kodare's (T-INV-21, D-199): this one can neither read the statusline to put back
/// from it nor replace it without losing that, so Install and Remove leave both files as they are.
fn refuse_newer_record(config_dir: &Path) -> AppResult<()> {
    let version = crate::statusline::read_record(config_dir)
        .and_then(|v| v.get("version").and_then(Value::as_u64));
    match version {
        Some(v) if v > RECORD_VERSION => Err(AppError::NotWritable(format!(
            "{} was written by a newer Kodare (format version {v}); install or remove the statusline with that \
             version. Nothing was changed",
            record_path(config_dir).display()
        ))),
        _ => Ok(()),
    }
}

/// Opens a new file `path` (no link followed, never an existing one) with exactly `mode`: the mode at creation is
/// narrowed by the umask, so it is set again on the open file (S-D3).
fn create_with_mode(path: &Path, mode: u32) -> std::io::Result<std::fs::File> {
    use kodare_core::platform::os::{self, OpenOptionsExt};
    let f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .custom_flags(kodare_core::platform::sys::O_NOFOLLOW)
        .open(path)?;
    os::set_file_mode(&f, mode)?;
    Ok(f)
}

/// Creates `dir` (and missing parents) with mode 0700 when it is missing.
fn ensure_private_dir(dir: &Path) -> AppResult<()> {
    use kodare_core::platform::os::DirBuilderExt;
    if dir.is_dir() {
        return Ok(());
    }
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(|e| AppError::io_at(dir, e))
}

/// Writes `bytes` to `path` atomically with mode 0600 (the hook trusts only a file only the user can write).
fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    use std::io::Write;
    let dir = path
        .parent()
        .ok_or_else(|| AppError::Invalid("no folder".into()))?;
    crate::paths::create_private_dir(dir).map_err(|e| AppError::io_at(dir, e))?; // SEC-09
    let tmp = dir.join(format!(
        ".statusline.json.tmp-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let result = (|| {
        let mut f = create_with_mode(&tmp, 0o600)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::io_at(path, e));
    }
    Ok(())
}

/// `YYYY-MM-DDTHH-MM-SS.mmmZ` for `ms` since the epoch (a file name: no colons; sorts by time).
fn stamp(ms: i64) -> String {
    let (days, rest) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Civil from days (H. Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let (h, mi, s, milli) = (
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1000 % 60,
        rest % 1000,
    );
    format!("{y:04}-{m:02}-{d:02}T{h:02}-{mi:02}-{s:02}.{milli:03}Z")
}

const BACKUP_PREFIX: &str = "settings.json.";
const BACKUP_SUFFIX: &str = ".bak";

/// Copies `bytes` (the whole file as read) to a new timestamped backup in `dir` (0700) with mode 0600, then removes
/// all but the newest [`BACKUPS_KEPT`]. The path of the copy.
pub fn backup(dir: &Path, bytes: &[u8]) -> AppResult<PathBuf> {
    use std::io::Write;
    ensure_private_dir(dir)?;
    let meta = std::fs::symlink_metadata(dir).map_err(|e| AppError::io_at(dir, e))?;
    if !meta.is_dir() {
        return Err(AppError::Invalid(format!(
            "{} is not a folder; no backup was made and nothing was changed",
            dir.display()
        )));
    }
    kodare_core::platform::os::set_mode(dir, 0o700).map_err(|e| AppError::io_at(dir, e))?;
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64);
    // A counter for copies within the same millisecond, fixed width so the names sort by time.
    let name = |n: u32| {
        dir.join(format!(
            "{BACKUP_PREFIX}{}-{n:03}{BACKUP_SUFFIX}",
            stamp(ms)
        ))
    };
    // After the highest counter already used in this millisecond, not the first free one: a pruned `…-000` reused by
    // a later copy would sort as the oldest and be pruned at once.
    let same_ms = format!("{BACKUP_PREFIX}{}-", stamp(ms));
    let mut n = backups(dir)
        .iter()
        .filter_map(|p| {
            let file = p.file_name()?.to_str()?;
            file.strip_prefix(&same_ms)?
                .strip_suffix(BACKUP_SUFFIX)?
                .parse::<u32>()
                .ok()
        })
        .max()
        .map_or(0, |m| m + 1);
    let mut path = name(n);
    while path.exists() {
        n += 1;
        path = name(n);
    }
    let written = (|| {
        let mut f = create_with_mode(&path, 0o600)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&path);
        return Err(AppError::io_at(&path, e));
    }
    prune_backups(dir);
    Ok(path)
}

/// The backups in `dir`, oldest first.
pub fn backups(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            name.starts_with(BACKUP_PREFIX)
                && name.ends_with(BACKUP_SUFFIX)
                && e.file_type().is_ok_and(|t| t.is_file())
        })
        .map(|e| e.path())
        .collect();
    found.sort();
    found
}

fn prune_backups(dir: &Path) {
    let all = backups(dir);
    let extra = all.len().saturating_sub(BACKUPS_KEPT);
    for old in &all[..extra] {
        let _ = std::fs::remove_file(old);
    }
}

/// The new text of the settings: `edit` applied to the file's text when the result parses to `expected` (every other
/// byte kept), else `expected` re-serialised (the backup is then the way back to the old formatting).
fn new_text(r: &Read, expected: &Value, edit: impl Fn(&str) -> Option<String>) -> Vec<u8> {
    let edited = r
        .text
        .as_deref()
        .or(Some("{}\n"))
        .and_then(&edit)
        .filter(|t| serde_json::from_str::<Value>(t).ok().as_ref() == Some(expected));
    match edited {
        Some(t) => t.into_bytes(),
        None => {
            let mut bytes = serde_json::to_vec_pretty(expected).unwrap_or_default();
            bytes.push(b'\n');
            bytes
        }
    }
}

type Hook = Box<dyn Fn(&Path)>;

thread_local! {
    static BEFORE_RECHECK: std::cell::RefCell<Option<Hook>> = const { std::cell::RefCell::new(None) };
}

/// Tests only: runs `hook` (with the settings path) on this thread after the temporary file is written and before the
/// file is read again, to stand in for Claude Code writing it at that moment (S-D4).
#[doc(hidden)]
pub fn set_before_recheck(hook: Option<Hook>) {
    BEFORE_RECHECK.with(|h| *h.borrow_mut() = hook);
}

/// Writes `bytes` over the settings `r` read: a whole-file backup into `backups` first (no write without it; Claude
/// Code's theme, T-THEME-d, keeps its own folder so its frequent copies do not push out older ones), a temporary file
/// with an explicit mode, then — just before the rename — the file read again: changed since `r` (Claude Code wrote
/// it meanwhile), nothing is written (S-D4).
pub(crate) fn write_settings(r: &Read, bytes: &[u8], backups: &Path) -> AppResult<()> {
    use std::io::Write;
    if let Some(old) = &r.text {
        backup(backups, old.as_bytes())?;
    }
    let dir = r
        .path
        .parent()
        .ok_or_else(|| AppError::Invalid("no folder".into()))?;
    ensure_private_dir(dir)?;
    let name = r
        .path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let tmp = dir.join(format!(".{name}.kodare-{}", uuid::Uuid::new_v4().simple()));
    let result = (|| -> AppResult<()> {
        let mut f = create_with_mode(&tmp, r.mode.unwrap_or(0o600))
            .map_err(|e| AppError::io_at(&tmp, e))?;
        f.write_all(bytes)
            .and_then(|()| f.sync_all())
            .map_err(|e| AppError::io_at(&tmp, e))?;
        drop(f);
        BEFORE_RECHECK.with(|h| {
            if let Some(h) = h.borrow().as_ref() {
                h(&r.path);
            }
        });
        let now = read_bytes(&r.path)?;
        if now.as_deref().map(version_of) != r.version {
            return Err(AppError::Changed(format!(
                "{} was changed by another program (Claude Code?) while Kodare was writing it; nothing was \
                 written. Try again",
                r.path.display()
            )));
        }
        std::fs::rename(&tmp, &r.path).map_err(|e| AppError::io_at(&r.path, e))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result?;
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

fn changed(settings: &Path) -> AppError {
    AppError::Changed(format!(
        "{} changed since the preview; nothing was written. Look at the new preview and try again",
        settings.display()
    ))
}

/// Installs the hook (AC-M13-03): refused unless the file is still at `version`. The previous value is stored first,
/// so a failed settings write leaves nothing half done that the hook could misuse. Over Kodare's hook for another
/// path it repairs the command and keeps the record of the user's previous statusline.
pub fn install(
    settings: &Path,
    config_dir: &Path,
    exe: &Path,
    version: Option<&str>,
) -> AppResult<()> {
    let r = read(settings)?;
    if r.version.as_deref() != version {
        return Err(changed(settings));
    }
    let hook = hook_value(exe);
    let current = r.root.get(KEY).cloned();
    if current.as_ref() == Some(&hook) {
        return Ok(()); // already this Kodare's
    }
    refuse_newer_record(config_dir)?;
    let record = if current.as_ref().is_some_and(is_hook) {
        // A repair: the user's statusline from before stays the one to chain and put back.
        read_record(config_dir).map_or(Value::Null, |old| {
            serde_json::json!({
                "version": RECORD_VERSION,
                "previous": old.get("previous").cloned().unwrap_or(Value::Null),
                "previousText": old.get("previousText").cloned().unwrap_or(Value::Null),
                "installed": hook,
            })
        })
    } else {
        Value::Null
    };
    let record = if record.is_null() {
        let previous_text = r
            .text
            .as_deref()
            .filter(|_| current.as_ref().is_some_and(|c| !is_hook(c)))
            .and_then(|t| json_edit::member_text(t, KEY));
        serde_json::json!({
            "version": RECORD_VERSION,
            "previous": current.as_ref().filter(|c| !is_hook(c)).cloned().unwrap_or(Value::Null),
            "previousText": previous_text,
            "installed": hook,
        })
    } else {
        record
    };
    write_private(
        &record_path(config_dir),
        &serde_json::to_vec_pretty(&record).unwrap_or_default(),
    )?;
    let mut expected = r.root.clone();
    expected
        .as_object_mut()
        .expect("checked: an object")
        .insert(KEY.into(), hook.clone());
    let bytes = new_text(&r, &expected, |text| {
        json_edit::set_member(
            text,
            KEY,
            &json_edit::render(&hook, &json_edit::lead_of(text)),
        )
    });
    write_settings(&r, &bytes, &backup_dir(config_dir))
}

/// Removes the hook (AC-M13-03): the previous value back exactly (its text as it was in the file, when Kodare has
/// it), or the key removed when there was none. Refused unless the file is still at `version` and `statusLine` is
/// still Kodare's.
pub fn uninstall(settings: &Path, config_dir: &Path, version: Option<&str>) -> AppResult<()> {
    let r = read(settings)?;
    if r.version.as_deref() != version {
        return Err(changed(settings));
    }
    if !r.root.get(KEY).is_some_and(is_hook) {
        return Err(AppError::Invalid(
            "the statusline is not Kodare's (it was changed since the install); nothing was changed".into(),
        ));
    }
    refuse_newer_record(config_dir)?;
    let record = read_record(config_dir).unwrap_or(Value::Null);
    let mut expected = r.root.clone();
    let obj = expected.as_object_mut().expect("checked: an object");
    let bytes = match record.get("previous") {
        Some(prev) if !prev.is_null() => {
            obj.insert(KEY.into(), prev.clone());
            // The value's own text when it still reads as the recorded value.
            let raw = record
                .get("previousText")
                .and_then(Value::as_str)
                .filter(|t| serde_json::from_str::<Value>(t).ok().as_ref() == Some(prev))
                .map(str::to_owned);
            new_text(&r, &expected, |text| {
                let value = raw
                    .clone()
                    .unwrap_or_else(|| json_edit::render(prev, &json_edit::lead_of(text)));
                json_edit::set_member(text, KEY, &value)
            })
        }
        _ => {
            obj.shift_remove(KEY); // the other keys keep their order (BUG-02)
            new_text(&r, &expected, |text| json_edit::remove_member(text, KEY))
        }
    };
    write_settings(&r, &bytes, &backup_dir(config_dir))?;
    let _ = std::fs::remove_file(record_path(config_dir));
    Ok(())
}

/// Where Kodare runs from. In an AppImage the binary is inside a mount that goes away when Kodare exits, so the
/// AppImage file itself (`$APPIMAGE`) is used, and the hook becomes `'<appimage>' statusline` (T-PUB-06). Only when
/// this binary is inside the AppImage's own mount (`$APPDIR`): a Kodare started from a shell that inherited another
/// AppImage's variables keeps its own path. In the snap, the `current` path instead of the revision's (T-PUB-08d).
fn exe() -> AppResult<PathBuf> {
    let current = std::env::current_exe()
        .map_err(|e| AppError::Io(format!("where Kodare runs from: {e}")))?;
    Ok(appimage_exe(
        &current,
        std::env::var_os("APPIMAGE").map(PathBuf::from),
        std::env::var_os("APPDIR").map(PathBuf::from),
    )
    .or_else(|| snap_exe(&current, std::env::var_os("SNAP").map(PathBuf::from)))
    .unwrap_or(current))
}

/// In the snap, `current` (`/snap/kodare/<revision>/usr/bin/kodare`, as `current_exe` resolves it) by the snap's
/// `current` link (`/snap/kodare/current/usr/bin/kodare`): snapd keeps only the last revisions, so the revision's
/// path in Claude Code's settings would break at a later refresh (T-PUB-08d). Only when `current` is inside `$SNAP`
/// and the `current` path names an existing file (a Kodare started from a shell that inherited a snap's variables
/// keeps its own path); `is_hook` takes either form as Kodare's, so an install from a revision path is repaired.
/// `current_exe` resolves links: where `/snap` is a link (Fedora, Arch, openSUSE: `/snap` → `/var/lib/snapd/snap`),
/// `current` is under the resolved `$SNAP`, and the hook still names `/snap/kodare/current/…` (TASK-000035).
pub(crate) fn snap_exe(current: &Path, snap: Option<PathBuf>) -> Option<PathBuf> {
    let snap = snap.filter(|s| s.is_absolute())?;
    let inside = match current.strip_prefix(&snap) {
        Ok(inside) => inside.to_path_buf(),
        Err(_) => current
            .strip_prefix(kodare_core::platform::os::canonicalize(&snap).ok()?)
            .ok()?
            .to_path_buf(),
    };
    let stable = snap.parent()?.join("current").join(inside);
    stable.is_file().then_some(stable)
}

/// The AppImage file to name in the hook, when `current` runs from inside that AppImage's mount.
pub(crate) fn appimage_exe(
    current: &Path,
    appimage: Option<PathBuf>,
    appdir: Option<PathBuf>,
) -> Option<PathBuf> {
    let appdir = appdir.filter(|d| d.is_absolute())?;
    let appimage = appimage.filter(|a| a.is_absolute() && a.is_file())?;
    current.starts_with(&appdir).then_some(appimage)
}

fn settings() -> AppResult<(PathBuf, Option<String>)> {
    let loc = settings_location();
    let path = loc.path.ok_or_else(|| {
        AppError::Invalid("neither an absolute CLAUDE_CONFIG_DIR nor HOME is set".into())
    })?;
    Ok((path, loc.note))
}

#[tauri::command(async)]
pub fn statusline_status() -> AppResult<InstallStatus> {
    let (s, note) = settings()?;
    Ok(InstallStatus {
        note,
        ..status(&s, crate::paths::config_dir().as_deref(), &exe()?)
    })
}

#[tauri::command(async)]
pub fn statusline_install(version: Option<String>) -> AppResult<InstallStatus> {
    let ((s, note), e, c) = (settings()?, exe()?, crate::paths::ensure_config_dir()?);
    install(&s, &c, &e, version.as_deref())?;
    Ok(InstallStatus {
        note,
        ..status(&s, Some(&c), &e)
    })
}

#[tauri::command(async)]
pub fn statusline_uninstall(version: Option<String>) -> AppResult<InstallStatus> {
    let ((s, note), c) = (settings()?, crate::paths::ensure_config_dir()?);
    uninstall(&s, &c, version.as_deref())?;
    // The last snapshot goes too: nothing updates it any more (F-M13-R-10).
    let runtime = crate::platform::runtime_dir();
    if let Some(p) = crate::statusline::snapshot_path(runtime.as_deref()) {
        let _ = std::fs::remove_file(p);
    }
    Ok(InstallStatus {
        note,
        ..status(&s, Some(&c), &exe()?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_windows_path_is_one_word_for_git_bash() {
        assert_eq!(
            quoted(Path::new(r"C:\Users\a$b`c\kodare-statusline.exe")),
            r#""C:/Users/a\$b\`c/kodare-statusline.exe""#
        );
    }

    // The AppImage, the snap and their hook words are Linux's (single-quoted for a POSIX shell).
    #[cfg(unix)]
    #[test]
    fn an_appimage_hook_names_the_appimage_file_not_its_mount() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("Kodare_0.1.0_amd64.AppImage");
        std::fs::write(&image, b"").unwrap();
        let mount = PathBuf::from("/tmp/.mount_KodareX");
        let inside = mount.join("usr/bin/kodare");
        assert_eq!(
            appimage_exe(&inside, Some(image.clone()), Some(mount.clone())),
            Some(image.clone())
        );
        // Not inside that mount (variables inherited from another AppImage), or no such file: the binary's own path.
        let outside = Path::new("/usr/bin/kodare");
        assert_eq!(
            appimage_exe(outside, Some(image.clone()), Some(mount.clone())),
            None
        );
        assert_eq!(
            appimage_exe(&inside, Some(dir.path().join("gone")), Some(mount.clone())),
            None
        );
        assert_eq!(appimage_exe(&inside, Some(image.clone()), None), None);
        // The AppImage's own hook is recognised as Kodare's (for removal and repair).
        let hook = hook_value(&image);
        assert!(is_hook(&hook));
        assert_eq!(hook["command"], format!("'{}' statusline", image.display()));
    }

    #[cfg(unix)]
    #[test]
    fn a_snap_hook_names_the_current_link_not_the_revision() {
        let dir = tempfile::tempdir().unwrap();
        let snaps = dir.path().join("snap/kodare");
        let revision = snaps.join("42");
        std::fs::create_dir_all(revision.join("usr/bin")).unwrap();
        for f in ["kodare", HOOK_BINARY] {
            std::fs::write(revision.join("usr/bin").join(f), b"").unwrap();
        }
        kodare_core::platform::os::symlink("42", snaps.join("current")).unwrap();
        let inside = revision.join("usr/bin/kodare");
        let stable = snaps.join("current/usr/bin/kodare");
        assert_eq!(
            snap_exe(&inside, Some(revision.clone())),
            Some(stable.clone())
        );
        // The hook: the small binary by the `current` path.
        let hook = hook_value(&stable);
        assert_eq!(
            hook["command"],
            format!(
                "'{}'",
                snaps.join("current/usr/bin").join(HOOK_BINARY).display()
            )
        );
        assert!(is_hook(&hook));
        // An install from the revision path is still Kodare's (status shows it as another path, Install repairs it).
        let old = hook_value(&inside);
        assert!(is_hook(&old));
        assert_ne!(old, hook);
        // Outside $SNAP, no $SNAP, a relative one, or no `current` link: the binary's own path.
        assert_eq!(
            snap_exe(Path::new("/usr/bin/kodare"), Some(revision.clone())),
            None
        );
        assert_eq!(snap_exe(&inside, None), None);
        assert_eq!(
            snap_exe(&inside, Some(PathBuf::from("snap/kodare/42"))),
            None
        );
        std::fs::remove_file(snaps.join("current")).unwrap();
        assert_eq!(snap_exe(&inside, Some(revision)), None);
    }

    #[test]
    fn a_snap_hook_names_the_current_link_where_snap_is_a_link() {
        // Fedora: `/snap` → `/var/lib/snapd/snap`; `$SNAP` is `/snap/kodare/42`, `current_exe` the resolved path.
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("var/lib/snapd/snap");
        let revision = real.join("kodare/42");
        std::fs::create_dir_all(revision.join("usr/bin")).unwrap();
        std::fs::write(revision.join("usr/bin/kodare"), b"").unwrap();
        kodare_core::platform::os::symlink("42", real.join("kodare/current")).unwrap();
        kodare_core::platform::os::symlink(&real, dir.path().join("snap")).unwrap();
        let current =
            kodare_core::platform::os::canonicalize(revision.join("usr/bin/kodare")).unwrap();
        let snap = dir.path().join("snap/kodare/42");
        assert_eq!(
            snap_exe(&current, Some(snap.clone())),
            Some(dir.path().join("snap/kodare/current/usr/bin/kodare"))
        );
        // A binary outside the (resolved) $SNAP keeps its own path.
        assert_eq!(snap_exe(Path::new("/usr/bin/kodare"), Some(snap)), None);
    }

    #[test]
    fn claude_config_dir_is_honoured_only_when_absolute() {
        let abs = crate::test_abs;
        let home = Some(abs("/home/u").into());
        let at = |d: Option<&str>| {
            let d = d.map(|d| if d.starts_with('/') { abs(d) } else { d.into() });
            settings_location_from(d.map(Into::into), home.clone())
        };
        assert_eq!(
            at(Some("/x/claude")).path,
            Some(abs("/x/claude/settings.json"))
        );
        assert_eq!(at(Some("/x/claude")).note, None);
        let rel = at(Some("rel/claude"));
        assert_eq!(rel.path, Some(abs("/home/u/.claude/settings.json")));
        assert!(rel.note.unwrap().contains("rel/claude"));
        assert_eq!(at(Some("")), at(None));
        assert_eq!(at(None).path, Some(abs("/home/u/.claude/settings.json")));
        assert_eq!(settings_location_from(None, Some("rel".into())).path, None);
    }

    #[test]
    fn the_flatpak_runs_its_helper_in_its_sandbox_and_knows_it_as_its_own() {
        let exe = Path::new("/app/bin/kodare");
        let hook = hook_value_for(exe, Some("app.kodare.Kodare"));
        assert_eq!(
            hook["command"],
            "flatpak run --command=kodare-statusline app.kodare.Kodare"
        );
        assert!(is_hook(&hook));
        // Another application id (a development build) is Kodare's too; anything else is not.
        let cmd = |c: &str| serde_json::json!({ "type": "command", "command": c });
        assert!(is_hook(&cmd(
            "flatpak run --command=kodare-statusline app.kodare.Kodare.Devel"
        )));
        for other in [
            "flatpak run --command=kodare-statusline ",
            "flatpak run --command=kodare-statusline app",
            "flatpak run --command=kodare-statusline app.kodare.Kodare; rm -rf ~",
            "flatpak run --command=kodare-statusline app.kodare.Kodare hook",
            "flatpak run --command=other app.kodare.Kodare",
        ] {
            assert!(!is_hook(&cmd(other)), "{other}");
        }
        // Natively the binary's own helper, as before (none next to this path: `kodare statusline`).
        // Windows' word is double-quoted (`quoted`, for Git Bash).
        let word = if cfg!(windows) {
            r#""/app/bin/kodare" statusline"#
        } else {
            "'/app/bin/kodare' statusline"
        };
        assert_eq!(hook_value_for(exe, None)["command"], word);
        assert_eq!(hook_value(exe), hook_value_for(exe, None));
    }

    #[test]
    fn stamps_sort_by_time() {
        assert_eq!(stamp(0), "1970-01-01T00-00-00.000Z");
        assert_eq!(stamp(1_795_000_000_123), "2026-11-18T11-06-40.123Z");
    }
}
