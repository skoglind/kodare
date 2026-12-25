//! The app window never navigates away from Kodare. A preview's links open through `open_url` on a
//! click; whatever would still navigate the webview (WebKit's own "Open Link", a dropped link, a
//! sanitizer miss) is refused here.

use crate::platform::origins::{origins, Origins};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Url};

/// The app's own pages, the HTML view's (WebKit asks for frame navigations too), and in development
/// the dev server.
pub fn allowed(url: &Url, dev_url: Option<&Url>) -> bool {
    allowed_for(&origins(), url, dev_url)
}

/// For a given table. The app's origin has no explicit port, and where it is an http one, https is
/// the same host; the pages' scheme is exact.
pub fn allowed_for(origins: &Origins, url: &Url, dev_url: Option<&Url>) -> bool {
    is_app_origin(origins, url)
        || is_page_for(origins, url)
        || dev_url.is_some_and(|dev| dev.origin() == url.origin())
}

fn is_app_origin(origins: &Origins, url: &Url) -> bool {
    let Ok(app) = Url::parse(origins.app) else {
        return false;
    };
    let scheme =
        url.scheme() == app.scheme() || (app.scheme() == "http" && url.scheme() == "https");
    scheme && url.host_str() == app.host_str() && url.port().is_none()
}

/// One of the HTML view's pages; no explicit port.
pub fn is_page_for(origins: &Origins, url: &Url) -> bool {
    Url::parse(origins.page).is_ok_and(|page| {
        url.scheme() == page.scheme() && url.host_str() == page.host_str() && url.port().is_none()
    })
}

/// Kodare's own page or the dev server, not the HTML view's pages.
pub fn is_app(url: &Url, dev_url: Option<&Url>) -> bool {
    is_app_for(&origins(), url, dev_url)
}

pub fn is_app_for(origins: &Origins, url: &Url, dev_url: Option<&Url>) -> bool {
    allowed_for(origins, url, dev_url) && !is_page_for(origins, url)
}

/// None but in a development build.
pub fn dev_url(app: &tauri::AppHandle) -> Option<Url> {
    if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    }
}

/// The dev server in development, else the app protocol.
pub fn app_url(app: &tauri::AppHandle) -> Url {
    dev_url(app).unwrap_or_else(|| Url::parse(&format!("{}/", origins().app)).expect("a valid URL"))
}

/// Where window `label` goes back to when it leaves Kodare's page: `base` with the window's own
/// `?mode=`, or `base` for the main window.
pub fn home_of(label: &str, base: &Url) -> Url {
    let mut url = base.clone();
    if let Some(side) = crate::side_window::of(label) {
        url.set_query(side.url.split_once('?').map(|(_, q)| q));
    }
    url
}

/// Wraps the command handler: only Kodare's own page may run a command. A project page that ever
/// ended up in the main frame would get Tauri's invoke key, but none of Kodare's commands.
pub fn app_only(
    commands: impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    move |invoke| {
        let webview = invoke.message.webview_ref();
        let dev = dev_url(webview.app_handle());
        let ok = webview.url().is_ok_and(|url| is_app(&url, dev.as_ref()));
        if !ok {
            invoke
                .resolver
                .reject("Kodare's commands are only available to Kodare itself");
            return true;
        }
        commands(invoke)
    }
}

/// The guard as a plugin, for every webview.
pub fn init() -> TauriPlugin<tauri::Wry> {
    Builder::new("kodare-nav-guard")
        .on_navigation(|webview, url| {
            let config = webview.app_handle().config();
            let dev = if tauri::is_dev() {
                config.build.dev_url.as_ref()
            } else {
                None
            };
            let ok = allowed(url, dev);
            if !ok {
                crate::diag_warn!(
                    "navigation",
                    "kodare: refused navigation to {}",
                    url.scheme()
                );
            }
            ok
        })
        .build()
}
