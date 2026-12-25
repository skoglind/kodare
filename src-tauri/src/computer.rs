//! The page's question about the computer's load (`kodare_terminals::computer`).

use tauri::{AppHandle, Manager};

pub use kodare_terminals::computer::*;

use crate::terminals::Terminals;

/// The computer's level and what Kodare and its terminals use now; null where the system does not tell.
#[tauri::command(async)]
pub fn computer_read(app: AppHandle) -> Option<ComputerView> {
    let terminals = app.state::<Terminals>();
    let view = app.state::<Computer>().look(&terminals)?;
    let config = crate::paths::config_dir();
    let rules = crate::settings::load(config.as_deref(), None)
        .settings
        .claude
        .usage_rules;
    Some(ComputerView {
        holds: rules.computer && !terminals.hooked().is_empty(),
        ..view
    })
}
