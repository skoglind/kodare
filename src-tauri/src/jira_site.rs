//! Which Jira site a project may use. A project's `.kodare/settings.json` is untrusted: a cloned
//! repository could name any host and so steer the user's API token there. A site only the
//! project's file names is used after the user confirmed it, or trusts the project; until then no
//! request is made and no token is stored, read or deleted. Confirmations are kept in Kodare's own
//! config folder by the project's UUID **and** canonical root: a repository carrying another
//! project's UUID does not inherit them.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::persist::{load_app_state, update_private, Source, Versioned};
use crate::secrets::{Secrets, TokenStatus};
use crate::settings::JiraSettings;

pub const TRUST_FILE: &str = "jira-trust.json";
pub const TRUST_VERSION: u32 = 1;

/// For the project with this UUID at this canonical root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmed {
    pub project_id: uuid::Uuid,
    pub root: String,
    /// `https://host[:port]/path`. A host alone, as an older Kodare wrote it, means `https://host`,
    /// port 443, no path.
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

fn entry(project: &uuid::Uuid, root: &Path, origin: &str) -> Option<Confirmed> {
    Some(Confirmed {
        project_id: *project,
        root: root.to_str()?.to_owned(),
        host: origin.to_ascii_lowercase(),
    })
}

/// `stored` may be a host alone.
fn covers(stored: &str, origin: &str) -> bool {
    stored == origin || (!stored.contains("://") && format!("https://{stored}") == origin)
}

/// `root` is canonical. False without a config folder or a usable file.
pub fn is_confirmed(
    config_dir: Option<&Path>,
    project: &uuid::Uuid,
    root: &Path,
    origin: &str,
) -> bool {
    let (Some(dir), Some(want)) = (config_dir, entry(project, root, origin)) else {
        return false;
    };
    load_app_state::<TrustFile>(&trust_path(dir), Source::Config)
        .value
        .sites
        .iter()
        .any(|c| {
            c.project_id == want.project_id && c.root == want.root && covers(&c.host, &want.host)
        })
}

/// `root` is canonical.
pub fn confirm(
    config_dir: &Path,
    project: &uuid::Uuid,
    root: &Path,
    origin: &str,
) -> AppResult<()> {
    let want = entry(project, root, origin)
        .ok_or_else(|| AppError::Invalid(format!("{} is not a UTF-8 path", root.display())))?;
    update_private(
        config_dir,
        &trust_path(config_dir),
        &WRITE,
        |trust: &mut TrustFile| {
            if trust.sites.contains(&want) {
                return false;
            }
            trust.sites.push(want);
            true
        },
    )
}

/// Refused by the settings reader, with nothing else in effect: named with the reader's notice, not
/// as missing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefusedSetting {
    /// `jira.url` or `jira.email`.
    pub key: String,
    pub reason: String,
}

/// As one project, or the global settings, sees it now.
#[derive(Debug, Clone, PartialEq)]
pub struct Site {
    pub settings: JiraSettings,
    /// Of `settings.url`: the token's key.
    pub host: Option<String>,
    /// Of `settings.url`, with the base path: what is compared and confirmed.
    pub origin: Option<String>,
    /// Only the project's file names this host, and the user has neither confirmed it nor trusts
    /// the project: no request, no token.
    pub unconfirmed: bool,
    /// The host is the global file's.
    pub env_ok: bool,
    /// Values the settings reader refused, with nothing else in effect.
    pub refused: Vec<RefusedSetting>,
}

impl Site {
    /// Shown to the user as the "host" of the question.
    pub fn unconfirmed_host(&self) -> Option<&str> {
        self.origin.as_deref().filter(|_| self.unconfirmed)
    }
}

pub type ProjectKey<'a> = (&'a uuid::Uuid, &'a Path);

/// Settings and confirmations are read now; without a project the global site.
pub fn site_at(config_dir: Option<&Path>, project: Option<ProjectKey<'_>>) -> Site {
    let mut notices = Vec::new();
    let global = config_dir
        .map(|d| {
            crate::settings::load_global(&crate::settings::global_settings_path(d), &mut notices)
        })
        .unwrap_or_default();
    let global_origin = crate::secrets::origin_of(global.jira.url.as_deref());
    let own = project.map(|(_, root)| crate::settings::load_project(root, &mut notices));
    let from_project = own.as_ref().is_some_and(|p| p.jira_url.is_some());
    let settings = crate::settings::merge(global, own).jira;
    let host = crate::secrets::host_of(settings.url.as_deref());
    let origin = crate::secrets::origin_of(settings.url.as_deref());
    let is_global = origin.is_some() && origin == global_origin;
    let unconfirmed = match (&origin, project) {
        (Some(h), Some((id, root))) if from_project && !is_global => {
            !is_confirmed(config_dir, id, root, h)
                && !kodare_core::project_trust::is_trusted(config_dir, id, root)
        }
        _ => false,
    };
    let refused = refused_settings(&notices, &settings);
    Site {
        settings,
        host,
        origin,
        unconfirmed,
        env_ok: is_global,
        refused,
    }
}

/// A refused value that left an earlier good one in effect is not among them: the site works.
fn refused_settings(notices: &[String], settings: &JiraSettings) -> Vec<RefusedSetting> {
    let unset = [
        ("jira.url", settings.url.is_none()),
        ("jira.email", settings.email.is_none()),
    ];
    let mut out = Vec::new();
    for (key, _) in unset.into_iter().filter(|(_, unset)| *unset) {
        for notice in notices.iter().filter(|n| is_about(n, key)) {
            out.push(RefusedSetting {
                key: key.to_owned(),
                reason: notice.clone(),
            });
        }
    }
    out
}

