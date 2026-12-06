//! The app window never navigates away from Kodare (REQ-SEC-06; F-T-M3-09-01). Links in a Markdown preview open
//! through `open_url` on click; anything that would still navigate the webview (WebKit's own "Open Link", a dropped
//! link, a sanitizer miss) is refused here.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, Url};

/// Whether the webview may load `url`: the app's own pages, the HTML view's project pages (in its sandboxed frame;
/// WebKit asks for frame navigations too), and in development the dev server.
pub fn allowed(url: &Url, dev_url: Option<&Url>) -> bool {
    // The app is served as `tauri://localhost` on Linux and macOS; `http(s)://tauri.localhost` (Windows' form) would
    // be any local web server there (F-M3-S-06; macOS too, TASK-000023), and WebView2 serves nothing as `tauri:`
    // (TASK-000132). No explicit port either way.
    let app = url.port().is_none()
        && match url.scheme() {
            "tauri" => !cfg!(windows) && url.host_str() == Some("localhost"),
            "http" | "https" => cfg!(windows) && url.host_str() == Some("tauri.localhost"),
            _ => false,
        };
    app || is_page(url) || dev_url.is_some_and(|dev| dev.origin() == url.origin())
}

/// Whether `url` is one of the rendered HTML view's pages (T-M4-12), served by the project-scoped protocol:
/// `kodare-page://localhost/…`, or on Windows `http://kodare-page.localhost/…` (WebView2's form of a custom protocol,
/// [`crate::page::ORIGIN`]; TASK-000132). No explicit port.
pub fn is_page(url: &Url) -> bool {
    let (scheme, host) = if cfg!(windows) {
        ("http", "kodare-page.localhost")
    } else {
        (crate::page::SCHEME, "localhost")
    };
    url.scheme() == scheme && url.host_str() == Some(host) && url.port().is_none()
}

/// Whether `url` is Kodare's own page (the app, or the dev server in development) — not the HTML view's project pages.
pub fn is_app(url: &Url, dev_url: Option<&Url>) -> bool {
    allowed(url, dev_url) && !is_page(url)
}

/// The dev server's address in a development build, else None.
pub fn dev_url<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<Url> {
    if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    }
}

/// Where Kodare's own page is: the dev server in development, else the app protocol.
pub fn app_url<R: Runtime>(app: &tauri::AppHandle<R>) -> Url {
    // WebView2 serves the app protocol as `http://tauri.localhost` (Windows, TASK-000132).
    let own = if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    dev_url(app).unwrap_or_else(|| Url::parse(own).expect("a valid URL"))
}

/// Wraps the command handler: a command is carried out only for Kodare's own page. A project page that ever ended up in
/// the main frame would get Tauri's invoke key; it still reaches none of Kodare's commands (F-T-M4-12-01).
pub fn app_only<R: Runtime>(
    commands: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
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

/// The guard as a plugin, applied to every webview.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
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
