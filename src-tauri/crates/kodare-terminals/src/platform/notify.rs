//! Desktop notifications through `org.freedesktop.Notifications`: one connection, made at the first
//! one, with a listener for clicks. The text given here is already plain and escaped, as a service
//! may read a body as markup.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::sync::Mutex;

use super::session_bus::{next, within, ANSWER_WITHIN};

const SERVICE: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";

type Hints<'a> = HashMap<&'a str, zbus::Variant<'a>>;

/// `Notify(app_name, replaces_id, app_icon, summary, body, actions, hints, expire_timeout)`.
/// `entry`: the desktop entry Kodare was started from, so the desktop shows the notification as Kodare's.
pub fn notify_args<'a>(
    entry: &'a str,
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
    hints.insert("desktop-entry", entry.into());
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

#[derive(Default)]
pub struct Notifier {
    bus: Mutex<Option<zbus::Connection>>,
}

impl Notifier {
    /// Returns the notification's id. The first call starts the click listener, which calls
    /// `on_click(id)` for every click; `on_click` of later calls is not used. The error says why
    /// the service is not available.
    pub fn send(
        &self,
        entry: &str,
        summary: &str,
        body: &str,
        on_click: impl Fn(u32) + Send + 'static,
    ) -> Result<u32, String> {
        let sent = self.bus(on_click).and_then(|bus| {
            zbus::block_on(bus.call_method(
                Some(SERVICE),
                PATH,
                Some(SERVICE),
                "Notify",
                &notify_args(entry, summary, body),
            ))?
            .body()
            .deserialize::<u32>()
        });
        if matches!(&sent, Err(zbus::Error::InputOutput(e)) if e.kind() != std::io::ErrorKind::TimedOut)
        {
            // The bus is gone: the next one asks for it anew.
            *lock(&self.bus) = None;
        }
        sent.map_err(|e| e.to_string())
    }

    /// Connected once; the listener for clicks starts with it.
    fn bus(&self, on_click: impl Fn(u32) + Send + 'static) -> zbus::Result<zbus::Connection> {
        let mut held = lock(&self.bus);
        if let Some(bus) = &*held {
            return Ok(bus.clone());
        }
        let (bus, mut clicks) = zbus::block_on(async {
            let bus = within(ANSWER_WITHIN).build().await?;
            let proxy = zbus::Proxy::new(&bus, SERVICE, PATH, SERVICE).await?;
            let clicks = proxy.receive_signal("ActionInvoked").await?;
            zbus::Result::Ok((bus, clicks))
        })?;
        std::thread::Builder::new()
            .name("kodare-notify".into())
            .spawn(move || {
                while let Some(message) = next(&mut clicks) {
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