/// "<file>: <key> must be …; using the default.", or its section is not an object ("<file>: jira
/// must be an object; …").
fn is_about(notice: &str, key: &str) -> bool {
    notice.contains(&format!(": {key} ")) || notice.contains(": jira must be an object")
}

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

/// `Changed` unless `origin` is what the project's site resolves to now: the file may have changed
/// since it was shown. What is recorded is the backend's own resolution.
pub fn confirm_at(
    config_dir: Option<&Path>,
    project: ProjectKey<'_>,
    origin: &str,
) -> AppResult<Site> {
    let now = site_at(config_dir, Some(project));
    if now.origin.as_deref() != Some(origin) {
        return Err(AppError::Changed(format!(
            "The Jira site is now {}, not {origin}; nothing was confirmed. Look at it, then confirm again",
            now.origin.as_deref().unwrap_or("not set")
        )));
    }
    if !now.unconfirmed {
        return Ok(now);
    }
    let dir = config_dir.ok_or_else(|| {
        AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set; nothing was confirmed".into())
    })?;
    confirm(dir, project.0, project.1, origin)?;
    Ok(site_at(config_dir, Some(project)))
}

/// A `jira.url` the user typed in Kodare's Settings counts as confirmed. Called after the write
/// with the origin from before it: only one that differs is confirmed, so saving the form again
/// with a site the file brought confirms nothing.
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
    let Some(origin) = crate::secrets::origin_of(Some(typed.trim())) else {
        return Ok(());
    };
    if before == Some(origin.as_str()) {
        return Ok(());
    }
    match config_dir {
        Some(dir) => confirm(dir, project.0, project.1, &origin),
        None => Ok(()),
    }
}

/// Read before a write, for [`confirm_typed`].
pub fn project_origin(root: &Path) -> Option<String> {
    let mut notices = Vec::new();
    let own = crate::settings::load_project(root, &mut notices);
    crate::secrets::origin_of(own.jira_url.as_deref())
}

/// The key store may ask the user to unlock it: off the async workers, as the three below.
#[tauri::command]
pub async fn jira_site_confirm(
    app: tauri::AppHandle,
    project_id: String,
    host: String,
) -> AppResult<TokenStatus> {
    crate::proc::blocking_result(move || {
        let registry = app.state::<crate::project::registry::Registry>();
        let id = registry.project_id(&project_id)?;
        let root = registry.root(&project_id)?;
        let site = confirm_at(crate::paths::config_dir().as_deref(), (&id, &root), &host)?;
        Ok(status_of(&app.state::<Secrets>(), &site))
    })
    .await
}

/// For an unconfirmed site the store is not asked.
pub fn status_of(secrets: &Secrets, site: &Site) -> TokenStatus {
    match site.unconfirmed_host() {
        Some(host) => TokenStatus::Unconfirmed {
            host: host.to_owned(),
        },
        None => secrets.status_for(site.host.as_deref(), site.env_ok),
    }
}

/// Refused without a site, or before the site is confirmed.
fn host_or_refuse(site: &Site) -> AppResult<&str> {
    let Some(host) = site.host.as_deref() else {
        return Err(AppError::Invalid(
            "set the Jira site first: the token is kept for that site".into(),
        ));
    };
    if site.unconfirmed {
        return Err(AppError::Invalid(format!(
            "confirm the Jira site {host} first: it comes from this project's file"
        )));
    }
    Ok(host)
}

/// The site must be `seen`, the host the user saw when typing the token (the file may have changed
/// since), and confirmed.
pub fn token_set_at(
    secrets: &Secrets,
    site: &Site,
    seen: &str,
    token: &str,
) -> AppResult<TokenStatus> {
    if let Some(now) = site.host.as_deref().filter(|h| *h != seen) {
        return Err(AppError::Changed(format!(
            "The Jira site is now {now}, not {seen}; the token was not stored. Look at the site, then save the token again"
        )));
    }
    let host = host_or_refuse(site)?;
    secrets.set(host, token).map_err(AppError::Unavailable)?;
    Ok(status_of(secrets, site))
}

/// Refused before the site is confirmed.
pub fn token_delete_at(secrets: &Secrets, site: &Site) -> AppResult<TokenStatus> {
    let host = host_or_refuse(site)?;
    secrets.delete(host).map_err(AppError::Unavailable)?;
    Ok(status_of(secrets, site))
}

/// `host` is the site the user saw: another one now refuses.
#[tauri::command]
pub async fn jira_token_set(
    app: tauri::AppHandle,
    token: String,
    host: String,
    project_id: Option<String>,
) -> AppResult<TokenStatus> {
    let token = zeroize::Zeroizing::new(token);
    let set = move |secrets: &Secrets, site: &Site| token_set_at(secrets, site, &host, &token);
    with_site(app, project_id, set).await
}

#[tauri::command]
pub async fn jira_token_delete(
    app: tauri::AppHandle,
    project_id: Option<String>,
) -> AppResult<TokenStatus> {
    with_site(app, project_id, token_delete_at).await
}

#[tauri::command]
pub async fn jira_token_status(
    app: tauri::AppHandle,
    project_id: Option<String>,
) -> AppResult<TokenStatus> {
    with_site(app, project_id, |secrets, site| {
        Ok(status_of(secrets, site))
    })
    .await
}

async fn with_site(
    app: tauri::AppHandle,
    project_id: Option<String>,
    f: impl FnOnce(&Secrets, &Site) -> AppResult<TokenStatus> + Send + 'static,
) -> AppResult<TokenStatus> {
    crate::proc::blocking_result(move || {
        let site = site_for(
            &app.state::<crate::project::registry::Registry>(),
            project_id.as_deref(),
        )?;
        f(&app.state::<Secrets>(), &site)
    })
    .await
}
