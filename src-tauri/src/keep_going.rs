//! When the user was last here ([`kodare_terminals::keep_going`]).

use std::sync::atomic::{AtomicI64, Ordering};

use kodare_core::time::now_ms;
use tauri::State;

pub use kodare_terminals::keep_going::*;

/// The user's last key or click in any window, in ms since the epoch.
pub struct UserAt(AtomicI64);

impl Default for UserAt {
    fn default() -> Self {
        Self(AtomicI64::new(now_ms()))
    }
}

/// Every window's page says so, a few times a minute at most.
#[tauri::command]
pub fn user_here(user: State<'_, UserAt>) {
    user.0.store(now_ms(), Ordering::Relaxed);
}

impl UserAt {
    pub fn ms(&self) -> i64 {
        self.0.load(Ordering::Relaxed)
    }

    /// How long ago, in ms.
    pub fn quiet_ms(&self) -> i64 {
        now_ms() - self.ms()
    }
}
