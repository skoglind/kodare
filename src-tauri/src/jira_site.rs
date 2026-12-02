//! Which Jira site a project may use (J4, D-131, RV-01, T-SAFE-06). A project's `.kodare/settings.json` is untrusted
//! (ADR-0002): a cloned repository could name any host and so steer the user's API token there. A site that only a
//! project's file names (its host differs from the global file's) is used only after the user confirmed that host
//! once for that project; until then no request is made, no token is stored, read or deleted for it, and every Jira
//! command answers `unconfirmed { host }`.
//!
//! A trusted project (D-135, [`crate::project_trust`]) needs no confirmation: its file's site is accepted. A host
//! confirmed here before keeps counting for an untrusted project.
//!
//! Confirmations live in Kodare's own `$XDG_CONFIG_HOME/kodare/jira-trust.json`, keyed by the project's UUID **and**
//! its canonical root (a repository carrying another project's UUID does not inherit them, RV-05) and the host.
//! Versioned app state ([`crate::persist`]): written atomically; an unusable file is moved aside and nothing counts as
//! confirmed. A site the user types in Kodare's Settings counts as confirmed in the same step
//! ([`confirm_typed`]).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, save_versioned, Source, Versioned};
use crate::settings::JiraSettings;

pub const TRUST_FILE: &str = "jira-trust.json";
pub const TRUST_VERSION: u32 = 1;

/// One confirmation: this host for the project with this UUID at this canonical root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmed {
    pub project_id: uuid::Uuid,
    pub root: String,
    pub host: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustFile {
    pub version: u32,
    #[serde(default)]
    pub sites: Vec<Confirmed>,
}

impl Default for TrustFile {
    fn default() -> Self {
        Self {
            version: TRUST_VERSION,
            sites: Vec::new(),
        }
    }
}

impl Versioned for TrustFile {
    const VERSION: u32 = TRUST_VERSION;
    fn version(&self) -> u32 {
        self.version
    }
}

/// One read-modify-write at a time, so two confirmations never lose each other.
static WRITE: Mutex<()> = Mutex::new(());

pub fn trust_path(config_dir: &Path) -> PathBuf {
    config_dir.join(TRUST_FILE)
}

fn entry(project: &uuid::Uuid, root: &Path, host: &str) -> Option<Confirmed> {
    Some(Confirmed {
        project_id: *project,
        root: root.to_str()?.to_owned(),
        host: host.to_ascii_lowercase(),
    })
}

/// Whether the user confirmed `host` for the project `project` at canonical `root` (false without a config directory
/// or a usable file).
pub fn is_confirmed(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    host: &str,
) -> bool {
    let (Some(dir), Some(want)) = (config_dir, entry(project, root, host)) else {
        return false;
    };
    load_app_state::<TrustFile>(&trust_path(dir), Source::Config)
        .value
        .sites
        .contains(&want)
}

/// Records that the user confirmed `host` for the project `project` at canonical `root` (idempotent). The config
/// directory is created when missing.
pub fn confirm(config_dir: &Path, project: &uuid::Uuid, root: &Path, host: &str) -> AppResult<()> {
    let want = entry(project, root, host)
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?;
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::create_dir_all(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    let file = trust_path(config_dir);
    let loaded = load_app_state::<TrustFile>(&file, Source::Config);
    if !loaded.writable {
        return Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
            format!("{} cannot be replaced", file.display())
        })));
    }
    let mut trust = loaded.value;
    if trust.sites.contains(&want) {
        return Ok(());
    }
    trust.sites.push(want);
    save_versioned(&file, &trust)
}

/// The Jira site as one project (or the global settings) sees it now.
#[derive(Debug, Clone, PartialEq)]
pub struct Site {
    /// The effective Jira settings (D-109, D-111).
    pub settings: JiraSettings,
    /// The host of `settings.url` (the token's key).
    pub host: Option<String>,
    /// Only the project's file names this host, the user has not confirmed it for this project and does not trust the
    /// project (D-135): no request, no token (J4).
    pub unconfirmed: bool,
    /// The environment's token may go to this host: it is the global file's (D-111).
    pub env_ok: bool,
    /// `jira.url` / `jira.email` values the settings reader refused, with nothing else in effect: each with the
    /// reader's notice (F-M11-R-08).
    pub refused: Vec<crate::jira::RefusedSetting>,
}

impl Site {
    /// The host when the site waits for the user's confirmation.
    pub fn unconfirmed_host(&self) -> Option<&str> {
        self.host.as_deref().filter(|_| self.unconfirmed)
    }
}

/// A project: its UUID and canonical root.
pub type ProjectKey<'a> = (&'a uuid::Uuid, &'a Path);

