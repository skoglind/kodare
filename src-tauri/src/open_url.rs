//! Opens a preview's link in the system browser or mail client: only after a click, only `http`,
//! `https` and `mailto`. The desktop's handler opens it; Kodare starts no process itself.

use crate::error::{AppError, AppResult};

const MAX_URL: usize = 8 * 1024;

/// The URL if it may be opened: an allowed scheme, no whitespace or control characters, bounded
/// length.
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
    // Only the usual header fields: some mail clients attach a local file named by `attach=`.
    if lower.starts_with("mailto:") {
        if let Some((_, query)) = url.split_once('?') {
            for field in query.split('&').filter(|f| !f.is_empty()) {
                let name = crate::percent::decode_lenient(field.split('=').next().unwrap_or(""))
                    .to_ascii_lowercase();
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

/// Then the launch is given up.
pub const LAUNCH_WITHIN: std::time::Duration = std::time::Duration::from_secs(10);

#[tauri::command]
pub async fn open_url(url: String) -> AppResult<()> {
    let url = checked_url(&url)?.to_owned();
    crate::platform::desktop::launch_uri(url, LAUNCH_WITHIN)
        .await
        .map_err(|e| AppError::Unavailable(format!("the link could not be opened: {e}")))
}
