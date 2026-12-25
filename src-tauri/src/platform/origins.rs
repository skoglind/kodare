//! Where the web view finds Kodare's own pages. WebView2 serves a custom protocol as an http origin
//! (`http://tauri.localhost`), WebKit as `tauri://localhost`. Both forms exist on every platform,
//! so the Windows one is tested on Linux.

/// No port, no trailing slash.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Origins {
    /// Kodare's own page.
    pub app: &'static str,
    /// The HTML view's pages (`<page>/<token>/…`).
    pub page: &'static str,
    /// `page` as a CSP source expression.
    pub page_source: &'static str,
}

impl Origins {
    /// Linux and macOS.
    pub const fn webkit() -> Self {
        Self {
            app: "tauri://localhost",
            page: "kodare-page://localhost",
            page_source: "kodare-page:",
        }
    }

    pub const fn windows() -> Self {
        Self {
            app: "http://tauri.localhost",
            page: "http://kodare-page.localhost",
            page_source: "http://kodare-page.localhost",
        }
    }
}

pub const fn origins() -> Origins {
    if cfg!(windows) {
        Origins::windows()
    } else {
        Origins::webkit()
    }
}
