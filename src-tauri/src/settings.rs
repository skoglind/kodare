//! The settings' commands and writes. The readers are in [`kodare_core::settings`] and re-exported here.

use kodare_core::hex::sha256_hex;
use kodare_core::sync::lock;
use std::fs;
use std::path::Path;

pub use kodare_core::settings::*;

use crate::persist::Source;

#[tauri::command(async)]
pub fn settings_load(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: Option<String>,
) -> crate::error::AppResult<SettingsLoaded> {
    let root = id.map(|id| registry.root(&id)).transpose()?;
    Ok(load(crate::paths::config_dir().as_deref(), root.as_deref()))
}

/// [`write_global`] without a baseline check: the font size, written by Kodare itself as the user zooms.
/// Backs the replaced file up into `backups` first; no backup, no write.
pub fn write_global_key(
    config_dir: &Path,
    dotted: &str,
    value: serde_json::Value,
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    write_global(
        config_dir,
        &[(dotted.to_owned(), value)],
        Expected::Any,
        backups,
    )
}

/// What the global file must be for a write to go ahead.
#[derive(Debug, Clone, PartialEq)]
pub enum Expected {
    Any,
    /// As it was read: its [`SettingsLoaded::global_version`] (`None`: there was no file).
    Version(Option<String>),
}

/// Writes keys (dotted paths) into the global `settings.json`, keeping every other key, value and the order; `null`
/// removes a key. Atomic, one write at a time, through a symlinked file. Refused, with the file untouched: a file
/// that is not a JSON object (a hand-edited typo is never replaced), a parent key that is not an object, a value the
/// reader would not accept, and a file that changed since `expected`. Returns the written file's SHA-256, the
/// baseline of the next write.
pub fn write_global(
    config_dir: &Path,
    patch: &[(String, serde_json::Value)],
    expected: Expected,
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    use crate::error::AppError;
    let link = global_settings_path(config_dir);
    let path = match kodare_core::platform::os::canonicalize(&link) {
        Ok(target) => target,
        // Writing through a link without a target would replace it with a regular file and break the user's dotfile
        // setup.
        Err(_) if std::fs::symlink_metadata(&link).is_ok_and(|m| m.file_type().is_symlink()) => {
            return Err(AppError::Invalid(format!(
                "{} is a symbolic link to a missing file; restore its target before changing settings in Kodare",
                link.display()
            )))
        }
        Err(_) => link,
    };
    write_file(
        &path,
        patch,
        expected,
        |r| read_global_keys(r, &mut GlobalSettings::default()),
        backups.map(|b| {
            (
                b,
                crate::fs::backup::GLOBAL_SETTINGS_SCOPE.to_owned(),
                SETTINGS_FILE,
            )
        }),
        true,
    )
}

/// The baseline check and both files' writes happen under it.
static PROJECT_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// As [`write_global`], but never through a symlinked `.kodare` or file (they are not read either). Each key goes to
/// the file its value comes from: a [`is_shareable`] key the local `settings.json` does not set to the shared
/// `config.json` (unless the value must stay local, as an outside AI workspace folder), every other key to
/// `settings.json`. `expected` and the returned version are of both files together ([`project_version`]).
pub fn write_project(
    root: &Path,
    patch: &[(String, serde_json::Value)],
    expected: Expected,
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    if let Some((key, _)) = patch.iter().find(|(key, _)| !is_project_writable(key)) {
        return Err(crate::error::AppError::Invalid(format!(
            "{key} cannot be changed in a project from Kodare"
        )));
    }
    let _guard = lock(&PROJECT_WRITE);
    check_project_paths(root)?;
    check_project_version(root, &expected)?;
    let local = local_json(root);
    let local_sets = |key: &str| local.as_ref().is_some_and(|l| get_dotted(l, key).is_some());
    let shared_sets = |key: &str| {
        crate::persist::read_json_file(&shared_config_path(root), Source::Project)
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .is_some_and(|v| get_dotted(&v, key).is_some())
    };
    let mut to_shared = Vec::new();
    let mut to_local = Vec::new();
    for (key, value) in patch {
        let shareable = is_shareable(key) && !local_sets(key);
        if value.is_null() {
            if local_sets(key) {
                to_local.push((key.clone(), value.clone()));
            } else if shared_sets(key) {
                to_shared.push((key.clone(), value.clone()));
            }
        } else if shareable && shared_value_problem(key, value).is_none() {
            to_shared.push((key.clone(), value.clone()));
        } else {
            to_local.push((key.clone(), value.clone()));
        }
    }
    if !to_shared.is_empty() {
        write_shared_file(root, &to_shared, backups)?;
    }
    if !to_local.is_empty() {
        write_local_file(root, &to_local, backups)?;
    }
    Ok(project_version(root).unwrap_or_default())
}

