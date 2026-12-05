//! Settings: the Tauri commands and the writes (REQ-PER-05, REQ-AIW-08, AC-M9-03). The readers — the files, the
//! output types, [`load`] — live in [`kodare_core::settings`] (T-DEC-01) and are re-exported here, so
//! `crate::settings::…` names both.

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

/// Where the settings files are (SET-05): the global file and, with `id`, that project's two files; each with whether it
/// exists yet.
#[tauri::command(async)]
pub fn settings_files(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: Option<String>,
) -> crate::error::AppResult<SettingsFiles> {
    let root = id.map(|id| registry.root(&id)).transpose()?;
    Ok(settings_files_of(
        crate::paths::config_dir().as_deref(),
        root.as_deref(),
    ))
}

/// Shows a settings file in the system file manager (SET-05; D-077 stays: the keys that run programs are still edited
/// by hand, and the global file is outside every project, so this is how it is found). Only the three fixed files; a
/// file not created yet is refused with a word on when it will be.
#[tauri::command]
pub async fn settings_reveal(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    which: SettingsFileKind,
    id: Option<String>,
) -> crate::error::AppResult<()> {
    use crate::error::AppError;
    let (target, folder) = match which {
        SettingsFileKind::Global => {
            let dir = crate::paths::config_dir().ok_or_else(|| {
                AppError::Unavailable("neither XDG_CONFIG_HOME nor HOME is usable".into())
            })?;
            (global_settings_path(&dir), dir)
        }
        SettingsFileKind::Project | SettingsFileKind::Shared => {
            let id = id.ok_or_else(|| AppError::Invalid("a project is needed".into()))?;
            let root = registry.root(&id)?;
            let path = if which == SettingsFileKind::Project {
                project_settings_path(&root)
            } else {
                shared_config_path(&root)
            };
            (path, root.join(crate::project::registry::KODARE_DIR))
        }
    };
    if !target.is_file() {
        return Err(AppError::Invalid(format!(
            "{} does not exist yet; Kodare creates it when a setting there is first changed",
            target.display()
        )));
    }
    crate::fs::reveal::show(target, folder).await
}

/// Sets one Kodare-owned key (dotted path, e.g. `terminal.fontSize`) in the global `settings.json`: [`write_global`]
/// without a baseline check (the font size, written by Kodare itself as the user zooms).
pub fn write_global_key(
    config_dir: &Path,
    dotted: &str,
    value: serde_json::Value,
) -> crate::error::AppResult<()> {
    write_global_key_backed_up(config_dir, dotted, value, None)
}