/// The Jira site of `project` (the global one without a project), with the settings read now and the confirmations
/// from `config_dir`.
pub fn site_at(config_dir: Option<&Path>, project: Option<ProjectKey<'_>>) -> Site {
    let mut notices = Vec::new();
    let global = config_dir
        .map(|d| {
            crate::settings::load_global(&crate::settings::global_settings_path(d), &mut notices)
        })
        .unwrap_or_default();
    let global_host = crate::secrets::host_of(global.jira.url.as_deref());
    let own = project.map(|(_, root)| crate::settings::load_project(root, &mut notices));
    let from_project = own.as_ref().is_some_and(|p| p.jira_url.is_some());
    let settings = crate::settings::merge(global, own).jira;
    let host = crate::secrets::host_of(settings.url.as_deref());
    let is_global = host.is_some() && host == global_host;
    let unconfirmed = match (&host, project) {
        (Some(h), Some((id, root))) if from_project && !is_global => {
            !is_confirmed(config_dir, id, root, h)
                && !crate::project_trust::is_trusted(config_dir, id, root)
        }
        _ => false,
    };
    let refused = refused_settings(&notices, &settings);
    Site {
        settings,
        host,
        unconfirmed,
        env_ok: is_global,
        refused,
    }
}

/// The reader's notices about a `jira.url` or `jira.email` that is not set because its value was refused
/// (F-M11-R-08): the widget and Test connection name it as refused, with the reason, not as missing. A refused value
/// that left an earlier good one in effect (live reload) is not reported here: the site works.
fn refused_settings(
    notices: &[String],
    settings: &JiraSettings,
) -> Vec<crate::jira::RefusedSetting> {
    let unset = [
        ("jira.url", settings.url.is_none()),
        ("jira.email", settings.email.is_none()),
    ];
    let mut out = Vec::new();
    for (key, _) in unset.into_iter().filter(|(_, unset)| *unset) {
        for notice in notices.iter().filter(|n| is_about(n, key)) {
            out.push(crate::jira::RefusedSetting {
                key: key.to_owned(),
                reason: notice.clone(),
            });
        }
    }
    out
}

/// Whether a reader's notice is about the value of `key`: "<file>: <key> must be …; using the default."
/// (`Reader::reject`), or its section is not an object ("<file>: jira must be an object; …").
fn is_about(notice: &str, key: &str) -> bool {
    notice.contains(&format!(": {key} ")) || notice.contains(": jira must be an object")
}

/// [`site_at`] for an open project (`project`: its session id) with Kodare's config directory.
pub fn site_for(
    registry: &crate::project::registry::Registry,
    project: Option<&str>,
) -> AppResult<Site> {
    let key = match project {
        Some(id) => Some((registry.project_id(id)?, registry.root(id)?)),
        None => None,
    };
    let dir = crate::paths::config_dir();
    Ok(site_at(
        dir.as_deref(),
        key.as_ref().map(|(id, root)| (id, root.as_path())),
    ))
}

/// Confirms `host` for `project` (`jira_site_confirm`): `host` must be the host the project's Jira site resolves to
/// now (`Changed` otherwise: the file changed since it was shown). What is recorded is the backend's own resolution.
pub fn confirm_at(
    config_dir: Option<&Path>,
    project: ProjectKey<'_>,
    host: &str,
) -> AppResult<Site> {
    let now = site_at(config_dir, Some(project));
    if now.host.as_deref() != Some(host) {
        return Err(AppError::Changed(format!(
            "The Jira site is now {}, not {host}; nothing was confirmed. Look at it, then confirm again",
            now.host.as_deref().unwrap_or("not set")
        )));
    }
    if !now.unconfirmed {
        return Ok(now);
    }
    let dir = config_dir.ok_or_else(|| {
        AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set; nothing was confirmed".into())
    })?;
    confirm(dir, project.0, project.1, host)?;
    Ok(site_at(config_dir, Some(project)))
}

/// A `jira.url` the user typed in Kodare's Settings (`settings_write_project`) counts as confirmed (J4): called after
/// the write with the host the project's file named before it. Only a host that differs from that one is confirmed
/// (re-saving the form with a site the file brought confirms nothing).
pub fn confirm_typed(
    config_dir: Option<&Path>,
    project: ProjectKey<'_>,
    before: Option<&str>,
    patch: &[(String, serde_json::Value)],
) -> AppResult<()> {
    let Some(typed) = patch
        .iter()
        .rev()
        .find(|(k, _)| k == "jira.url")
        .and_then(|(_, v)| v.as_str())
    else {
        return Ok(());
    };
    let Some(host) = crate::secrets::host_of(Some(typed.trim())) else {
        return Ok(());
    };
    if before == Some(host.as_str()) {
        return Ok(());
    }
    match config_dir {
        Some(dir) => confirm(dir, project.0, project.1, &host),
        None => Ok(()),
    }
}

/// The host a project's own file names now (`None` without one), read before a write ([`confirm_typed`]).
pub fn project_host(root: &Path) -> Option<String> {
    let mut notices = Vec::new();
    let own = crate::settings::load_project(root, &mut notices);
    crate::secrets::host_of(own.jira_url.as_deref())
}

/// Confirms the Jira site a project's file names (J4): `host` is the one the user saw. Answers the token status after
/// it.
#[tauri::command(async)]
pub fn jira_site_confirm(
    secrets: tauri::State<'_, crate::secrets::Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: String,
    host: String,
) -> AppResult<crate::secrets::TokenStatus> {
    let id = registry.project_id(&project_id)?;
    let root = registry.root(&project_id)?;
    let site = confirm_at(crate::paths::config_dir().as_deref(), (&id, &root), &host)?;
    Ok(crate::secrets::status_of(&secrets, &site))
}
