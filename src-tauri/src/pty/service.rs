//! Whether the terminals run in this Kodare or in a service that outlives its window (`kodare_terminals::service`): the
//! user's choice in Settings, read once at start.

use serde::Serialize;
use tauri::State;

use super::manager::MemoryKill;
use crate::error::AppResult;
use crate::platform::terminal_scope::Group;
use crate::terminals::{Place, Terminals, Unseen};

/// Kodare's terminals. Nothing is started here: a service only for the first terminal. `name`: this build's, on D-Bus.
pub fn terminals(
    name: &str,
    killed: impl Fn(MemoryKill) + Send + Sync + Clone + 'static,
) -> Terminals {
    let here = Terminals::here(Group::kodare(), killed.clone());
    #[cfg(target_os = "linux")]
    {
        let config = crate::paths::config_dir();
        let wanted = crate::settings::load(config.as_deref(), None)
            .settings
            .terminal
            .service;
        remove_old_copies(wanted);
        here.with_service(launch(name), wanted, killed)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = name;
        here
    }
}

#[cfg(target_os = "linux")]
fn is_appimage() -> bool {
    use crate::install_kind::{install_kind, InstallKind};
    install_kind() == InstallKind::AppImage
}

/// Of the AppImage's programs; also when Kodare is installed another way by now.
#[cfg(target_os = "linux")]
fn remove_old_copies(wanted: bool) {
    let keep = (wanted && is_appimage()).then_some(crate::KODARE_VERSION);
    if let Some(data) = kodare_terminals::service::launch::data_dir() {
        std::thread::spawn(move || kodare_terminals::service::copies::tidy(&data, keep));
    }
}

#[cfg(target_os = "linux")]
fn launch(name: &str) -> Result<kodare_terminals::service::launch::Launch, String> {
    use kodare_terminals::service::launch::Launch;
    let of = if is_appimage() {
        Launch::of_appimage
    } else {
        Launch::of_this
    };
    of(name, crate::KODARE_VERSION).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceView {
    /// This system can have one.
    pub offered: bool,
    pub place: Place,
    /// They end when Kodare is closed, but those the user let go on.
    pub unseen: Vec<Unseen>,
}

/// Where the terminals run, for Settings.
#[tauri::command(async)]
pub fn terminal_service_read(terminals: State<'_, Terminals>) -> ServiceView {
    ServiceView {
        offered: cfg!(target_os = "linux"),
        // First: it looks for a service from before.
        unseen: terminals.unseen(),
        place: terminals.place(),
    }
}

#[tauri::command(async)]
pub fn terminal_service_end(
    terminals: State<'_, Terminals>,
    sessions: Vec<String>,
) -> AppResult<()> {
    terminals.end_unseen(&sessions)
}

/// At the close that follows, the terminals of these projects go on in the service.
#[tauri::command(async)]
pub fn terminal_service_keep(terminals: State<'_, Terminals>, projects: Vec<String>) {
    terminals.keep(&projects);
}

/// What `--service` asks of the terminals' service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceCommand {
    Status,
    Stop,
}

/// `kodare --service …`, without a window: what is said, and the exit code.
#[cfg(target_os = "linux")]
pub fn command(name: &str, command: ServiceCommand) -> (String, i32) {
    use kodare_terminals::service::doing;
    let client = match launch(name).and_then(|l| l.find(|_| {}).map_err(|e| e.to_string())) {
        Ok(Some(client)) => client,
        Ok(None) => return ("The terminals' service does not run.\n".into(), 1),
        Err(e) => return (format!("kodare: {e}\n"), 1),
    };
    let said = client.list().and_then(|all| match command {
        ServiceCommand::Status => Ok(doing::status(&client.build, client.pid, &all)),
        ServiceCommand::Stop => {
            if all.iter().any(doing::saves) {
                eprintln!("The worklog is saved first, for at most two minutes. Run this again to end it at once.");
            }
            client.stop_after_saving().map(|()| {
                format!(
                    "Ended the terminals' service and {}.\n",
                    doing::count(all.len())
                )
            })
        }
    });
    match said {
        Ok(text) => (text, 0),
        Err(e) => (format!("kodare: {e}\n"), 1),
    }
}

#[cfg(not(target_os = "linux"))]
pub fn command(_: &str, _: ServiceCommand) -> (String, i32) {
    (
        "kodare: this system has no terminals' service yet\n".into(),
        1,
    )
}