/// [`write_global_key`], first backing up the file it replaces into `backups` (REQ-DOC-25); no backup, no write.
pub fn write_global_key_backed_up(
    config_dir: &Path,
    dotted: &str,
    value: serde_json::Value,
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<()> {
    write_global(
        config_dir,
        &[(dotted.to_owned(), value)],
        Expected::Any,
        backups,
    )
    .map(|_| ())
}

/// What the global file must be for a write to go ahead (AC-M9-03).
#[derive(Debug, Clone, PartialEq)]
pub enum Expected {
    /// Whatever it is now (Kodare's own font-size write).
    Any,
    /// As it was read: its [`SettingsLoaded::global_version`] (`None`: there was no file).
    Version(Option<String>),
}

/// Writes Kodare-owned keys (dotted paths) into the global `settings.json` (REQ-AIW-08, AC-M9-03), keeping every other
/// key and value as it is, in the file's key order (serde_json `preserve_order`). A `null` value removes the key. One
/// write at a time; atomic (temporary file + rename); through a symlinked file (dotfile repositories). Refused, with
/// the file untouched: a file that is not a JSON object (a hand-edited typo is never replaced), a parent key that is
/// not an object, a value the settings reader would not accept, and — with [`Expected::Version`] — a file that
/// changed since it was read (`Changed`). A missing file is created. Returns the written file's version (its
/// SHA-256), the baseline of the next write (F-M9-R-05).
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
        // A symlink whose target is missing is refused: writing would replace the link with a regular file and
        // break the user's dotfile setup (F-T-M2-06-04).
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

/// One read-modify-write of a project's two files at a time: the baseline check and both writes happen under it.
static PROJECT_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Writes keys into a project's settings (D-103, Q2) as [`write_global`] does the global file, except that neither a
/// symlinked `.kodare` nor a symlinked file is written through (they are not read either). A missing `.kodare` folder
/// or file is created. Each key goes to the file its value comes from (D-147): a [`SHAREABLE`] key the local
/// `settings.json` does not set goes to the shared `config.json` (when the value may be shared there; an absolute or
/// outside AI workspace folder stays local), every other key to `settings.json`; removing a key set in neither file
/// writes nothing. `expected` is the version of both files together ([`project_version`]); the returned version is the
/// next baseline.
pub fn write_project(
    root: &Path,
    patch: &[(String, serde_json::Value)],
    expected: Expected,
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    let _guard = PROJECT_WRITE.lock().unwrap_or_else(|e| e.into_inner());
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
        let shareable = SHAREABLE.contains(&key.as_str()) && !local_sets(key);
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

/// Moves `keys` from the project's local `settings.json` into the shared `config.json` (Q2, D-147): the user's
/// "Share with the project". Each key must be [`SHAREABLE`], set in the local file, with a value config.json may hold;
/// config.json is written first, then the keys are removed from settings.json. `expected` as for [`write_project`].
pub fn share_project_keys(
    root: &Path,
    keys: &[String],
    expected: Expected,
    backups: Option<&crate::fs::backup::Store>,
) -> crate::error::AppResult<String> {
    use crate::error::AppError;
    let _guard = PROJECT_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    check_project_paths(root)?;
    check_project_version(root, &expected)?;
    let local = local_json(root).ok_or_else(|| {
        AppError::Invalid(format!(
            "{} cannot be read; nothing was moved",
            project_settings_path(root).display()
        ))
    })?;
    let mut moved = Vec::new();
    for key in keys {
        if !SHAREABLE.contains(&key.as_str()) {
            return Err(AppError::Invalid(format!(
                "{key} is not shared through config.json; it stays in .kodare/settings.json"
            )));
        }
        let value = get_dotted(&local, key).ok_or_else(|| {
            AppError::Invalid(format!("{key} is not set in .kodare/settings.json"))
        })?;
        if let Some(problem) = shared_value_problem(key, value) {
            return Err(AppError::Invalid(format!("{key} {problem}")));
        }
        moved.push((key.clone(), value.clone()));
    }
    if moved.is_empty() {
        return Err(AppError::Invalid("no setting to share was given".into()));
    }
    write_shared_file(root, &moved, backups)?;
    let removed: Vec<(String, serde_json::Value)> = moved
        .into_iter()
        .map(|(k, _)| (k, serde_json::Value::Null))
        .collect();
    write_local_file(root, &removed, backups)?;
    Ok(project_version(root).unwrap_or_default())
}

/// Refuses a symlinked `.kodare`, `settings.json` or `config.json`, and creates a missing `.kodare` folder.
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

/// `Changed` when either project file is no longer the one read.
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

/// The backup keys of a project's two settings files: their paths relative to the root, as the editor's backups of the
/// same files use. A bare `settings.json` / `config.json` would share one series with the project's own top-level file
/// of that name, so settings writes would push out its backups and Restore backup would offer Kodare's file (PR-A-02).
pub const PROJECT_SETTINGS_BACKUP_KEY: &str = ".kodare/settings.json";
pub const SHARED_CONFIG_BACKUP_KEY: &str = ".kodare/config.json";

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
                PROJECT_SETTINGS_BACKUP_KEY,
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
                SHARED_CONFIG_BACKUP_KEY,
            )
        }),
        false,
    )
}

/// The read-modify-write of a settings file at `path` (already resolved): see [`write_global`]. `validate` reads the
/// patched file the way it will be loaded; a notice about a written key refuses the write. `private`: the file is in
/// Kodare's config folder and, when new, is created 0600 (SEC-09).
fn write_file(
    path: &Path,
    patch: &[(String, serde_json::Value)],
    expected: Expected,
    validate: impl FnOnce(&mut Reader),
    backup: Option<(&crate::fs::backup::Store, String, &str)>,
    private: bool,
) -> crate::error::AppResult<String> {
    use crate::error::AppError;
    // One read-modify-write at a time, so concurrent commands never lose each other's keys (F-M2-Q-07).
    static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let current = match crate::persist::read_json_file(path, crate::persist::Source::Config) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(AppError::io_at(path, e)),
    };
    if let Expected::Version(version) = &expected {
        let now: Option<String> = current.as_deref().map(version_of);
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
    // What the reader would say about the written keys: a value it would not use (or would use only in part) is not
    // written. Found by key (STAB-18): a notice about another key that merely names this one does not refuse it.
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
    if private {
        crate::persist::atomic_write_private(path, &bytes)?;
    } else {
        crate::persist::atomic_write(path, &bytes)?;
    }
    Ok(version_of(&bytes))
}

/// Sets (or, for `null`, removes) `dotted` in `root`, creating missing parent objects. `Err(parent)` when a parent is
/// there but not an object.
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
                // `preserve_order`, BUG-02).
                obj.shift_remove(*part);
            } else {
                obj.insert((*part).to_string(), value);
            }
            return Ok(());
        }
        if value.is_null() && !obj.contains_key(*part) {
            return Ok(()); // nothing to remove
        }
        node = obj
            .entry((*part).to_string())
            .or_insert_with(|| serde_json::json!({}));
    }
    Ok(())
}

/// One key of a `settings_write_global` call.
#[derive(Debug, serde::Deserialize)]
pub struct SettingPatch {
    pub key: String,
    pub value: serde_json::Value,
}

