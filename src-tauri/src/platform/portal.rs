//! The desktop's light/dark preference from the XDG desktop portal (T-THEME-c, DEC-000017; moved here in T-INV-84):
//! `org.freedesktop.portal.Settings`, namespace `org.freedesktop.appearance`, key `color-scheme` (0 no preference,
//! 1 prefer dark, 2 prefer light), kept current through its `SettingChanged` signal. `appearance.rs` resolves the
//! theme from the number. A macOS port reads `NSApp.effectiveAppearance` instead.

use std::sync::mpsc;

/// The portal's service, object, interface, and the setting it is asked for.
pub const PORTAL_SERVICE: &str = "org.freedesktop.portal.Desktop";
pub const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
pub const PORTAL_SETTINGS: &str = "org.freedesktop.portal.Settings";
pub const APPEARANCE_NAMESPACE: &str = "org.freedesktop.appearance";
pub const COLOR_SCHEME: &str = "color-scheme";

/// The number in a portal value: `ReadOne` and `SettingChanged` carry the `u32` in one variant, the older `Read` in a
/// variant inside a variant.
pub fn color_scheme_of(value: &zbus::zvariant::Value<'_>) -> Option<u32> {
    match value {
        zbus::zvariant::Value::U32(n) => Some(*n),
        zbus::zvariant::Value::Value(inner) => color_scheme_of(inner),
        _ => None,
    }
}

/// Follows the portal's `color-scheme` for as long as the session bus lasts (blocking: run it on a thread of its
/// own): subscribes to `SettingChanged` first, then reads the value once (so no change is missed) and calls
/// `on_value` with it and with every change. `answered` hears once the first read is done; it is dropped (the receiver
/// disconnects) when there is no session bus or portal. The error says why the preference is not followed.
pub fn watch_color_scheme(
    on_value: impl Fn(Option<u32>),
    answered: mpsc::Sender<()>,
) -> Result<(), String> {
    watch(on_value, answered).map_err(|e| e.to_string())
}

fn watch(on_value: impl Fn(Option<u32>), answered: mpsc::Sender<()>) -> zbus::Result<()> {
    let bus = zbus::blocking::Connection::session()?;
    let portal: zbus::blocking::Proxy<'_> = zbus::blocking::proxy::Builder::new(&bus)
        .destination(PORTAL_SERVICE)?
        .path(PORTAL_PATH)?
        .interface(PORTAL_SETTINGS)?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()?;
    let changes = portal.receive_signal("SettingChanged")?;
    on_value(read_color_scheme(&portal));
    let _ = answered.send(());
    drop(answered);
    for message in changes {
        let Ok((namespace, key, value)) =
            message
                .body()
                .deserialize::<(String, String, zbus::zvariant::OwnedValue)>()
        else {
            continue;
        };
        if namespace == APPEARANCE_NAMESPACE && key == COLOR_SCHEME {
            on_value(color_scheme_of(&value));
        }
    }
    Ok(())
}

/// `ReadOne` (portal version 2), else the older `Read`; None when neither answers with a number.
fn read_color_scheme(portal: &zbus::blocking::Proxy<'_>) -> Option<u32> {
    let args = (APPEARANCE_NAMESPACE, COLOR_SCHEME);
    portal
        .call::<_, _, zbus::zvariant::OwnedValue>("ReadOne", &args)
        .or_else(|_| portal.call::<_, _, zbus::zvariant::OwnedValue>("Read", &args))
        .ok()
        .and_then(|v| color_scheme_of(&v))
}
