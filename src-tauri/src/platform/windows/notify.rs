//! Desktop notifications on Windows (TASK-000132): toast notifications (`Windows.UI.Notifications`, WinRT) shown
//! under Kodare's AppUserModelID (`platform::app_id`), silent (`<audio silent="true"/>`); Focus assist (do not
//! disturb) applies as for any app. A click on a toast while Kodare runs calls its `on_click` (the toast's
//! `Activated` event), so it opens the decision as on Linux.
//!
//! An unpackaged app's toasts need its id known to the shell: the installer's Start menu shortcut carries it, and
//! Kodare also registers it for the user (`HKCU\Software\Classes\AppUserModelId\app.kodare.Kodare`, `DisplayName`
//! "Kodare") before the first toast, so a portable copy or a development build shows its toasts too.
//!
//! Not on Windows: a click on a toast in the notification centre after Kodare has quit does nothing (that needs a COM
//! activator registered for the app). The text given here is already plain with `&`, `<` and `>` escaped
//! (`decisions/notify.rs`), which is what the toast's XML needs; a stray `&` is escaped here.
//!
//! Not run on Windows yet (built and checked without it).

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, Once, PoisonError};

use windows::core::HSTRING;
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

use super::win::wide;

/// How many shown toasts are kept alive (their click handlers with them); older ones are let go (the notification
/// centre keeps only a few per app anyway).
const KEEP: usize = 64;

/// The toasts shown, newest last: a toast's `Activated` handler lives as long as its object.
static SHOWN: Mutex<VecDeque<ToastNotification>> = Mutex::new(VecDeque::new());

/// The text of a toast's XML element: `<` and `>` escaped, and `&` unless it starts an entity the caller already wrote.
pub fn xml_text(text: &str) -> String {
    const ENTITIES: [&str; 5] = ["&amp;", "&lt;", "&gt;", "&quot;", "&apos;"];
    let mut out = String::with_capacity(text.len());
    for (i, c) in text.char_indices() {
        match c {
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '&' if !ENTITIES.iter().any(|e| text[i..].starts_with(e)) => out.push_str("&amp;"),
            c if c.is_control() && c != '\n' => {}
            c => out.push(c),
        }
    }
    out
}

/// The toast's XML: the summary as its title, the body's lines below it, no sound.
pub fn toast_xml(summary: &str, body: &str) -> String {
    let lines: String = body
        .lines()
        .filter(|l| !l.trim().is_empty())
        .take(2)
        .map(|l| format!("<text>{}</text>", xml_text(l)))
        .collect();
    format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text>{lines}</binding></visual>\
         <audio silent=\"true\"/></toast>",
        xml_text(summary)
    )
}

/// Registers the AppUserModelID for the user's shell (see the module); once per process, best effort.
fn register_app_id() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        use windows_sys::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
        let key = wide(format!(
            r"Software\Classes\AppUserModelId\{}",
            crate::identity::APP_ID
        ));
        let (name, value) = (wide("DisplayName"), wide("Kodare"));
        // SAFETY: NUL-terminated names; the value's bytes, its NUL included.
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                value.as_ptr().cast(),
                (value.len() * 2) as u32,
            )
        };
    });
}

/// Shows toasts; one counter for their ids.
#[derive(Default)]
pub struct Notifier {
    next: AtomicU32,
}

impl Notifier {
    /// Shows one notification; its id (a counter). `on_click` is called when the user clicks it while Kodare runs.
    /// The error says why it could not be shown.
    pub fn send(
        &self,
        summary: &str,
        body: &str,
        on_click: impl Fn(u32) + Send + 'static,
    ) -> Result<u32, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        register_app_id();
        show(id, summary, body, on_click)
            .map_err(|e| format!("toast notification: {}", e.message()))?;
        Ok(id)
    }
}

fn show(
    id: u32,
    summary: &str,
    body: &str,
    on_click: impl Fn(u32) + Send + 'static,
) -> windows::core::Result<()> {
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(toast_xml(summary, body)))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    toast.SetTag(&HSTRING::from(id.to_string()))?;
    toast.Activated(&TypedEventHandler::new(move |_, _| {
        on_click(id);
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(crate::identity::APP_ID))?
        .Show(&toast)?;
    let mut shown = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
    if shown.len() >= KEEP {
        shown.pop_front();
    }
    shown.push_back(toast);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_toast_carries_the_escaped_text_without_sound() {
        assert_eq!(xml_text("a &amp; b &lt;c&gt;"), "a &amp; b &lt;c&gt;");
        assert_eq!(xml_text("R&D <x>"), "R&amp;D &lt;x&gt;");
        assert_eq!(xml_text("bell\u{7}"), "bell");
        let xml = toast_xml(
            "DEC-000012 needs your decision",
            "Pick one\nin kodare\n\nthird\nfourth",
        );
        assert!(xml.contains("<text>DEC-000012 needs your decision</text><text>Pick one</text><text>in kodare</text></binding>"), "{xml}");
        assert!(xml.contains("<audio silent=\"true\"/>"));
        assert!(!xml.contains("third"));
    }
}
