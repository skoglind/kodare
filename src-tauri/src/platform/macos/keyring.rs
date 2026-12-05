//! The system's credential store on macOS (TASK-000023, PLAT-13; REQ-CRED-01, ADR-0013): the login Keychain through
//! the `keyring` crate's `apple-native` feature (a macOS-only dependency). Without that feature the crate would
//! silently use a mock store that keeps nothing (PLAT-01, table 1.2). The same service and account names as on Linux.
//!
//! An unsigned build gets a Keychain prompt per access ("Kodare wants to use your confidential information"); a signed
//! one is trusted by its signature after the first "Always Allow".

use crate::secrets::{Secret, Store};

const SERVICE: &str = "kodare";
const ACCOUNT: &str = "jira-token";

/// The login Keychain through the `keyring` crate.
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
            "the system's credential store (the Keychain) is not available".into()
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