/// Refuses a symlink, and creates a missing `.kodare` folder.
fn check_project_paths(root: &Path) -> crate::error::AppResult<()> {
    use crate::error::AppError;
    let dir = root.join(crate::project::registry::KODARE_DIR);
    for p in [
        &dir,
        &project_settings_path(root),
        &shared_config_path(root),
    ] {
        if fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(AppError::Invalid(format!(
                "{} is a symbolic link; project settings are not written through it",
                p.display()
            )));
        }
    }
    if !dir.is_dir() {
        fs::create_dir_all(&dir).map_err(|e| AppError::io_at(&dir, e))?;
    }
    Ok(())
}

fn check_project_version(root: &Path, expected: &Expected) -> crate::error::AppResult<()> {
    if let Expected::Version(version) = expected {
        if &project_version(root) != version {
            return Err(crate::error::AppError::Changed(format!(
                "{} changed on disk since Kodare read it; nothing was written. Look at the files, then make the change again",
                root.join(crate::project::registry::KODARE_DIR).display()
            )));
        }
    }
    Ok(())
}

/// Also their backup keys. A bare `settings.json` would share one series with the project's own top-level file of
/// that name, so settings writes would push out its backups.
pub const PROJECT_SETTINGS_WIRE: &str = ".kodare/settings.json";
pub const SHARED_CONFIG_WIRE: &str = ".kodare/config.json";

fn write_local_file(
    root: &Path,
    patch: &[(String, serde_json::Value)],
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    write_file(
        &project_settings_path(root),
        patch,
        Expected::Any,
        |r| read_project_keys(r, &mut ProjectSettings::default()),
        backups.map(|b| {
            (
                b,
                crate::fs::backup::project_scope(root),
                PROJECT_SETTINGS_WIRE,
            )
        }),
        false,
    )
}

fn write_shared_file(
    root: &Path,
    patch: &[(String, serde_json::Value)],
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    write_file(
        &shared_config_path(root),
        patch,
        Expected::Any,
        |r| read_shared_keys(r, &mut ProjectSettings::default()),
        backups.map(|b| {
            (
                b,
                crate::fs::backup::project_scope(root),
                SHARED_CONFIG_WIRE,
            )
        }),
        false,
    )
}

/// `path` is already resolved. `validate` reads the patched file as it will be loaded; a notice about a written key
/// refuses the write. `private`: in Kodare's config folder, so a new file is created 0600.
fn write_file(
    path: &Path,
    patch: &[(String, serde_json::Value)],
    expected: Expected,
    validate: impl FnOnce(&mut Reader),
    backup: Option<(&crate::fs::backup::Store, String, &str)>,
    private: bool,
) -> crate::error::AppResult<String> {
    use crate::error::AppError;
    // Concurrent commands never lose each other's keys.
    static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = lock(&WRITE);
    let current = match crate::persist::read_json_file(path, crate::persist::Source::Config) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(AppError::io_at(path, e)),
    };
    if let Expected::Version(version) = &expected {
        let now: Option<String> = current.as_deref().map(sha256_hex);
        if &now != version {
            return Err(AppError::Changed(format!(
                "{} changed on disk since Kodare read it; nothing was written. Look at the file, then make the change again",
                path.display()
            )));
        }
    }
    let mut root = match &current {
        Some(bytes) => match serde_json::from_slice::<serde_json::Value>(bytes) {
            Ok(v @ serde_json::Value::Object(_)) => v,
            _ => {
                return Err(AppError::Invalid(format!(
                    "{} is not a valid settings file; fix it before changing settings in Kodare",
                    path.display()
                )))
            }
        },
        None => serde_json::json!({}),
    };
    for (dotted, value) in patch {
        set_dotted(&mut root, dotted, value.clone()).map_err(|parent| {
            AppError::Invalid(format!("{}: {parent} is not an object", path.display()))
        })?;
    }
    // A value the reader would not use, or only in part, is not written. Found by key: a notice about another key
    // that merely names this one does not refuse it.
    let mut notices = Vec::new();
    let mut reader = Reader::of_value(root.clone(), path.display().to_string(), &mut notices);
    validate(&mut reader);
    let bad: Vec<String> = patch
        .iter()
        .flat_map(|(key, _)| reader.problems_with(key))
        .collect();
    if !bad.is_empty() {
        return Err(AppError::Invalid(bad.join(" ")));
    }
    let mut bytes = serde_json::to_vec_pretty(&root)
        .map_err(|e| AppError::Invalid(format!("could not serialize settings: {e}")))?;
    bytes.push(b'\n');
    if let Some((store, scope, name)) = backup {
        if path.is_file() {
            store.backup(&scope, Path::new(name), path)?;
        }
    }
    // The user's editor may have saved it meanwhile.
    let version = current.as_deref().map(sha256_hex);
    let unchanged = || crate::persist::unchanged_since(path, version.as_deref());
    if private {
        crate::persist::atomic_write_private_if(path, &bytes, unchanged)?;
    } else {
        crate::persist::atomic_write_if(path, &bytes, unchanged)?;
    }
    Ok(sha256_hex(&bytes))
}

