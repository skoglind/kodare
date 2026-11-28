//! The Jira API token (REQ-CRED-01..03, ADR-0013, T-M11-01): kept in the system's credential store (Secret Service:
//! KWallet / ksecretd on KDE, GNOME Keyring), else read from `KODARE_JIRA_TOKEN` per use and never stored. The
//! frontend can set, delete and ask *whether* there is one — never read it. The token lives in a zeroizing type and
//! is never part of an error, a log line or a serialized value.

use serde::Serialize;
use zeroize::Zeroizing;

/// The environment variable read when the credential store has no token (or there is none).
pub const ENV_TOKEN: &str = "KODARE_JIRA_TOKEN";
const SERVICE: &str = "kodare";
const ACCOUNT: &str = "jira-token";
/// Longest token accepted (Atlassian API tokens are about 200 characters).
pub const MAX_TOKEN: usize = 4096;

/// A secret value: zeroed when dropped, printed as `[secret]`.
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(Zeroizing::new(value))
    }
    /// The value, for the one place that sends it (the Authorization header).
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[secret]")
    }
}

/// Where tokens are kept. Errors are plain descriptions without the value.
/// Tokens are kept per Jira host (F-M11-S-02): a token entered for one site is never sent to another, even when
/// `jira.url` changes.
pub trait Store: Send + Sync {
    fn get(&self, host: &str) -> Result<Option<Secret>, String>;
    fn set(&self, host: &str, token: &str) -> Result<(), String>;
    fn delete(&self, host: &str) -> Result<(), String>;
}

/// The system's credential store through the `keyring` crate (Secret Service).
pub struct Keyring;

impl Keyring {
    fn entry(host: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, &format!("{ACCOUNT}@{host}")).map_err(|e| describe(&e))
    }
}

/// A keyring error as text; the crate's errors carry no secret values, but only known kinds are described.
fn describe(e: &keyring::Error) -> String {
    match e {
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
            "the system's credential store (Secret Service) is not available".into()
        }
        keyring::Error::NoEntry => "no token is stored".into(),
        keyring::Error::TooLong(..) => "the token is too long for the credential store".into(),
        _ => "the credential store refused the request".into(),
    }
}

impl Store for Keyring {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        match Self::entry(host)?.get_password() {
            Ok(p) => Ok(Some(Secret::new(p))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(describe(&e)),
        }
    }
    fn set(&self, host: &str, token: &str) -> Result<(), String> {
        Self::entry(host)?
            .set_password(token)
            .map_err(|e| describe(&e))
    }
    fn delete(&self, host: &str) -> Result<(), String> {
        match Self::entry(host)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(describe(&e)),
        }
    }
}

/// Where the token in use comes from (REQ-CRED-02: the UI shows which).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum TokenStatus {
    Keyring,
    Env,
    None,
    /// The credential store cannot be used (and no environment token): why.
    Unavailable {
        reason: String,
    },
    /// The site comes from this project's file and the user has not confirmed it yet (J4): no token is stored, read
    /// or sent for it.
    Unconfirmed {
        host: String,
    },
}

/// The token store of the app, with the environment lookup injectable (tests).
pub struct Secrets {
    store: Box<dyn Store>,
    env: Box<dyn Fn() -> Option<String> + Send + Sync>,
}

/// `KODARE_JIRA_TOKEN` as Kodare started with it: read once, then removed from Kodare's environment, so no terminal,
/// agent, git or CLI child inherits it (F-M11-S-01). Call before any thread or child starts.
static ENV_CAPTURED: std::sync::OnceLock<Option<Zeroizing<String>>> = std::sync::OnceLock::new();

pub fn capture_env_token() {
    ENV_CAPTURED.get_or_init(|| {
        let value = std::env::var(ENV_TOKEN).ok().map(Zeroizing::new);
        std::env::remove_var(ENV_TOKEN);
        value
    });
}

impl Default for Secrets {
    fn default() -> Self {
        Self::new(
            Box::new(Keyring),
            Box::new(|| {
                ENV_CAPTURED
                    .get()
                    .and_then(|v| v.as_ref().map(|s| s.to_string()))
            }),
        )
    }
}

impl Secrets {
    pub fn new(store: Box<dyn Store>, env: Box<dyn Fn() -> Option<String> + Send + Sync>) -> Self {
        Self { store, env }
    }

    fn env_token(&self) -> Option<Secret> {
        (self.env)()
            .map(|t| Secret::new(t.trim().to_owned()))
            .filter(|t| !t.expose().is_empty())
    }

    /// The token to use: the credential store's, else the environment's (read now, never stored).
    pub fn token(&self, host: &str) -> Result<Option<Secret>, String> {
        self.token_for(host, true)
    }

    /// As [`Self::token`], the environment's token only when `env_ok` (the global file's site, D-111: a project's
    /// file must not choose where it goes).
    pub fn token_for(&self, host: &str, env_ok: bool) -> Result<Option<Secret>, String> {
        let env = || self.env_token().filter(|_| env_ok);
        match self.store.get(host) {
            Ok(Some(t)) => Ok(Some(t)),
            Ok(None) => Ok(env()),
            Err(reason) => match env() {
                Some(t) => Ok(Some(t)),
                None => Err(reason),
            },
        }
    }

