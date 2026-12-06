//! The rendered HTML view's files (REQ-DOC-20, T-M4-12, D-058): `kodare-page://localhost/<token>/<path>` serves a
//! project's files read-only to the sandboxed frame that shows an HTML page, so its relative stylesheets, scripts and
//! images load.
//!
//! - `<token>`: a random token per open project and session ([`PageTokens`], `page_token`), so a page can only reach
//!   files of its own project, and nothing can guess an address.
//! - `<path>`: the file's wire path (fs/relpath.rs), each component percent-encoded; it goes through the path guard
//!   like every other file access: nothing outside the root, also not through links.
//! - Every response carries a Content-Security-Policy that allows the page its own files (styles, scripts, images,
//!   fonts), `data:`/`blob:` and inline code, and nothing else: no network (`http:`/`https:`), no `fetch`/XHR/
//!   WebSocket at all (`connect-src 'none'`), no `eval` (J1, D-131). The frame only exists after the user clicked
//!   "Run page" (HtmlView.tsx).
//! - An HTML response gets a small script first, which hands clicked links and `window.open` to the Kodare window
//!   (`postMessage`), which opens http(s) addresses in the system browser. The frame itself is sandboxed without
//!   same-origin, top navigation or popups, so the page has an opaque origin and cannot reach or move Kodare.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, State, UriSchemeContext, UriSchemeResponder};

use crate::error::{AppError, AppResult};
use crate::fs::guard::resolve_in_root;
use crate::fs::relpath;
use crate::project::registry::Registry;

pub const SCHEME: &str = "kodare-page";
/// Where the pages are, as the webview sees them: `kodare-page://localhost` under WebKit (Linux, macOS);
/// `http://kodare-page.localhost` under WebView2 (Windows, TASK-000132), which serves a custom protocol as an http
/// origin of its own (wry's form; Tauri's `useHttpsScheme` is off).
#[cfg(not(windows))]
pub const ORIGIN: &str = "kodare-page://localhost";
#[cfg(windows)]
pub const ORIGIN: &str = "http://kodare-page.localhost";
/// The CSP source of the pages ([`ORIGIN`] as a source expression).
#[cfg(not(windows))]
macro_rules! page_source {
    () => {
        "kodare-page:"
    };
}
#[cfg(windows)]
macro_rules! page_source {
    () => {
        "http://kodare-page.localhost"
    };
}
/// The page script's test for a link to the project's own pages (`u` is the link's URL).
#[cfg(not(windows))]
macro_rules! own_page_test {
    () => {
        r#"u.protocol==="kodare-page:""#
    };
}
#[cfg(windows)]
macro_rules! own_page_test {
    () => {
        r#"u.origin==="http://kodare-page.localhost""#
    };
}
/// The largest file served (a page's assets; larger ones are refused).
pub const MAX_FILE: u64 = 32 * 1024 * 1024;

/// A counting gate for [`MAX_READS`].
static READS: (Mutex<usize>, std::sync::Condvar) = (Mutex::new(0), std::sync::Condvar::new());

/// Runs `work` once fewer than MAX_READS others run.
fn gated<T>(work: impl FnOnce() -> T) -> T {
    let (count, freed) = &READS;
    let mut n = count.lock().unwrap_or_else(|e| e.into_inner());
    while *n >= MAX_READS {
        n = freed.wait(n).unwrap_or_else(|e| e.into_inner());
    }
    *n += 1;
    drop(n);
    /// Gives the slot back however `work` ends, a panic included (F-M4-Q-06).
    struct Slot;
    impl Drop for Slot {
        fn drop(&mut self) {
            let (count, freed) = &READS;
            *count.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
            freed.notify_one();
        }
    }
    let _slot = Slot;
    work()
}
/// Files read at the same time; further requests wait (F-T-M4-12-03: a page cannot make Kodare read without bound).
pub const MAX_READS: usize = 4;
/// Requests waiting or being read at once; more are refused (F-M4-S-03).
pub const MAX_PENDING: usize = 64;

static PENDING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// One of the MAX_PENDING places, given back when dropped.
struct Pending;

