//! The desktop's light/dark preference from the XDG desktop portal: 0 no preference, 1 prefer dark,
//! 2 prefer light. The twins answer in the same numbers.

use std::sync::mpsc;

use kodare_terminals::platform::session_bus::next;
use zbus::{OwnedVariant, Variant};

pub const PORTAL_SERVICE: &str = "org.freedesktop.portal.Desktop";
pub const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
pub const PORTAL_SETTINGS: &str = "org.freedesktop.portal.Settings";
pub const APPEARANCE_NAMESPACE: &str = "org.freedesktop.appearance";
pub const COLOR_SCHEME: &str = "color-scheme";

/// `ReadOne` and `SettingChanged` carry the `u32` in one variant, the older `Read` in a variant
/// inside a variant.
pub fn color_scheme_of(value: &Variant<'_>) -> Option<u32> {
    match value {
        Variant::U32(n) => Some(*n),
        Variant::Variant(inner) => color_scheme_of(inner),
        _ => None,
    }
}

/// Blocking, for as long as the session bus lasts. Subscribes first and then reads once, so no
/// change is missed; `on_value` gets both. `answered` hears once the first read is done, and is
/// dropped without a session bus or portal. The error says why the preference is not followed.
pub fn watch_color_scheme(
    on_value: impl Fn(Option<u32>),
    answered: mpsc::Sender<()>,
) -> Result<(), String> {
    watch(on_value, answered).map_err(|e| e.to_string())
}

fn watch(on_value: impl Fn(Option<u32>), answered: mpsc::Sender<()>) -> zbus::Result<()> {
    let (mut changes, now) = zbus::block_on(async {
        let bus = zbus::Connection::session().await?;
        let portal: zbus::Proxy<'_> = zbus::proxy::Builder::new(&bus)
            .destination(PORTAL_SERVICE)
            .path(PORTAL_PATH)
            .interface(PORTAL_SETTINGS)
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await?;
        let changes = portal.receive_signal("SettingChanged").await?;
        zbus::Result::Ok((changes, read_color_scheme(&portal).await))
    })?;
    on_value(now);
    let _ = answered.send(());
    drop(answered);
    while let Some(message) = next(&mut changes) {
        let Ok((namespace, key, value)) = message
            .body()
            .deserialize::<(String, String, OwnedVariant)>()
        else {
            continue;
        };
        if namespace == APPEARANCE_NAMESPACE && key == COLOR_SCHEME {
            on_value(color_scheme_of(&value));
        }
    }
    Ok(())
}

/// `ReadOne` (portal version 2), else the older `Read`.
async fn read_color_scheme(portal: &zbus::Proxy<'_>) -> Option<u32> {
    let args = (APPEARANCE_NAMESPACE, COLOR_SCHEME);
    let value: zbus::Result<OwnedVariant> = match portal.call("ReadOne", &args).await {
        Err(_) => portal.call("Read", &args).await,
        read => read,
    };
    value.ok().and_then(|v| color_scheme_of(&v))
}
