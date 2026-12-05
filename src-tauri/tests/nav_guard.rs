//! The app window only loads Kodare's own pages (F-T-M3-09-01).

use kodare_lib::nav_guard::{allowed, is_app};
use tauri::Url;

fn url(s: &str) -> Url {
    Url::parse(s).unwrap()
}

#[cfg(not(windows))]
#[test]
fn only_the_app_and_the_dev_server_load() {
    for ok in ["tauri://localhost/", "tauri://localhost/index.html#x"] {
        assert!(allowed(&url(ok), None), "{ok}");
    }
    for bad in [
        "https://example.com/",
        "tauri://evil/",
        "http://localhost:1420/",
        "file:///etc/passwd",
        "data:text/html,x",
        "blob:tauri://localhost/123",
        "javascript:alert(1)",
        "about:blank",
        "mailto:a@b.c",
        // Linux and macOS serve the app as tauri://localhost only (F-M3-S-06).
        "http://tauri.localhost/",
        "https://tauri.localhost:8080/",
        "tauri://localhost:1234/",
    ] {
        assert!(!allowed(&url(bad), None), "{bad}");
    }
    let dev = url("http://127.0.0.1:1420");
    assert!(allowed(
        &url("http://127.0.0.1:1420/src/main.tsx"),
        Some(&dev)
    ));
    assert!(!allowed(&url("http://127.0.0.1:1421/"), Some(&dev)));
    assert!(!allowed(&url("https://example.com/"), Some(&dev)));
}

#[cfg(not(windows))]
#[test]
fn the_html_views_project_pages_load_in_its_frame() {
    // T-M4-12: WebKit asks about frame navigations too; the page protocol on localhost only. The guard cannot tell
    // frames apart, so the main frame could load one too: Kodare's commands then still refuse it (`is_app`,
    // `app_only`), and the main window is sent back (F-T-M4-12-01).
    assert!(!is_app(&url("kodare-page://localhost/tok/a.html"), None));
    assert!(is_app(&url("tauri://localhost/"), None));
    assert!(allowed(
        &url("kodare-page://localhost/tok/site/index.html"),
        None
    ));
    for bad in [
        "kodare-page://evil/tok/a.html",
        "kodare-page://localhost:1/tok/a.html",
    ] {
        assert!(!allowed(&url(bad), None), "{bad}");
    }
}

/// Windows (TASK-000132): WebView2 serves the app as `http://tauri.localhost` and the page protocol as
/// `http://kodare-page.localhost`; the WebKit forms are nothing there.
#[cfg(windows)]
#[test]
fn on_windows_the_webview2_origins_and_nothing_else() {
    for ok in [
        "http://tauri.localhost/",
        "https://tauri.localhost/index.html#x",
    ] {
        assert!(allowed(&url(ok), None) && is_app(&url(ok), None), "{ok}");
    }
    let page = url("http://kodare-page.localhost/tok/site/index.html");
    assert!(allowed(&page, None) && !is_app(&page, None));
    for bad in [
        "tauri://localhost/",
        "kodare-page://localhost/tok/a.html",
        "http://tauri.localhost:8080/",
        "http://kodare-page.localhost:1/tok/a.html",
        "https://kodare-page.localhost/tok/a.html",
        "http://evil.localhost/",
        "http://localhost/",
        "https://example.com/",
        "file:///C:/Windows/win.ini",
    ] {
        assert!(!allowed(&url(bad), None), "{bad}");
    }
}