impl Pending {
    fn take() -> Option<Pending> {
        use std::sync::atomic::Ordering;
        if PENDING.fetch_add(1, Ordering::AcqRel) < MAX_PENDING {
            Some(Pending)
        } else {
            PENDING.fetch_sub(1, Ordering::AcqRel);
            None
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        PENDING.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }
}

/// What a served file may do (J1, D-131): load its own project's files, `data:`/`blob:` and inline code. No network
/// (no `http:`/`https:`, so no CDN), no connections at all (`fetch`, XHR, WebSocket, EventSource, beacons), no
/// `eval`/`new Function`, no form submission, no Kodare IPC. Navigating the frame elsewhere is refused by Kodare's
/// `frame-src` and the navigation guard (nav_guard.rs).
pub const PAGE_CSP: &str = concat!(
    "default-src ",
    page_source!(),
    " data: blob: 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri ",
    page_source!()
);

/// Put first into an HTML page: clicked links (outside the project's pages) and `window.open` go to the Kodare
/// window, which opens http(s) ones in the system browser.
pub const LINK_SCRIPT: &str = concat!(
    r##"<script>(()=>{const send=(u)=>{try{parent.postMessage({kodarePage:"open",url:String(new URL(u,location.href))},"*")}catch(e){}};document.addEventListener("click",(e)=>{if(e.defaultPrevented||e.button!==0)return;const t=e.target;const a=t&&t.closest?t.closest("a[href]"):null;if(!a)return;const h=a.getAttribute("href")||"";if(h.startsWith("#"))return;const u=new URL(a.href,location.href);if("##,
    own_page_test!(),
    r##")return;e.preventDefault();send(u.href)},true);window.open=(u)=>{if(u)send(u);return null}})()</script>"##
);

/// The window's background while Kodare's page loads in the dark theme (`backgroundColor` in tauri.conf.json: no
/// white flash). The light theme's is [`crate::appearance::Theme::canvas`] (T-THEME-c).
pub const LOADING_CANVAS: tauri::window::Color = tauri::window::Color(0x0b, 0x10, 0x17, 0xff);
/// The canvas a page without a background of its own is drawn on, as in a browser.
pub const PAGE_CANVAS: tauri::window::Color = tauri::window::Color(0xff, 0xff, 0xff, 0xff);

/// The webview's background for a load event of Kodare's page. WebKitGTK paints the webview's background colour
/// under every frame, the HTML view's too, above the frame element's own CSS background: with the dark loading colour,
/// a page without a background showed black text on near-black, which looked empty. So: the theme's `--bg` while
/// Kodare's page loads (T-THEME-c), white once it has (Kodare's own CSS paints its background, so only the frame's
/// pages see it).
pub fn canvas_for(
    event: tauri::webview::PageLoadEvent,
    theme: crate::appearance::Theme,
) -> tauri::window::Color {
    match event {
        tauri::webview::PageLoadEvent::Started => theme.canvas(),
        tauri::webview::PageLoadEvent::Finished => PAGE_CANVAS,
    }
}

/// The token of each open project for this session (token → project id).
#[derive(Default)]
pub struct PageTokens(Mutex<HashMap<String, String>>);

impl PageTokens {
    /// The project's token, made on first use.
    pub fn token_for(&self, project_id: &str) -> String {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((t, _)) = map.iter().find(|(_, p)| p.as_str() == project_id) {
            return t.clone();
        }
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        map.insert(token.clone(), project_id.to_string());
        token
    }

    /// Drops a closed project's token: its pages are no longer served, and a later open gets a new one (F-M4-A-03).
    pub fn forget(&self, project_id: &str) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|_, p| p != project_id);
    }

    pub fn project_of(&self, token: &str) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(token)
            .cloned()
    }
}

/// The address prefix of a project's pages (`kodare-page://localhost/<token>/`).
#[tauri::command]
pub fn page_token(
    registry: State<'_, Registry>,
    tokens: State<'_, PageTokens>,
    id: String,
) -> AppResult<String> {
    registry.root(&id)?;
    Ok(tokens.token_for(&id))
}

