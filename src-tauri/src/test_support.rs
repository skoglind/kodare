//! The E2E build's switches, behind the `test-support` Cargo feature that no release build has.
//! `KODARE_E2E_JIRA_BASE` (`http://127.0.0.1:<port>` only) names the suite's fake Jira: every Jira
//! request goes there instead of the configured site, and tokens are kept in memory, so a run never
//! starts a Secret Service or sends the test token anywhere else.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use zeroize::Zeroizing;

use crate::secrets::{Secret, Store};

pub const ENV_JIRA_BASE: &str = "KODARE_E2E_JIRA_BASE";

static JIRA_BASE: OnceLock<Option<String>> = OnceLock::new();

/// Once; then removed from the environment, so no child inherits it. Call before any thread or
/// child starts.
pub fn capture_env() {
    JIRA_BASE.get_or_init(|| {
        let value = std::env::var(ENV_JIRA_BASE)
            .ok()
            .filter(|v| !v.trim().is_empty());
        std::env::remove_var(ENV_JIRA_BASE);
        value
    });
}

/// None before [`capture_env`] ran.
pub fn jira_base() -> Option<&'static str> {
    JIRA_BASE.get().and_then(|v| v.as_deref())
}

/// Per host; empty at start, gone with the process.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, Zeroizing<String>>>);

impl Store for MemoryStore {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        let tokens = lock(&self.0);
        Ok(tokens.get(host).map(|t| Secret::new(t.to_string())))
    }
    fn set(&self, host: &str, token: &str) -> Result<(), String> {
        let mut tokens = lock(&self.0);
        tokens.insert(host.to_owned(), Zeroizing::new(token.to_owned()));
        Ok(())
    }
    fn delete(&self, host: &str) -> Result<(), String> {
        let mut tokens = lock(&self.0);
        tokens.remove(host);
        Ok(())
    }
}
