//! The rendered HTML view's files: `kodare-page://localhost/<token>/<path>` serves a project's
//! files read-only to a sandboxed frame, which exists only after a click on "Run page".
//! - The token is random per open project and session: a page reaches only its own project's files.
//! - The path goes through the path guard.
//! - Every response's policy ([`page_csp`]) allows no network, no `fetch` and no `eval`.
//! - The frame has no same-origin, top navigation or popups; a small script hands clicked links to
//!   the Kodare window.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, State, UriSchemeContext, UriSchemeResponder};

use crate::error::{AppError, AppResult};
use crate::fs::guard::resolve_in_root;
use crate::fs::relpath;
use crate::platform::origins::{origins, Origins};
use crate::project::registry::Registry;

pub const SCHEME: &str = "kodare-page";
/// Larger ones are refused.
pub const MAX_FILE: u64 = 32 * 1024 * 1024;

/// Read at the same time; further requests wait.
pub const MAX_READS: usize = 4;
/// Waiting or being read; more are refused at once, so a page cannot make Kodare read or queue
/// without bound.
pub const MAX_PENDING: usize = 64;

/// Waited for in an async task, holding no thread; given back when dropped, a panic included.
static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(MAX_READS);
/// Taken without waiting.
static PENDING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(MAX_PENDING);

/// The project's own files, `data:`/`blob:` and inline code. No network (so no CDN), no
/// connections, no `eval`, no form submission, no Kodare IPC. Navigating the frame elsewhere is
/// refused by Kodare's `frame-src` and the navigation guard.
pub fn page_csp(origins: &Origins) -> String {
    let own = origins.page_source;
    format!(
        "default-src {own} data: blob: 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri {own}"
    )
}

