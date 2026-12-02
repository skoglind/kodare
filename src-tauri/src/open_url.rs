//! Opening a link from a Markdown preview in the system browser or mail client (REQ-SEC-06, AC-M3-21): only after a
//! click, only `http`, `https` and `mailto`. GIO's default handler opens it; Kodare spawns no process itself.

use crate::error::{AppError, AppResult};

/// Longest URL accepted.
const MAX_URL: usize = 8 * 1024;

/// The URL if it may be opened: an http(s) or mailto scheme, no whitespace or control characters, bounded length.
pub fn checked_url(url: &str) -> AppResult<&str> {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    let scheme_ok = lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:");
    if !scheme_ok {
        return Err(AppError::Invalid(
            "only http, https and mailto links open outside Kodare".into(),
        ));
    }
    if url.len() > MAX_URL || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::Invalid("the link is not a usable address".into()));
    }
    // Mail links: only the usual header fields. Some mail clients attach a local file named by `attach=`
    // (F-T-M3-09-10).
    if lower.starts_with("mailto:") {
        if let Some((_, query)) = url.split_once('?') {
            for field in query.split('&').filter(|f| !f.is_empty()) {
                let name =
                    percent_decode(field.split('=').next().unwrap_or("")).to_ascii_lowercase();
                if !MAIL_FIELDS.contains(&name.as_str()) {
                    return Err(AppError::Invalid(format!(
                        "mail links may only set {}",
                        MAIL_FIELDS.join(", ")
                    )));
                }
            }
        }
    }
    Ok(url)
}

/// Header fields a `mailto:` link may set.
const MAIL_FIELDS: [&str; 5] = ["to", "cc", "bcc", "subject", "body"];

/// `%xx` decoding for field names (invalid escapes stay as they are).
fn percent_decode(s: &str) -> String {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(h << 4 | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Opens `url` with the desktop's default handler.
#[tauri::command]
pub async fn open_url(url: String) -> AppResult<()> {
    let url = checked_url(&url)?.to_owned();
    crate::platform::desktop::launch_uri(url, std::time::Duration::from_secs(10))
        .await
        .map_err(|e| AppError::Unavailable(format!("the link could not be opened: {e}")))
}
