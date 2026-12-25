//! The system's credential store: Secret Service, the login Keychain or the Credential Manager. The
//! service and account names are the stored credentials' identity: a token the `keyring` crate
//! stored (until version 3) is found by them. An unsigned macOS build gets a Keychain prompt per
//! access.

#[cfg(target_os = "macos")]
use apple_native_keyring_store::keychain::Store as SystemStore;
use keyring_core::{api::CredentialStoreApi, Entry, Error};
#[cfg(windows)]
use windows_native_keyring_store::Store as SystemStore;
#[cfg(target_os = "linux")]
use zbus_secret_service_keyring_store::Store as SystemStore;

use crate::secrets::{Secret, Store};

const SERVICE: &str = "kodare";
const ACCOUNT: &str = "jira-token";

#[cfg(target_os = "macos")]
const STORE: &str = "the Keychain";
#[cfg(windows)]
const STORE: &str = "the Windows Credential Manager";
#[cfg(not(any(target_os = "macos", windows)))]
const STORE: &str = "Secret Service";

pub struct Keyring;

impl Keyring {
    /// Connects anew each time: a store that was locked, missing or restarted works again at the
    /// next use.
    fn entry(host: &str) -> Result<Entry, String> {
        SystemStore::new()
            .and_then(|store| store.build(SERVICE, &format!("{ACCOUNT}@{host}"), None))
            .map_err(|e| describe(&e))
    }
}

/// Only known kinds are described, though the crate's errors carry no secret values.
fn describe(e: &Error) -> String {
    match e {
        Error::NoStorageAccess(_) | Error::PlatformFailure(_) => {
            format!("the system's credential store ({STORE}) is not available")
        }
        Error::NoEntry => "no token is stored".into(),
        Error::TooLong(..) => "the token is too long for the credential store".into(),
        _ => "the credential store refused the request".into(),
    }
}

impl Store for Keyring {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        match Self::entry(host)?.get_password() {
            Ok(p) => Ok(Some(Secret::new(p))),
            Err(Error::NoEntry) => Ok(None),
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
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(describe(&e)),
        }
    }
}
