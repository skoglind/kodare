//! The Jira API token: in the system's credential store, else from `KODARE_JIRA_TOKEN` and then
//! never stored. The page can set it, delete it and ask whether there is one, never read it. It is
//! zeroed when dropped and never part of an error, a log line or a serialized value.

use serde::Serialize;
use zeroize::Zeroizing;

/// Read when the credential store has no token, or there is none.
pub use kodare_core::child_env::JIRA_TOKEN as ENV_TOKEN;
/// Atlassian's are about 200 characters.
pub const MAX_TOKEN: usize = 4096;

/// Zeroed when dropped, printed as `[secret]`.
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(Zeroizing::new(value))
    }
    /// For the one place that sends it, the Authorization header.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[secret]")
    }
}

/// Errors never hold the value. Kept per Jira host: a token entered for one site is never sent to
/// another, even when `jira.url` changes.
pub trait Store: Send + Sync {
    fn get(&self, host: &str) -> Result<Option<Secret>, String>;
    fn set(&self, host: &str, token: &str) -> Result<(), String>;
    fn delete(&self, host: &str) -> Result<(), String>;
}

pub use crate::platform::keyring::Keyring;

/// Where the token in use comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum TokenStatus {
    Keyring,
    Env,
    None,
    /// The credential store cannot be used, and the environment has no token.
    Unavailable {
        reason: String,
    },
    /// The site comes from this project's file and the user has not confirmed it: no token is
    /// stored, read or sent for it.
    Unconfirmed {
        host: String,
    },
}

/// The environment lookup can be replaced, for the tests.
pub struct Secrets {
    store: Box<dyn Store>,
    env: Box<dyn Fn() -> Option<String> + Send + Sync>,
}

/// Read once, then removed from Kodare's environment, so no child process inherits it. Call before
/// any thread or child starts.
static ENV_CAPTURED: std::sync::OnceLock<Option<Zeroizing<String>>> = std::sync::OnceLock::new();

pub fn capture_env_token() {
    ENV_CAPTURED.get_or_init(|| {
        let value = std::env::var(ENV_TOKEN).ok().map(Zeroizing::new);
        std::env::remove_var(ENV_TOKEN);
        value
    });
}

impl Secrets {
    pub fn new(store: Box<dyn Store>, env: Box<dyn Fn() -> Option<String> + Send + Sync>) -> Self {
        Self { store, env }
    }

    /// The app's, with the environment's token from [`capture_env_token`].
    pub fn with_store(store: Box<dyn Store>) -> Self {
        Self::new(
            store,
            Box::new(|| {
                ENV_CAPTURED
                    .get()
                    .and_then(|v| v.as_ref().map(|s| s.to_string()))
            }),
        )
    }

    fn env_token(&self) -> Option<Secret> {
        (self.env)()
            .map(|t| Secret::new(t.trim().to_owned()))
            .filter(|t| !t.expose().is_empty())
    }

    /// The credential store's, else the environment's, which is never stored.
    pub fn token(&self, host: &str) -> Result<Option<Secret>, String> {
        self.token_for(host, true)
    }

    /// The environment's token only when `env_ok`, for a site from the global settings: a project's
    /// file must not choose where it goes.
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

    /// The environment's token counts only when `env_ok`, as in [`Self::token_for`].
    pub fn status_for(&self, host: Option<&str>, env_ok: bool) -> TokenStatus {
        let env = env_ok && self.env_token().is_some();
        let Some(host) = host else {
            // Without a site only an environment token can be in use.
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

    /// Trimmed. Refused: empty, too long, or with control characters.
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

/// The token's key in the store.
pub fn host_of(url: Option<&str>) -> Option<String> {
    url.and_then(|u| reqwest::Url::parse(u).ok())
        .and_then(|u| u.host_str().map(str::to_owned))
}

/// `scheme://host[:port]/path`: no default port, query, fragment or trailing slash, the host in
/// lower case. A project's Jira site is compared and confirmed by this.
pub fn origin_of(url: Option<&str>) -> Option<String> {
    let u = url.and_then(|u| reqwest::Url::parse(u).ok())?;
    let host = u.host_str()?;
    let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!(
        "{}://{host}{port}{}",
        u.scheme(),
        u.path().trim_end_matches('/')
    ))
}