/// The content type of a served file, by its extension.
pub fn mime_of(path: &str) -> &'static str {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        // No charset: the page's own `<meta charset>` decides (F-T-M4-12-07).
        "html" | "htm" => "text/html",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// `%XX` decoded; None for a malformed escape.
fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The token and wire path of a request path (`/<token>/<a>/<b>`, each component percent-encoded).
pub fn parse_path(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix('/')?;
    let (token, file) = rest.split_once('/')?;
    if token.is_empty() || file.is_empty() {
        return None;
    }
    let parts: Option<Vec<String>> = file.split('/').map(percent_decode).collect();
    let parts = parts?;
    if parts.iter().any(|p| p.is_empty() || p.contains('/')) {
        return None;
    }
    Some((token.to_string(), parts.join("/")))
}

/// An HTML page with the link script first (after `<head …>`, else `<html …>`, else at the very start).
pub fn with_link_script(html: &[u8]) -> Vec<u8> {
    let lower: Vec<u8> = html
        .iter()
        .take(64 * 1024)
        .map(u8::to_ascii_lowercase)
        .collect();
    let after = |tag: &[u8]| -> Option<usize> {
        let start = lower.windows(tag.len()).position(|w| w == tag)?;
        let next = *lower.get(start + tag.len())?;
        if next != b'>' && !next.is_ascii_whitespace() {
            return None;
        }
        lower[start..]
            .iter()
            .position(|&b| b == b'>')
            .map(|p| start + p + 1)
    };
    // Without either: after a leading `<!doctype …>` (before it the page would be in quirks mode, F-T-M4-12-07).
    let doctype = || {
        let start = lower.iter().position(|b| !b.is_ascii_whitespace())?;
        lower[start..]
            .starts_with(b"<!doctype")
            .then(|| lower[start..].iter().position(|&b| b == b'>'))
            .flatten()
            .map(|p| start + p + 1)
    };
    let at = after(b"<head")
        .or_else(|| after(b"<html"))
        .or_else(doctype)
        .unwrap_or(0);
    let mut out = Vec::with_capacity(html.len() + LINK_SCRIPT.len());
    out.extend_from_slice(&html[..at]);
    out.extend_from_slice(LINK_SCRIPT.as_bytes());
    out.extend_from_slice(&html[at..]);
    out
}

