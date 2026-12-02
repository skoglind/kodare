//! Desktop notifications (D-187, T-M7-07, T-INV-19; moved here in TASK-000063, T-INV-84b): the freedesktop
//! notification service, `org.freedesktop.Notifications` on the session bus, with `zbus`. One connection, made at the
//! first notification, with a listener for clicks (`ActionInvoked` with the `default` action, where the service
//! supports actions). The desktop's own do-not-disturb applies (the service decides what it shows); no sound is asked
//! for (`suppress-sound`).
//!
//! What is shown, when, how often and what a click opens stays in `decisions/notify.rs`; the text given here is
//! already plain and escaped (services may read a body as markup). A macOS port would use the user notification
//! centre, which needs a signed app.

use std::collections::HashMap;
use std::sync::Mutex;

type Hints<'a> = HashMap<&'a str, zbus::zvariant::Value<'a>>;

/// The arguments of `Notify(app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout)`.
pub fn notify_args<'a>(
    summary: &'a str,
    body: &'a str,
) -> (
    &'a str,
    u32,
    &'a str,
    &'a str,
    &'a str,
    Vec<&'a str>,
    Hints<'a>,
    i32,
) {
    let mut hints: Hints<'a> = HashMap::new();
    hints.insert("suppress-sound", true.into());
    // The desktop entry Kodare was started from (TASK-000043), so the desktop shows the notification as Kodare's.
    static ENTRY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let entry = ENTRY.get_or_init(crate::identity::this_desktop_entry);
    hints.insert("desktop-entry", entry.as_str().into());
    hints.insert("category", "im.received".into());
    (
        "Kodare",
        0,
        "kodare",
        summary,
        body,
        vec!["default", "Open"],
        hints,
        -1,
    )
}

/// The session-bus connection to the notification service, made once.
#[derive(Default)]
pub struct Notifier {
    bus: Mutex<Option<zbus::blocking::Connection>>,
}

impl Notifier {
    /// Shows one notification; its id. The first one connects and starts the click listener, which calls
    /// `on_click(id)` for every click on a notification (`on_click` of later calls is not used). The error says why
    /// the service is not available (no session bus, a minimal session without the service).
    pub fn send(
        &self,
        summary: &str,
        body: &str,
        on_click: impl Fn(u32) + Send + 'static,
    ) -> Result<u32, String> {
        let sent = self.bus(on_click).and_then(|bus| {
            bus.call_method(
                Some("org.freedesktop.Notifications"),
                "/org/freedesktop/Notifications",
                Some("org.freedesktop.Notifications"),
                "Notify",
                &notify_args(summary, body),
            )?
            .body()
            .deserialize::<u32>()
        });
        sent.map_err(|e| e.to_string())
    }

    /// The session bus, connected once; the listener for clicks starts with it.
    fn bus(
        &self,
        on_click: impl Fn(u32) + Send + 'static,
    ) -> zbus::Result<zbus::blocking::Connection> {
        let mut held = self.bus.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(bus) = &*held {
            return Ok(bus.clone());
        }
        let bus = zbus::blocking::Connection::session()?;
        let proxy = zbus::blocking::Proxy::new(
            &bus,
            "org.freedesktop.Notifications",
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
        )?;
        let clicks = proxy.receive_signal("ActionInvoked")?;
        std::thread::Builder::new()
            .name("kodare-notify".into())
            .spawn(move || {
                for message in clicks {
                    let Ok((id, action)) = message.body().deserialize::<(u32, String)>() else {
                        continue;
                    };
                    if action == "default" {
                        on_click(id);
                    }
                }
            })
            .map_err(|e| zbus::Error::Failure(e.to_string()))?;
        *held = Some(bus.clone());
        Ok(bus)
    }
}
