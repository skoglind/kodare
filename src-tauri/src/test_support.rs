//! The E2E build's test-only switches (T-INV-47, WA-39, SEC-14, D-263, D-264): compiled only with the `test-support`
//! Cargo feature, which the end-to-end build turns on and no release build has (SEC-15).
//!
//! `KODARE_E2E_JIRA_BASE` (`http://127.0.0.1:<port>` only) names the suite's fake Jira: every Jira request goes there
//! instead of the configured `https://` site (whose host still keys the token), and the token store is one in memory,
//! so a run never asks a Secret Service — the test session's private D-Bus would start a real one — and never sends
//! the test token anywhere else. Without the variable the build behaves as a normal one.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use zeroize::Zeroizing;

use crate::secrets::{Secret, Store};

/// The environment variable that names the fake Jira (the E2E configuration sets it).
pub const ENV_JIRA_BASE: &str = "KODARE_E2E_JIRA_BASE";

static JIRA_BASE: OnceLock<Option<String>> = OnceLock::new();

/// Reads `KODARE_E2E_JIRA_BASE` once and removes it from Kodare's environment, so no terminal or child inherits it.
/// Call before any thread or child starts (as [`crate::secrets::capture_env_token`]).
pub fn capture_env() {
    JIRA_BASE.get_or_init(|| {
        let value = std::env::var(ENV_JIRA_BASE)
            .ok()
            .filter(|v| !v.trim().is_empty());
        std::env::remove_var(ENV_JIRA_BASE);
        value
    });
}

/// The fake Jira's address when this run was started with one ([`capture_env`] not called: none).
pub fn jira_base() -> Option<&'static str> {
    JIRA_BASE.get().and_then(|v| v.as_deref())
}

/// A token store in memory, per host, for a run against the fake Jira: empty at start, gone with the process.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, Zeroizing<String>>>);

impl Store for MemoryStore {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        let tokens = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Ok(tokens.get(host).map(|t| Secret::new(t.to_string())))
    }
    fn set(&self, host: &str, token: &str) -> Result<(), String> {
        let mut tokens = self.0.lock().unwrap_or_else(|e| e.into_inner());
        tokens.insert(host.to_owned(), Zeroizing::new(token.to_owned()));
        Ok(())
    }
    fn delete(&self, host: &str) -> Result<(), String> {
        let mut tokens = self.0.lock().unwrap_or_else(|e| e.into_inner());
        tokens.remove(host);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_keeps_tokens_per_host() {
        let store = MemoryStore::default();
        assert!(store.get("a.example").unwrap().is_none());
        store.set("a.example", "one").unwrap();
        assert_eq!(store.get("a.example").unwrap().unwrap().expose(), "one");
        assert!(store.get("b.example").unwrap().is_none());
        store.delete("a.example").unwrap();
        assert!(store.get("a.example").unwrap().is_none());
    }

    #[test]
    fn no_fake_jira_without_the_variable_being_captured() {
        // The unit tests never call `capture_env`: every Jira client goes to its configured site.
        assert_eq!(jira_base(), None);
    }
}