fn respond(status: StatusCode, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header("Content-Security-Policy", PAGE_CSP)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn not_found() -> Response<Vec<u8>> {
    respond(
        StatusCode::NOT_FOUND,
        "text/plain; charset=utf-8",
        b"Not found".to_vec(),
    )
}

/// Reads the file a request names, guarded; the response to send.
pub fn serve(root: PathBuf, wire: &str) -> Response<Vec<u8>> {
    let file = (|| -> AppResult<Vec<u8>> {
        let rel = relpath::decode(wire)?;
        // The shared guarded read: no blocking open, a regular file on the open descriptor, bounded (F-M4-A-04).
        crate::fs::read::read_regular(&root, &rel, MAX_FILE)
    })();
    match file {
        Ok(bytes) => {
            let mime = mime_of(wire);
            let body = if mime.starts_with("text/html") {
                with_link_script(&bytes)
            } else {
                bytes
            };
            respond(StatusCode::OK, mime, body)
        }
        Err(_) => not_found(),
    }
}

/// The protocol handler: GET only, a known token, a guarded path; the file is read off the UI thread.
pub fn handle<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let target = (request.method() == tauri::http::Method::GET)
        .then(|| parse_path(request.uri().path()))
        .flatten()
        .filter(|_| request.uri().host() == Some("localhost"))
        .and_then(|(token, wire)| {
            let id = app.state::<PageTokens>().project_of(&token)?;
            let root = app.state::<Registry>().root(&id).ok()?;
            Some((root, wire))
        });
    match target {
        Some((root, wire)) => match Pending::take() {
            // Each request holds a blocking thread while it waits for a read slot: beyond MAX_PENDING a page's
            // requests are refused at once, so it cannot tie up the pool that file commands share (F-M4-S-03).
            Some(pending) => {
                tauri::async_runtime::spawn_blocking(move || {
                    let _pending = pending;
                    responder.respond(gated(|| serve(root, &wire)))
                });
            }
            None => responder.respond(respond(
                StatusCode::SERVICE_UNAVAILABLE,
                "text/plain; charset=utf-8",
                b"Busy".to_vec(),
            )),
        },
        None => responder.respond(not_found()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kodare_core::platform::os::Canonical;

    #[test]
    fn paths_are_decoded_per_component() {
        assert_eq!(
            parse_path("/tok/site/a%20b.html"),
            Some(("tok".into(), "site/a b.html".into()))
        );
        assert_eq!(parse_path("/tok/a%2Fb"), None); // an encoded slash is not a separator
        assert_eq!(parse_path("/tok/"), None);
        assert_eq!(parse_path("/tok/a//b"), None);
        assert_eq!(parse_path("/tok/a%zz"), None);
        assert_eq!(parse_path("tok/a"), None);
    }

    #[test]
    fn serves_project_files_only() {
        let t = tempfile::tempdir().unwrap();
        let base = t.path().canonical().unwrap();
        let root = base.join("proj");
        std::fs::create_dir_all(root.join("site")).unwrap();
        std::fs::write(root.join("site/style.css"), "body{}").unwrap();
        std::fs::write(base.join("secret.txt"), "secret").unwrap();
        kodare_core::platform::os::symlink(base.join("secret.txt"), root.join("site/link.txt"))
            .unwrap();
        let ok = serve(root.clone(), "site/style.css");
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.body(), b"body{}");
        assert_eq!(
            ok.headers()[header::CONTENT_TYPE],
            "text/css; charset=utf-8"
        );
        let csp = ok.headers()["Content-Security-Policy"].to_str().unwrap();
        assert!(csp.contains("connect-src 'none'"), "{csp}");
        for bad in [
            "../secret.txt",
            "site/../../secret.txt",
            "site/link.txt",
            "site",
            "nope.css",
        ] {
            let r = serve(root.clone(), bad);
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{bad}");
            assert!(
                !String::from_utf8_lossy(r.body()).contains("secret"),
                "{bad}"
            );
        }
    }

    #[test]
    fn the_page_csp_allows_no_network_and_no_eval() {
        // J1 (D-131), AC-M3-47': the page's own files and inline code only.
        let own = if cfg!(windows) {
            "http://kodare-page.localhost"
        } else {
            "kodare-page:"
        };
        // Windows' own origin is an http one (WebView2, TASK-000132): with it taken out, no network source is left.
        let rest = PAGE_CSP.replace(own, "");
        for bad in ["http:", "https:", "ws:", "wss:", "'unsafe-eval'", "*"] {
            assert!(!rest.contains(bad), "{bad} in {PAGE_CSP}");
        }
        let directives: Vec<&str> = PAGE_CSP.split(';').map(str::trim).collect();
        assert!(directives.contains(&"connect-src 'none'"));
        assert!(directives.contains(&"form-action 'none'"));
        assert!(
            directives.contains(&format!("default-src {own} data: blob: 'unsafe-inline'").as_str())
        );
        assert!(directives.contains(&format!("base-uri {own}").as_str()));
        // Every directive is one the page needs; nothing falls back to something wider than default-src.
        assert_eq!(directives.len(), 4, "{directives:?}");
    }

    #[test]
    fn html_gets_the_link_script_first() {
        let out = String::from_utf8(with_link_script(
            b"<!doctype html><HTML lang=en><Head><title>x</title>",
        ))
        .unwrap();
        assert!(
            out.starts_with(&format!(
                "<!doctype html><HTML lang=en><Head>{LINK_SCRIPT}<title>"
            )),
            "{out}"
        );
        let doctype = String::from_utf8(with_link_script(b"<!DOCTYPE html>\n<p>hi")).unwrap();
        assert!(
            doctype.starts_with(&format!("<!DOCTYPE html>{LINK_SCRIPT}")),
            "{doctype}"
        );
        let bare = String::from_utf8(with_link_script(b"<p>hi")).unwrap();
        assert!(bare.starts_with(LINK_SCRIPT));
        // `<header>` is not `<head>`.
        let header = String::from_utf8(with_link_script(b"<body><header>x</header>")).unwrap();
        assert!(header.starts_with(LINK_SCRIPT));
    }

    #[test]
    fn the_loading_canvas_is_the_configured_window_background() {
        let conf = include_str!("../tauri.conf.json");
        let tauri::window::Color(r, g, b, a) = LOADING_CANVAS;
        assert_eq!(a, 0xff);
        assert!(
            conf.contains(&format!("\"backgroundColor\": \"#{r:02x}{g:02x}{b:02x}\"")),
            "LOADING_CANVAS differs from backgroundColor in tauri.conf.json"
        );
        use crate::appearance::Theme;
        assert_eq!(Theme::Dark.canvas(), LOADING_CANVAS);
        assert_eq!(
            canvas_for(tauri::webview::PageLoadEvent::Started, Theme::Dark),
            LOADING_CANVAS
        );
        // T-THEME-c: the light palette's --bg (#f3f5f8, src/styles/theme.css) while the page loads in light.
        assert_eq!(
            canvas_for(tauri::webview::PageLoadEvent::Started, Theme::Light),
            tauri::window::Color(0xf3, 0xf5, 0xf8, 0xff)
        );
        for theme in [Theme::Dark, Theme::Light] {
            assert_eq!(
                canvas_for(tauri::webview::PageLoadEvent::Finished, theme),
                PAGE_CANVAS
            );
        }
    }

    #[test]
    fn tokens_are_per_project_and_unguessable() {
        let t = PageTokens::default();
        let a = t.token_for("p1");
        assert_eq!(t.token_for("p1"), a);
        assert_ne!(t.token_for("p2"), a);
        assert_eq!(a.len(), 64);
        assert_eq!(t.project_of(&a).as_deref(), Some("p1"));
        assert_eq!(t.project_of("guess"), None);
    }

    #[test]
    fn pending_requests_are_bounded_and_given_back() {
        let held: Vec<Pending> = std::iter::from_fn(Pending::take)
            .take(MAX_PENDING + 5)
            .collect();
        assert!(held.len() <= MAX_PENDING);
        assert!(Pending::take().is_none() || held.len() < MAX_PENDING);
        drop(held);
        assert!(Pending::take().is_some());
    }

    #[test]
    fn a_closed_projects_token_is_forgotten() {
        let t = PageTokens::default();
        let a = t.token_for("p1");
        let b = t.token_for("p2");
        t.forget("p1");
        assert_eq!(t.project_of(&a), None);
        assert_eq!(t.project_of(&b).as_deref(), Some("p2"));
        assert_ne!(t.token_for("p1"), a);
    }
}

/// Opens a project's HTML (or PDF) file in the system's default application for it ("Open in browser", REQ-DOC-20,
/// REQ-DOC-23): only those types, only inside the root; GIO's default handler opens it, Kodare spawns nothing.
#[tauri::command]
pub async fn page_open_external(
    registry: State<'_, Registry>,
    id: String,
    path: String,
) -> AppResult<()> {
    let root = registry.root(&id)?;
    let rel = relpath::decode(&path)?;
    let lower = path.to_ascii_lowercase();
    if ![".html", ".htm", ".pdf"].iter().any(|e| lower.ends_with(e)) {
        return Err(AppError::Invalid(
            "only HTML and PDF files open in the browser".into(),
        ));
    }
    let file = resolve_in_root(&root, &rel)?;
    if !file.is_file() {
        return Err(AppError::NotFound(crate::fs::guard::shown(&rel)));
    }
    // The file that opens, not the name asked for: `index.html` may be a link to something else (F-T-M4-12-02).
    let target = file.to_string_lossy().to_ascii_lowercase();
    if ![".html", ".htm", ".pdf"]
        .iter()
        .any(|e| target.ends_with(e))
    {
        return Err(AppError::Invalid(
            "only HTML and PDF files open in the browser".into(),
        ));
    }
    crate::platform::desktop::launch_uri(
        crate::fs::reveal::file_uri(&file),
        std::time::Duration::from_secs(10),
    )
    .await
    .map_err(|e| AppError::Unavailable(format!("the file could not be opened: {e}")))
}