    pub fn status(&self, host: Option<&str>) -> TokenStatus {
        self.status_for(host, true)
    }

    /// As [`Self::status`], counting the environment's token only when `env_ok` (see [`Self::token_for`]).
    pub fn status_for(&self, host: Option<&str>, env_ok: bool) -> TokenStatus {
        let env = env_ok && self.env_token().is_some();
        let Some(host) = host else {
            // No site set: only an environment token can be in use.
            return if env {
                TokenStatus::Env
            } else {
                TokenStatus::None
            };
        };
        match self.store.get(host) {
            Ok(Some(_)) => TokenStatus::Keyring,
            Ok(None) if env => TokenStatus::Env,
            Ok(None) => TokenStatus::None,
            Err(_) if env => TokenStatus::Env,
            Err(reason) => TokenStatus::Unavailable { reason },
        }
    }

    /// Stores `token` (trimmed). Refused: empty, too long, or with control characters.
    pub fn set(&self, host: &str, token: &str) -> Result<(), String> {
        let token = Zeroizing::new(token.trim().to_owned());
        if token.is_empty() {
            return Err("the token is empty".into());
        }
        if token.len() > MAX_TOKEN || token.chars().any(char::is_control) {
            return Err("that is not an API token (too long, or with control characters)".into());
        }
        self.store.set(host, &token)
    }

    pub fn delete(&self, host: &str) -> Result<(), String> {
        self.store.delete(host)
    }
}

/// The host of `url` (the token's key in the store).
pub fn host_of(url: Option<&str>) -> Option<String> {
    url.and_then(|u| reqwest::Url::parse(u).ok())
        .and_then(|u| u.host_str().map(str::to_owned))
}

/// The token status for `site` (J4: a site waiting for confirmation is `unconfirmed`, and the store is not asked).
pub fn status_of(secrets: &Secrets, site: &crate::jira_site::Site) -> TokenStatus {
    match site.unconfirmed_host() {
        Some(host) => TokenStatus::Unconfirmed {
            host: host.to_owned(),
        },
        None => secrets.status_for(site.host.as_deref(), site.env_ok),
    }
}

/// The host of `site` for a token change, refused without a site or before the site is confirmed (J4).
fn host_or_refuse(site: &crate::jira_site::Site) -> crate::error::AppResult<&str> {
    let Some(host) = site.host.as_deref() else {
        return Err(crate::error::AppError::Invalid(
            "set the Jira site first: the token is kept for that site".into(),
        ));
    };
    if site.unconfirmed {
        return Err(crate::error::AppError::Invalid(format!(
            "confirm the Jira site {host} first: it comes from this project's file"
        )));
    }
    Ok(host)
}

/// Stores `token` for the site `site`, which must be `seen` (the host the user saw when typing it, TOCTOU: the file
/// may have changed since) and confirmed (J4).
pub fn token_set_at(
    secrets: &Secrets,
    site: &crate::jira_site::Site,
    seen: &str,
    token: &str,
) -> crate::error::AppResult<TokenStatus> {
    if let Some(now) = site.host.as_deref().filter(|h| *h != seen) {
        return Err(crate::error::AppError::Changed(format!(
            "The Jira site is now {now}, not {seen}; the token was not stored. Look at the site, then save the token again"
        )));
    }
    let host = host_or_refuse(site)?;
    secrets
        .set(host, token)
        .map_err(crate::error::AppError::Unavailable)?;
    Ok(status_of(secrets, site))
}

/// Removes the token of `site` (refused before the site is confirmed, J4).
pub fn token_delete_at(
    secrets: &Secrets,
    site: &crate::jira_site::Site,
) -> crate::error::AppResult<TokenStatus> {
    let host = host_or_refuse(site)?;
    secrets
        .delete(host)
        .map_err(crate::error::AppError::Unavailable)?;
    Ok(status_of(secrets, site))
}

/// Stores the token for project `project_id`'s Jira site (D-111; the global one without a project). `host` is the
/// site the user saw: a different site now refuses (TOCTOU, J4).
#[tauri::command(async)]
pub fn jira_token_set(
    secrets: tauri::State<'_, Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    token: String,
    host: String,
    project_id: Option<String>,
) -> crate::error::AppResult<TokenStatus> {
    let token = Zeroizing::new(token);
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    token_set_at(&secrets, &site, &host, &token)
}

#[tauri::command(async)]
pub fn jira_token_delete(
    secrets: tauri::State<'_, Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: Option<String>,
) -> crate::error::AppResult<TokenStatus> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    token_delete_at(&secrets, &site)
}

#[tauri::command(async)]
pub fn jira_token_status(
    secrets: tauri::State<'_, Secrets>,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    project_id: Option<String>,
) -> crate::error::AppResult<TokenStatus> {
    let site = crate::jira_site::site_for(&registry, project_id.as_deref())?;
    Ok(status_of(&secrets, &site))
}
