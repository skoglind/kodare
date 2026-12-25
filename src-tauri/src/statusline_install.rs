//! Installs `kodare statusline` as Claude Code's statusline, opt-in and reversible. Claude Code's
//! `settings.json` is the user's:
//! - Only `statusLine` changes; the previous value is kept in `<config>/statusline.json`, for the
//!   hook to chain and the removal to put back.
//! - Nothing is written unless the file is still the one previewed, checked again just before the
//!   rename, as Claude Code writes it too.
//! - The whole file is backed up first; without a backup, or when it does not parse, nothing is
//!   written.
//! - A removal is refused when the user has changed `statusLine` since.

use std::path::{Path, PathBuf};

use kodare_core::hex::sha256_hex;
use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
pub use crate::pty::hooks::{hook_binary_file, live_path, quoted, HOOK_BINARY};

const KEY: &str = "statusLine";

pub use kodare_terminals::claude_settings::{
    claude_settings_path, settings_location, settings_location_from, SettingsLocation,
};

/// Of the names of backups made before the general store.
const LEGACY_PREFIX: &str = "settings.json.";

/// The whole-file backups of Claude Code's settings.
pub fn backup_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("backups").join("claude-settings")
}

/// What Settings shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallStatus {
    /// Claude Code's `settings.json`.
    pub path: String,
    /// Why it is not where `CLAUDE_CONFIG_DIR` says.
    pub note: Option<String>,
    /// Null without a config folder.
    pub backup_dir: Option<String>,
    /// This Kodare's hook is the statusline now.
    pub installed: bool,
    /// Kodare's hook with another path (a moved or older install): Install repairs it.
    pub other_path: bool,
    /// What a removal puts back (pretty JSON); null: it removes the key.
    pub restores: Option<String>,
    /// Kodare's record of the previous statusline is missing or unreadable: a removal can only
    /// remove the key.
    pub record_missing: bool,
    /// `statusLine` now (pretty JSON); null when not set.
    pub current: Option<String>,
    /// Pretty JSON.
    pub proposed: String,
    /// Its SHA-256, the baseline of an install or removal; null: no file.
    pub version: Option<String>,
    /// Why nothing can be installed.
    pub problem: Option<String>,
}

/// The `statusLine` value for the binary at `exe`: the small `kodare-statusline` next to it when it
/// is there, else `kodare statusline`.
pub fn hook_value(exe: &Path) -> Value {
    let exe = live_path(exe);
    let small = exe.with_file_name(hook_binary_file());
    let command = if small.is_file() {
        quoted(&small)
    } else {
        format!("{} statusline", quoted(&exe))
    };
    serde_json::json!({ "type": "command", "command": command })
}

/// Kodare's hook, also a moved install's. Only the forms Kodare writes: a quoted path whose file
/// name is `kodare…` and ` statusline`, or the quoted `kodare-statusline`.
fn is_hook(v: &Value) -> bool {
    if v.get("type").and_then(Value::as_str) != Some("command") {
        return false;
    }
    let Some(c) = v.get("command").and_then(Value::as_str) else {
        return false;
    };
    #[cfg(unix)]
    let (q, small_end) = ('\'', format!("/{HOOK_BINARY}'"));
    // The double-quoted word of `quoted`, with `.exe`.
    #[cfg(windows)]
    let (q, small_end) = ('"', format!("/{}\"", hook_binary_file()));
    let path = c
        .strip_suffix(" statusline")
        .filter(|p| p.starts_with(q) && p.ends_with(q))
        .map(|p| (p, false))
        .or_else(|| (c.starts_with(q) && c.ends_with(&small_end)).then_some((c, true)));
    path.is_some_and(|(p, small)| {
        let name = p.trim_matches(q).rsplit('/').next().unwrap_or("");
        // Tauri names the AppImage `Kodare_<version>_<arch>.AppImage`.
        small || name.to_ascii_lowercase().starts_with("kodare")
    })
}

pub(crate) struct Read {
    pub(crate) path: PathBuf,
    pub(crate) root: Value,
    /// None: no file.
    pub(crate) text: Option<String>,
    pub(crate) version: Option<String>,
}

fn read_bytes(path: &Path) -> AppResult<Option<Vec<u8>>> {
    match crate::persist::read_json_file(path, crate::persist::Source::Config) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::io_at(path, e)),
    }
}

/// Through a link, as Claude Code does. A missing file is `{}` with no version; a link without a
/// target is refused, as writing would replace the user's link with a file.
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
                path,
                root,
                text: Some(text),
                version: Some(sha256_hex(&bytes)),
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
            version: None,
        }),
    }
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// For the binary `exe`.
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

fn record_path(config_dir: &Path) -> PathBuf {
    config_dir.join(crate::statusline::PREVIOUS_FILE)
}

/// `{"version": 1, "previous": …, "installed": …}`; None when missing, unreadable, or failing the
/// hook's checks. Remove then only removes the key, and a repair keeps no previous statusline.
fn read_record(config_dir: &Path) -> Option<Value> {
    crate::statusline::read_record(config_dir).filter(|v| {
        v.get("version").and_then(Value::as_u64) == Some(RECORD_VERSION)
            && v.get("previous").is_some()
    })
}