/// Writes keys the Settings view changes into the global settings (REQ-SET-01, AC-M9-03): only [`WRITABLE`] keys,
/// at most 32 at once, refused with `Changed` when the file is no longer the one read (`baseline`: its
/// `globalVersion`). The previous file is backed up first (REQ-DOC-25).
#[tauri::command(async)]
pub fn settings_write_global(
    watches: tauri::State<'_, crate::fs::watch::Watches>,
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
    if let Some(p) = patch.iter().find(|p| !WRITABLE.contains(&p.key.as_str())) {
        return Err(AppError::Invalid(format!(
            "{} cannot be changed from Kodare; edit settings.json by hand",
            p.key
        )));
    }
    // TASK-000114 (D-077): Claude Code's start arguments only as far as they run no other program and skip no question.
    if let Some(why) = patch
        .iter()
        .filter(|p| p.key == "claude.args")
        .find_map(|p| claude_args_write_problem(&p.value))
    {
        return Err(AppError::Invalid(why));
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
    // T-THEME-c, T-INV-73: every window switches its theme, zoom and fonts at once, also when the file's watch is
    // unavailable (after a write of another key nothing changes there).
    if written.is_ok() {
        appearance.reload_settings(Some(&dir));
    }
    written
}

/// Writes keys the Settings view changes into project `id`'s `.kodare/settings.json` (D-103): only
/// [`PROJECT_WRITABLE`] keys, at most 32 at once, refused with `Changed` when the file is no longer the one read
/// (`baseline`: its `projectVersion`). The previous file is backed up first (REQ-DOC-25). A new `jira.url` written here
/// is the user's own choice: its host counts as confirmed for this project (J4, [`crate::jira_site::confirm_typed`]);
/// so is an AI workspace folder (D-112, [`crate::aiws::confirm_typed_at`]; any value the settings reader takes,
/// [`crate::aiws::check_typed`], since T-M5-06 moved every consumer onto the resolver).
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
    if let Some(p) = patch
        .iter()
        .find(|p| !PROJECT_WRITABLE.contains(&p.key.as_str()))
    {
        return Err(AppError::Invalid(format!(
            "{} cannot be changed in a project from Kodare",
            p.key
        )));
    }
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let patch: Vec<(String, serde_json::Value)> =
        patch.into_iter().map(|p| (p.key, p.value)).collect();
    crate::aiws::check_typed(&patch)?;
    let host_before = crate::jira_site::project_host(&root);
    let aiws_before = crate::aiws::project_directory(&root);
    let version = write_project(
        &root,
        &patch,
        Expected::Version(baseline),
        Some(&crate::fs::backup::Store::system()),
    )?;
    // A Jira site the user typed here counts as confirmed (J4); a failure leaves it to "Confirm site".
    let _ = crate::jira_site::confirm_typed(
        crate::paths::config_dir().as_deref(),
        (&project_id, &root),
        host_before.as_deref(),
        &patch,
    );
    // So does an AI workspace folder typed here (D-112, RV-04); a failure leaves it unconfirmed.
    let _ = crate::aiws::confirm_typed_at(
        &root,
        &project_id,
        crate::paths::config_dir().as_deref(),
        crate::aiws::resolve::home().as_deref(),
        aiws_before.as_deref(),
        &patch,
    );
    Ok(version)
}

/// Moves keys from project `id`'s local `.kodare/settings.json` into its shared `.kodare/config.json` (Q2, D-147): only
/// [`SHAREABLE`] keys with a value config.json may hold, refused with `Changed` when either file is no longer the one
/// read (`baseline`: its `projectVersion`). Both files are backed up first (REQ-DOC-25). Nothing is confirmed by it:
/// the values were already this project's.
#[tauri::command(async)]
pub fn settings_share_project(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    keys: Vec<String>,
    baseline: Option<String>,
) -> crate::error::AppResult<String> {
    if keys.is_empty() || keys.len() > SHAREABLE.len() {
        return Err(crate::error::AppError::Invalid(format!(
            "between 1 and {} settings can be shared at once",
            SHAREABLE.len()
        )));
    }
    let root = registry.root(&id)?;
    share_project_keys(
        &root,
        &keys,
        Expected::Version(baseline),
        Some(&crate::fs::backup::Store::system()),
    )
}

/// A font size as JSON: whole sizes as integers (`14`, not `14.0`), as a user would write them (F-T-M2-06-03).
pub fn font_size_json(size: f64) -> serde_json::Value {
    if size.fract() == 0.0 {
        serde_json::json!(size as i64)
    } else {
        serde_json::json!(size)
    }
}

/// Stores the terminal font size (Ctrl+= / Ctrl+- / Ctrl+0, REQ-TERM-14) in the global settings.
#[tauri::command(async)]
pub fn settings_set_font_size(
    watches: tauri::State<'_, crate::fs::watch::Watches>,
    size: f64,
) -> crate::error::AppResult<()> {
    if !(FONT_SIZE_MIN..=FONT_SIZE_MAX).contains(&size) {
        return Err(crate::error::AppError::Invalid(format!(
            "font size must be between {FONT_SIZE_MIN} and {FONT_SIZE_MAX}"
        )));
    }
    let dir = crate::paths::ensure_config_dir()?;
    let written = write_global_key_backed_up(
        &dir,
        "terminal.fontSize",
        font_size_json(size),
        Some(&crate::fs::backup::Store::system()),
    );
    // A folder created just now is watched from now on (F-T-M4-05-08).
    watches.watch_global();
    written
}
