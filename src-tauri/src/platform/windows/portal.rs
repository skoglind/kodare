//! The system's light/dark preference on Windows (TASK-000132): `AppsUseLightTheme` under
//! `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize` (0: apps use the dark mode, 1 or
//! missing: light), passed on in the portal's numbers (1 prefer dark, 2 prefer light), so `appearance.rs` resolves
//! the theme unchanged. A change is heard at once: the thread waits on the key with `RegNotifyChangeKeyValue`, which
//! returns when Settings › Personalisation › Colours writes it.

use std::sync::mpsc;

use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
    KEY_QUERY_VALUE, REG_NOTIFY_CHANGE_LAST_SET,
};

use super::win::{reg_dword, wide, Hive};

/// The key that holds the preference.
const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
/// The value: 0 dark, 1 light.
const APPS_USE_LIGHT_THEME: &str = "AppsUseLightTheme";

/// The portal's number for an `AppsUseLightTheme` value (missing: light, Windows' default).
pub fn color_scheme_of_light(light: Option<u32>) -> u32 {
    match light {
        Some(0) => 1,
        _ => 2,
    }
}

fn read() -> u32 {
    color_scheme_of_light(reg_dword(
        Hive::CurrentUser,
        PERSONALIZE,
        APPS_USE_LIGHT_THEME,
    ))
}

/// The key, open for change notifications for as long as this lives.
struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: a key this process opened.
        unsafe { RegCloseKey(self.0) };
    }
}

fn open_key() -> Result<Key, String> {
    let name = wide(PERSONALIZE);
    let mut key: HKEY = std::ptr::null_mut();
    // SAFETY: a NUL-terminated subkey name and a writable key slot.
    let rc = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            name.as_ptr(),
            0,
            KEY_NOTIFY | KEY_QUERY_VALUE,
            &mut key,
        )
    };
    if rc != 0 {
        return Err(format!(
            "HKEY_CURRENT_USER\\{PERSONALIZE}: {}",
            std::io::Error::from_raw_os_error(rc as i32)
        ));
    }
    Ok(Key(key))
}

/// Follows the preference for the app's life (blocking: run it on a thread of its own): `on_value` gets the value now
/// and every change; `answered` hears once the first read is done. The error says why changes are not followed (the
/// key cannot be opened or watched); the first value was given before it.
pub fn watch_color_scheme(
    on_value: impl Fn(Option<u32>),
    answered: mpsc::Sender<()>,
) -> Result<(), String> {
    let mut last = read();
    on_value(Some(last));
    let _ = answered.send(());
    drop(answered);
    let key = open_key()?;
    loop {
        // SAFETY: an open key; synchronous: returns when a value of the key changes.
        let rc = unsafe {
            RegNotifyChangeKeyValue(
                key.0,
                0,
                REG_NOTIFY_CHANGE_LAST_SET,
                std::ptr::null_mut(),
                0,
            )
        };
        if rc != 0 {
            return Err(format!(
                "cannot watch HKEY_CURRENT_USER\\{PERSONALIZE}: {}",
                std::io::Error::from_raw_os_error(rc as i32)
            ));
        }
        let now = read();
        if now != last {
            last = now;
            on_value(Some(now));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_is_dark_and_anything_else_is_light() {
        assert_eq!(color_scheme_of_light(Some(0)), 1);
        assert_eq!(color_scheme_of_light(Some(1)), 2);
        assert_eq!(color_scheme_of_light(None), 2);
    }
}