/// Put first into an HTML page: hands clicked links outside the project's pages, and `window.open`,
/// to the Kodare window.
pub fn link_script(origins: &Origins) -> String {
    let own = origins.page_source;
    // A custom scheme has the origin `null` in the webview, so it is told by its protocol.
    let own_page = if own.ends_with(':') {
        format!(r#"u.protocol==="{own}""#)
    } else {
        format!(r#"u.origin==="{own}""#)
    };
    format!(
        r##"<script>(()=>{{const send=(u)=>{{try{{parent.postMessage({{kodarePage:"open",url:String(new URL(u,location.href))}},"*")}}catch(e){{}}}};document.addEventListener("click",(e)=>{{if(e.defaultPrevented||e.button!==0)return;const t=e.target;const a=t&&t.closest?t.closest("a[href]"):null;if(!a)return;const h=a.getAttribute("href")||"";if(h.startsWith("#"))return;const u=new URL(a.href,location.href);if({own_page})return;e.preventDefault();send(u.href)}},true);window.open=(u)=>{{if(u)send(u);return null}}}})()</script>"##
    )
}

/// What a page without a background of its own is drawn on, as in a browser.
pub const PAGE_CANVAS: tauri::window::Color = tauri::window::Color(0xff, 0xff, 0xff, 0xff);

/// WebKitGTK paints the webview's background under every frame, above the frame element's own CSS
/// background: on the dark one a page without a background would show black on near-black. So the
/// theme's `--bg` while Kodare's page loads, and white once it has: Kodare's own CSS paints over
/// it.
pub fn canvas_for(
    event: tauri::webview::PageLoadEvent,
    palette: crate::appearance::Palette,
) -> tauri::window::Color {
    match event {
        tauri::webview::PageLoadEvent::Started => palette.canvas(),
        tauri::webview::PageLoadEvent::Finished => PAGE_CANVAS,
    }
}

/// The sealed page that `mermaidFrame.ts` draws diagrams in. A token is never "diagrams".
pub const DIAGRAMS: &str = "/diagrams/frame";
/// Its one script, and Mermaid's, which that one gets from Kodare's page. Nothing can be loaded or sent, and however it
/// is opened, it has no origin.
const DIAGRAMS_CSP: &str =
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; \
     style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

fn diagrams_page() -> Response<Vec<u8>> {
    let script = include_str!("../../src/ui/documents/markdown/diagramFrame.js");
    let html = format!("<!doctype html><meta charset=\"utf-8\"><body><script>{script}</script>");
    respond_with(StatusCode::OK, "text/html", DIAGRAMS_CSP, html.into_bytes())
}

/// Token to project id, for this session.
#[derive(Default)]
pub struct PageTokens(Mutex<HashMap<String, String>>);

impl PageTokens {
    /// Made on first use.
    pub fn token_for(&self, project_id: &str) -> String {
        let mut map = lock(&self.0);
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

    /// A closed project's pages are no longer served; a later open gets a new token.
    pub fn forget(&self, project_id: &str) {
        lock(&self.0).retain(|_, p| p != project_id);
    }

    pub fn project_of(&self, token: &str) -> Option<String> {
        lock(&self.0).get(token).cloned()
    }
}

/// The address prefix of a project's pages: `kodare-page://localhost/<token>`, on Windows
/// `http://kodare-page.localhost/<token>`.
#[tauri::command]
pub fn page_token(
    registry: State<'_, Registry>,
    tokens: State<'_, PageTokens>,
    id: String,
) -> AppResult<String> {
    registry.root(&id)?;
    Ok(format!("{}/{}", origins().page, tokens.token_for(&id)))
}

/// By the file's extension.
pub fn mime_of(path: &str) -> &'static str {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        // No charset: the page's own `<meta charset>` decides.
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

/// Token and wire path of `/<token>/<a>/<b>`, each component percent-encoded.
pub fn parse_path(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix('/')?;
    let (token, file) = rest.split_once('/')?;
    if token.is_empty() || file.is_empty() {
        return None;
    }
    let parts: Option<Vec<String>> = file.split('/').map(crate::percent::decode_string).collect();
    let parts = parts?;
    if parts.iter().any(|p| p.is_empty() || p.contains('/')) {
        return None;
    }
    Some((token.to_string(), parts.join("/")))
}

/// The script goes after `<head …>`, else `<html …>`, else a leading doctype, else first.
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
    // Before the doctype the page would be in quirks mode.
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
    let script = link_script(&origins());
    let mut out = Vec::with_capacity(html.len() + script.len());
    out.extend_from_slice(&html[..at]);
    out.extend_from_slice(script.as_bytes());
    out.extend_from_slice(&html[at..]);
    out
}

fn respond(status: StatusCode, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    respond_with(status, mime, &page_csp(&origins()), body)
}

fn respond_with(status: StatusCode, mime: &str, csp: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header("Content-Security-Policy", csp)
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

pub fn serve(root: PathBuf, wire: &str) -> Response<Vec<u8>> {
    let file = (|| -> AppResult<Vec<u8>> {
        let rel = relpath::decode(wire)?;
        // No blocking open, a regular file on the open descriptor, bounded.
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

/// GET only, a known token, a guarded path; the file is read off the main thread.
pub fn handle(
    ctx: UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    if request.uri().path() == DIAGRAMS {
        return responder.respond(diagrams_page());
    }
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
        Some((root, wire)) => match PENDING.try_acquire() {
            // A request waits for a read place in an async task and takes a blocking thread only to
            // read.
            Ok(pending) => {
                tauri::async_runtime::spawn(async move {
                    let _pending = pending;
                    let _read = READS.acquire().await;
                    let served =
                        tauri::async_runtime::spawn_blocking(move || serve(root, &wire)).await;
                    if let Ok(response) = served {
                        responder.respond(response);
                    }
                });
            }
            Err(_) => responder.respond(respond(
                StatusCode::SERVICE_UNAVAILABLE,
                "text/plain; charset=utf-8",
                b"Busy".to_vec(),
            )),
        },
        None => responder.respond(not_found()),
    }
}

/// The file "Open in browser" may hand to its default application: HTML or PDF, inside the root. By
/// the name asked for and the file that opens: `index.html` may be a link to something else.
fn openable(root: &Path, wire: &str) -> AppResult<PathBuf> {
    let is_page = |name: &str| {
        let name = name.to_ascii_lowercase();
        [".html", ".htm", ".pdf"].iter().any(|e| name.ends_with(e))
    };
    let refused = || AppError::Invalid("only HTML and PDF files open in the browser".into());
    let rel = relpath::decode(wire)?;
    if !is_page(wire) {
        return Err(refused());
    }
    let file = resolve_in_root(root, &rel)?;
    if !file.is_file() {
        return Err(AppError::NotFound(crate::fs::guard::shown(&rel)));
    }
    if !is_page(&file.to_string_lossy()) {
        return Err(refused());
    }
    Ok(file)
}

#[tauri::command]
pub async fn page_open_external(
    registry: State<'_, Registry>,
    id: String,
    path: String,
) -> AppResult<()> {
    let file = openable(&registry.root(&id)?, &path)?;
    crate::platform::desktop::launch_uri(
        crate::percent::file_uri(&file),
        crate::open_url::LAUNCH_WITHIN,
    )
    .await
    .map_err(|e| AppError::Unavailable(format!("the file could not be opened: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use kodare_core::platform::os::Canonical;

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
    fn only_a_page_inside_the_project_opens_in_the_browser() {
        let t = tempfile::tempdir().unwrap();
        let base = t.path().canonical().unwrap();
        let root = base.join("proj");
        std::fs::create_dir_all(root.join("dir.html")).unwrap();
        for name in ["a.html", "B.PDF", "run.sh"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        std::fs::write(base.join("outside.html"), "x").unwrap();
        let link = |to: &Path, name: &str| {
            kodare_core::platform::os::symlink(to, root.join(name)).unwrap();
        };
        link(&root.join("run.sh"), "script.html");
        link(&base.join("outside.html"), "out.html");
        assert_eq!(openable(&root, "a.html").unwrap(), root.join("a.html"));
        assert_eq!(openable(&root, "B.PDF").unwrap(), root.join("B.PDF"));
        for (bad, kind) in [
            ("run.sh", "Invalid"),
            ("script.html", "Invalid"),
            ("out.html", "OutsideRoot"),
            ("../outside.html", "OutsideRoot"),
            ("dir.html", "NotFound"),
        ] {
            assert_eq!(openable(&root, bad).unwrap_err().kind(), kind, "{bad}");
        }
    }

    #[test]
    fn the_page_csp_allows_no_network_and_no_eval() {
        // The page's own files and inline code only, with both platforms' tables.
        for table in [Origins::webkit(), Origins::windows()] {
            let own = table.page_source;
            let csp = page_csp(&table);
            // Windows' own origin is an http one: with it taken out, no network source is left.
            let rest = csp.replace(own, "");
            for bad in ["http:", "https:", "ws:", "wss:", "'unsafe-eval'", "*"] {
                assert!(!rest.contains(bad), "{bad} in {csp}");
            }
            let directives: Vec<&str> = csp.split(';').map(str::trim).collect();
            assert!(directives.contains(&"connect-src 'none'"));
            assert!(directives.contains(&"form-action 'none'"));
            assert!(directives
                .contains(&format!("default-src {own} data: blob: 'unsafe-inline'").as_str()));
            assert!(directives.contains(&format!("base-uri {own}").as_str()));
            // Every directive is one the page needs; nothing falls back to something wider than
            // default-src.
            assert_eq!(directives.len(), 4, "{directives:?}");
        }
    }

    #[test]
    fn the_diagrams_page_may_load_and_send_nothing() {
        let page = diagrams_page();
        let csp = page.headers()["Content-Security-Policy"].to_str().unwrap();
        for part in ["sandbox allow-scripts;", "default-src 'none';"] {
            assert!(csp.contains(part), "{csp}");
        }
        // No address and no scheme in it.
        assert!(!csp.contains(':'), "{csp}");
        let html = String::from_utf8(page.body().clone()).unwrap();
        // Its script does not end before its end.
        assert_eq!(html.matches("</script").count(), 1);
        assert!(html.ends_with("</script>"));
    }
}
