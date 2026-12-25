//! Desktop notifications, as the terminals' service sends them too.

use std::sync::OnceLock;

use kodare_terminals::platform::notify;

#[derive(Default)]
pub struct Notifier(notify::Notifier);

impl Notifier {
    /// Returns the notification's id. The first call starts the click listener, which calls
    /// `on_click(id)` for every click; `on_click` of later calls is not used. The error says why
    /// the service is not available.
    pub fn send(
        &self,
        summary: &str,
        body: &str,
        on_click: impl Fn(u32) + Send + 'static,
    ) -> Result<u32, String> {
        static ENTRY: OnceLock<String> = OnceLock::new();
        let entry = ENTRY.get_or_init(crate::identity::this_desktop_entry);
        self.0.send(entry, summary, body, on_click)
    }
}