pub const RECORD_VERSION: u64 = 1;

/// A newer Kodare's record: this one can neither read the statusline to put back nor replace the
/// record without losing it, so Install and Remove leave both files.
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

/// With an error that names the folder.
fn create_private_dir(dir: &Path) -> AppResult<()> {
    kodare_core::files::create_private_dir(dir).map_err(|e| AppError::io_at(dir, e))
}

/// Atomic, 0600: the hook trusts only a file that only the user can write.
fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::Invalid("no folder".into()))?;
    create_private_dir(dir)?; // 0700
    kodare_core::persist::atomic_write_owner_only(path, bytes)
}

/// Two-space pretty JSON with a final newline.
fn serialize(expected: &Value) -> Vec<u8> {
    let mut bytes = serde_json::to_vec_pretty(expected).unwrap_or_default();
    bytes.push(b'\n');
    bytes
}

/// Writes `bytes` over the settings `r` read: a backup under `<config_dir>/backups/<scope>` first,
/// a temporary file with an explicit mode, then the file read again just before the rename; nothing
/// is written when it changed since `r`. The theme has a scope of its own, so its frequent copies
/// do not push out older ones.
pub(crate) fn write_settings(
    r: &Read,
    bytes: &[u8],
    config_dir: &Path,
    scope: &str,
) -> AppResult<()> {
    if r.text.is_some() {
        let base = config_dir.join("backups");
        create_private_dir(&base)?;
        let store = crate::fs::backup::Store::at(base);
        // Older versions' copies sit as `settings.json.<stamp>.bak` in the scope folder: into the
        // store first.
        store.import_legacy(scope, &r.path, LEGACY_PREFIX);
        store.backup(scope, &r.path, &r.path)?;
    }
    let dir = r
        .path
        .parent()
        .ok_or_else(|| AppError::Invalid("no folder".into()))?;
    create_private_dir(dir)?;
    kodare_core::persist::atomic_write_private_if(&r.path, bytes, || {
        kodare_core::persist::unchanged_since(&r.path, r.version.as_deref())
    })
}

fn changed(settings: &Path) -> AppError {
    AppError::Changed(format!(
        "{} changed since the preview; nothing was written. Look at the new preview and try again",
        settings.display()
    ))
}

/// Refused unless the file is still at `version`. The previous value is stored first, so a failed
/// write leaves nothing the hook could misuse. Over Kodare's own hook with another path it repairs
/// the command and keeps the record.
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
        return Ok(());
    }
    refuse_newer_record(config_dir)?;
    let record = if current.as_ref().is_some_and(is_hook) {
        // A repair: the user's statusline from before stays the one to chain and put back.
        read_record(config_dir).map_or(Value::Null, |old| {
            serde_json::json!({
                "version": RECORD_VERSION,
                "previous": old.get("previous").cloned().unwrap_or(Value::Null),
                "installed": hook,
            })
        })
    } else {
        Value::Null
    };
    let record = if record.is_null() {
        serde_json::json!({
            "version": RECORD_VERSION,
            "previous": current.as_ref().filter(|c| !is_hook(c)).cloned().unwrap_or(Value::Null),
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
    let bytes = serialize(&expected);
    write_settings(&r, &bytes, config_dir, "claude-settings")
}

/// The previous value back, or the key removed. Refused unless the file is still at `version` and
/// `statusLine` is still Kodare's.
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
    match record.get("previous") {
        Some(prev) if !prev.is_null() => {
            obj.insert(KEY.into(), prev.clone());
        }
        _ => {
            obj.shift_remove(KEY); // the other keys keep their order
        }
    }
    let bytes = serialize(&expected);
    write_settings(&r, &bytes, config_dir, "claude-settings")?;
    let _ = std::fs::remove_file(record_path(config_dir));
    Ok(())
}

/// Where Kodare runs from. An AppImage's binary is in a mount that goes away when Kodare exits, so
/// the AppImage file itself is used, but only when this binary is inside its mount: `$APPIMAGE` may
/// be another AppImage's, inherited.
fn exe() -> AppResult<PathBuf> {
    let current = std::env::current_exe()
        .map_err(|e| AppError::Io(format!("where Kodare runs from: {e}")))?;
    let (appimage, appdir) = crate::install_kind::appimage_vars();
    Ok(crate::install_kind::appimage_exe(&current, appimage, appdir).unwrap_or(current))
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
    // Nothing updates the last snapshot any more.
    let runtime = crate::platform::runtime_dir();
    if let Some(p) = crate::statusline::snapshot_path(runtime.as_deref()) {
        let _ = std::fs::remove_file(p);
    }
    Ok(InstallStatus {
        note,
        ..status(&s, Some(&c), &exe()?)
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_windows_path_is_one_word_for_git_bash() {
        assert_eq!(
            quoted(Path::new(r"C:\Users\a$b`c\kodare-statusline.exe")),
            r#""C:/Users/a\$b\`c/kodare-statusline.exe""#
        );
    }
}