/// Creates missing parent objects; `Err(parent)` when a parent is not an object.
fn set_dotted(
    root: &mut serde_json::Value,
    dotted: &str,
    value: serde_json::Value,
) -> Result<(), String> {
    let parts: Vec<&str> = dotted.split('.').collect();
    let mut node = root;
    for (i, part) in parts.iter().enumerate() {
        let obj = node.as_object_mut().ok_or_else(|| parts[..i].join("."))?;
        if i + 1 == parts.len() {
            if value.is_null() {
                // `shift_remove`: the keys after it keep their order (`remove` is a swap-remove with
                // `preserve_order`).
                obj.shift_remove(*part);
            } else {
                obj.insert((*part).to_string(), value);
            }
            return Ok(());
        }
        if value.is_null() && !obj.contains_key(*part) {
            return Ok(());
        }
        node = obj
            .entry((*part).to_string())
            .or_insert_with(|| serde_json::json!({}));
    }
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
pub struct SettingPatch {
    pub key: String,
    pub value: serde_json::Value,
}

/// Only [`is_writable`] keys, at most 32 at once; `Changed` when the file is no longer the one read (`baseline`). The
/// previous file is backed up first.
#[tauri::command(async)]
pub fn settings_write_global(
    watches: tauri::State<'_, crate::files::watch::Watches>,
    appearance: tauri::State<'_, crate::appearance::Appearance>,
    patch: Vec<SettingPatch>,
    baseline: Option<String>,
) -> crate::error::AppResult<String> {
    use crate::error::AppError;
    if patch.is_empty() || patch.len() > 32 {
        return Err(AppError::Invalid(
            "between 1 and 32 settings can be written at once".into(),
        ));
    }
    if let Some(p) = patch.iter().find(|p| !is_writable(&p.key)) {
        return Err(AppError::Invalid(format!(
            "{} cannot be changed from Kodare; edit settings.json by hand",
            p.key
        )));
    }
    let dir = crate::paths::ensure_config_dir()?;
    let patch: Vec<(String, serde_json::Value)> =
        patch.into_iter().map(|p| (p.key, p.value)).collect();
    let written = write_global(
        &dir,
        &patch,
        Expected::Version(baseline),
        Some(&crate::fs::backup::Store::system()),
    );
    watches.watch_global();
    // At once, also when the file's watch is unavailable.
    if written.is_ok() {
        appearance.reload_settings(Some(&dir));
    }
    written
}

/// As [`settings_write_global`], for [`is_project_writable`] keys. A Jira site or an AI workspace folder written here
/// is the user's own choice and counts as confirmed for this project.
#[tauri::command(async)]
pub fn settings_write_project(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    patch: Vec<SettingPatch>,
    baseline: Option<String>,
) -> crate::error::AppResult<String> {
    use crate::error::AppError;
    if patch.is_empty() || patch.len() > 32 {
        return Err(AppError::Invalid(
            "between 1 and 32 settings can be written at once".into(),
        ));
    }
    if let Some(p) = patch.iter().find(|p| !is_project_writable(&p.key)) {
        return Err(AppError::Invalid(format!(
            "{} cannot be changed in a project from Kodare",
            p.key
        )));
    }
    let root = registry.root(&id)?;
    kodare_core::project::held::check(&root)?;
    let project_id = registry.project_id(&id)?;
    let patch: Vec<(String, serde_json::Value)> =
        patch.into_iter().map(|p| (p.key, p.value)).collect();
    crate::aiws::check_typed(&patch)?;
    let host_before = crate::jira_site::project_origin(&root);
    let aiws_before = crate::aiws::project_directory(&root);
    let version = write_project(
        &root,
        &patch,
        Expected::Version(baseline),
        Some(&crate::fs::backup::Store::system()),
    )?;
    // A failure leaves it to "Confirm site".
    let _ = crate::jira_site::confirm_typed(
        crate::paths::config_dir().as_deref(),
        (&project_id, &root),
        host_before.as_deref(),
        &patch,
    );
    // A failure leaves it unconfirmed.
    let _ = crate::aiws::confirm_typed_at(
        &crate::aiws::At::here(root, project_id),
        aiws_before.as_deref(),
        &patch,
    );
    Ok(version)
}

/// Whole sizes as integers (`14`, not `14.0`), as a user would write them.
pub fn font_size_json(size: f64) -> serde_json::Value {
    if size.fract() == 0.0 {
        serde_json::json!(size as i64)
    } else {
        serde_json::json!(size)
    }
}

/// Returns the file's new version, the baseline of the next write.
#[tauri::command(async)]
pub fn settings_set_font_size(
    watches: tauri::State<'_, crate::files::watch::Watches>,
    size: f64,
) -> crate::error::AppResult<String> {
    if !(FONT_SIZE_MIN..=FONT_SIZE_MAX).contains(&size) {
        return Err(crate::error::AppError::Invalid(format!(
            "font size must be between {FONT_SIZE_MIN} and {FONT_SIZE_MAX}"
        )));
    }
    let dir = crate::paths::ensure_config_dir()?;
    let written = write_global_key(
        &dir,
        "terminal.fontSize",
        font_size_json(size),
        Some(&crate::fs::backup::Store::system()),
    );
    // A folder created just now is watched from now on.
    watches.watch_global();
    written
}
