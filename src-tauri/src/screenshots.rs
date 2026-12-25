//! `kodare --screenshot`, also from the menu of the icon beside the clock. The main page is asked, as it knows the active
//! project; the desktop takes the picture, and it is saved among the project's pictures.

use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use kodare_core::files::{self, Links};
use kodare_core::sync::lock;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::error::{AppError, AppResult};
use crate::listeners::Listeners;
use crate::pictures::{self, MAX_PASTED};
use crate::platform::{activation, screenshot};
use crate::proc::blocking_result;
use crate::project::registry::Registry;

/// The menu that was clicked has to leave the screen first.
const MENU_GONE: Duration = Duration::from_millis(400);
/// The user may have to answer the desktop.
const WITHIN: Duration = Duration::from_secs(120);

#[derive(Default)]
pub struct Screenshots {
    listeners: Listeners<()>,
    /// Lets the window come to the front once the picture is taken.
    token: Mutex<Option<String>>,
}

impl Screenshots {
    /// `token`: the desktop's, for the start that asks.
    pub fn ask(&self, token: Option<String>) {
        *lock(&self.token) = token;
        self.listeners.send(&());
    }

    pub fn page_loading(&self, label: &str) {
        self.listeners.page_loading(label);
    }
}

#[tauri::command]
pub fn screenshot_listen(
    webview: tauri::Webview,
    screenshots: State<'_, Screenshots>,
    on_ask: Channel<()>,
) {
    screenshots.listeners.listen(webview.label(), on_ask);
}

/// Takes a picture of the whole screen and saves it in the project; its path. None: the user said no to the desktop's
/// question. The desktop's own copy stays where the desktop saves such pictures. The window comes to the front in every
/// case, so that what is said there is seen.
#[tauri::command]
pub async fn screenshot_take(
    app: AppHandle,
    registry: State<'_, Registry>,
    id: Option<String>,
) -> AppResult<Option<String>> {
    let root = match id {
        Some(id) => registry.root(&id),
        None => Err(AppError::Unavailable("open a project first".into())),
    };
    blocking_result(move || {
        let taken = root.map(|root| {
            std::thread::sleep(MENU_GONE);
            (root, screenshot::take(WITHIN))
        });
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(token) = lock(&handle.state::<Screenshots>().token).take() {
                activation::raise_with(&token);
            }
            crate::window::raise_main(&handle);
        });
        let (root, taken) = taken?;
        let Some(file) = taken.map_err(AppError::Unavailable)? else {
            return Ok(None);
        };
        let png = files::read(&file, Links::Refuse, MAX_PASTED as u64)
            .map_err(|e| AppError::io_at(&file, e))?;
        pictures::save(&root, "screenshot", &png, SystemTime::now()).map(Some)
    })
    .await
}
