//! The light/dark theme (T-THEME-c, TH-02, D-198, DEC-000017): the resolver, the portal's value, the state that
//! pushes changes to every listening page, and the window's initialization script.

use std::fs;
use std::sync::{Arc, Mutex};

use kodare_lib::appearance::{
    resolve, zoom_factor, Appearance, CursorStyle, Look, LookSettings, Theme, ThemePreference,
};
#[cfg(target_os = "linux")]
use kodare_lib::platform::portal::color_scheme_of;
use tauri::ipc::{Channel, InvokeResponseBody};

#[test]
fn the_setting_decides_unless_it_follows_the_system() {
    // Dark and Light override whatever the desktop says, a missing portal too.
    for portal in [None, Some(0), Some(1), Some(2), Some(7)] {
        assert_eq!(resolve(ThemePreference::Dark, portal), Theme::Dark);
        assert_eq!(resolve(ThemePreference::Light, portal), Theme::Light);
    }
}

#[test]
fn the_system_is_the_portals_color_scheme_and_dark_without_a_preference() {
    // 0 no preference, 1 prefer dark, 2 prefer light (org.freedesktop.appearance color-scheme).
    assert_eq!(resolve(ThemePreference::System, Some(0)), Theme::Light); // DEC-000020
    assert_eq!(resolve(ThemePreference::System, Some(1)), Theme::Dark);
    assert_eq!(resolve(ThemePreference::System, Some(2)), Theme::Light);
    // No portal (no session bus, E2E's private bus) or a value from a later portal version: dark (DEC-000017).
    assert_eq!(resolve(ThemePreference::System, None), Theme::Dark);
    assert_eq!(resolve(ThemePreference::System, Some(3)), Theme::Dark);
    // The default follows the system (T-THEME-e, DEC-000017 `theme_default`): dark unless the desktop asks for light.
    assert_eq!(ThemePreference::default(), ThemePreference::System);
    assert_eq!(resolve(ThemePreference::default(), None), Theme::Dark);
}

#[cfg(target_os = "linux")] // the XDG portal (macOS: NSUserDefaults)
#[test]
fn the_portal_value_is_read_through_one_or_two_variants() {
    use zbus::zvariant::Value;
    // ReadOne and SettingChanged: the u32 itself.
    assert_eq!(color_scheme_of(&Value::U32(2)), Some(2));
    // The older Read: a variant inside the variant.
    assert_eq!(
        color_scheme_of(&Value::Value(Box::new(Value::U32(1)))),
        Some(1)
    );
    assert_eq!(color_scheme_of(&Value::Str("dark".into())), None);
    assert_eq!(color_scheme_of(&Value::I32(2)), None);
}

/// A channel recording the themes of the looks it carries.
fn recording() -> (Channel<Look>, Arc<Mutex<Vec<String>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&seen);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            into.lock().unwrap().push(
                serde_json::from_str::<serde_json::Value>(&json).unwrap()["theme"]
                    .as_str()
                    .unwrap()
                    .to_owned(),
            );
        }
        Ok(())
    });
    (channel, seen)
}

#[test]
fn every_listening_page_hears_each_change_of_the_effective_theme_only() {
    let appearance = Appearance::new(ThemePreference::System);
    let (main, main_seen) = recording();
    let (inbox, inbox_seen) = recording();
    assert_eq!(appearance.listen("main", main).theme, Theme::Dark);
    assert_eq!(appearance.listen("decisions", inbox).theme, Theme::Dark);
    // The desktop switches to light: both windows hear it.
    assert_eq!(appearance.set_color_scheme(Some(2)), Some(Theme::Light));
    // No preference after light: still light (DEC-000020), nothing to say.
    assert_eq!(appearance.set_color_scheme(Some(0)), None);
    // "Prefer dark": both windows hear dark.
    assert_eq!(appearance.set_color_scheme(Some(1)), Some(Theme::Dark));
    // The setting overrides the desktop…
    assert_eq!(
        appearance.set_preference(ThemePreference::Light),
        Some(Theme::Light)
    );
    assert_eq!(appearance.set_color_scheme(Some(1)), None);
    assert_eq!(appearance.effective(), Theme::Light);
    // …and following the system again takes the desktop's value as it is now.
    assert_eq!(
        appearance.set_preference(ThemePreference::System),
        Some(Theme::Dark)
    );
    let want = vec!["light", "dark", "light", "dark"];
    assert_eq!(*main_seen.lock().unwrap(), want);
    assert_eq!(*inbox_seen.lock().unwrap(), want);
    // A reloading page no longer hears anything until it listens again; the other window still does.
    appearance.page_loading("decisions");
    appearance.set_color_scheme(Some(2));
    assert_eq!(main_seen.lock().unwrap().len(), 5);
    assert_eq!(inbox_seen.lock().unwrap().len(), 4);
    // The portal going away: dark.
    assert_eq!(appearance.set_color_scheme(None), Some(Theme::Dark));
}

#[test]
fn the_change_hook_hears_each_change_of_the_effective_theme_only() {
    // T-THEME-d: Claude Code's theme follows a change, never the theme at start or a non-change.
    let appearance = Appearance::new(ThemePreference::System);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&seen);
    appearance.on_change(move |t| into.lock().unwrap().push(t));
    appearance.set_color_scheme(Some(1));
    appearance.set_color_scheme(Some(2));
    appearance.set_preference(ThemePreference::Light);
    appearance.set_preference(ThemePreference::Dark);
    assert_eq!(*seen.lock().unwrap(), vec![Theme::Light, Theme::Dark]);
}

#[test]
fn the_setting_is_read_again_from_the_global_file() {
    let dir = tempfile::tempdir().unwrap();
    let appearance = Appearance::new(ThemePreference::System);
    // No file: the default.
    assert_eq!(appearance.reload_settings(Some(dir.path())), None);
    fs::write(
        dir.path().join("settings.json"),
        r#"{ "appearance": { "theme": "light" } }"#,
    )
    .unwrap();
    assert_eq!(
        appearance.reload_settings(Some(dir.path())),
        Some(Theme::Light)
    );
    assert_eq!(appearance.preference(), ThemePreference::Light);
    // A broken edit keeps the value it had (the settings reader's rule).
    fs::write(
        dir.path().join("settings.json"),
        r#"{ "appearance": { "theme": "purple" } }"#,
    )
    .unwrap();
    assert_eq!(appearance.reload_settings(Some(dir.path())), None);
    assert_eq!(appearance.effective(), Theme::Light);
    // No config directory: the default.
    assert_eq!(appearance.reload_settings(None), Some(Theme::Dark));
}

#[test]
fn each_theme_has_its_palettes_canvas_and_an_early_script() {
    // The palettes' --bg (src/styles/theme.css): what the window shows before any CSS.
    let css = include_str!("../../src/styles/theme.css");
    let bg = |block: &str| {
        let start = css.find(block).unwrap();
        let rest = &css[start..];
        let at = rest.find("--bg:").unwrap();
        let value = rest[at + 5..].split(';').next().unwrap().trim().to_owned();
        value.to_ascii_lowercase()
    };
    for (theme, block) in [
        (Theme::Dark, ":root {"),
        (Theme::Light, r#":root[data-theme="light"] {"#),
    ] {
        let tauri::window::Color(r, g, b, a) = theme.canvas();
        assert_eq!(a, 0xff);
        assert_eq!(format!("#{r:02x}{g:02x}{b:02x}"), bg(block), "{theme:?}");
    }
    // The script sets <html data-theme> (now, or as soon as the parser adds <html>).
    for theme in [Theme::Dark, Theme::Light] {
        let script = theme.init_script();
        assert!(script.contains(&format!("const t=\"{}\"", theme.name())));
        assert!(script.contains("dataset.theme=t"));
        assert!(script.contains("MutationObserver"));
        // `<html data-platform="mac">` on macOS only (TASK-000122: the stylesheet's macOS fonts).
        assert_eq!(
            script.contains("dataset.platform=\"mac\""),
            cfg!(target_os = "macos")
        );
    }
    assert_eq!(
        serde_json::to_value(Theme::Light).unwrap(),
        serde_json::json!("light")
    );
    assert_eq!(Theme::Dark.native(), tauri::Theme::Dark);
    assert_eq!(Theme::Light.native(), tauri::Theme::Light);
}

/// A channel recording the looks it carries, as JSON.
fn recording_looks() -> (Channel<Look>, Arc<Mutex<Vec<serde_json::Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&seen);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            into.lock()
                .unwrap()
                .push(serde_json::from_str(&json).unwrap());
        }
        Ok(())
    });
    (channel, seen)
}

#[test]
fn the_look_carries_the_theme_zoom_and_fonts_in_the_settings_shape() {
    // T-INV-73: what `appearance_listen` answers and pushes.
    let appearance = Appearance::new(ThemePreference::Light);
    let (channel, _) = recording_looks();
    assert_eq!(
        serde_json::to_value(appearance.listen("main", channel)).unwrap(),
        serde_json::json!({
            "theme": "light",
            "zoom": 100,
            "terminal": { "fontFamily": "", "cursorStyle": "block", "cursorBlink": true },
            "editor": { "fontFamily": "", "fontSize": 13.0 }
        })
    );
    assert_eq!(appearance.zoom_factor(), 1.0);
}

#[test]
fn a_change_of_the_zoom_or_a_font_reaches_every_page_but_not_the_theme_hook() {
    // T-INV-73: any Kodare window hears the look; Claude Code's theme (the hook) only follows the theme.
    let appearance = Appearance::new(ThemePreference::Dark);
    let hook = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&hook);
    appearance.on_change(move |t| into.lock().unwrap().push(t));
    let (main, main_seen) = recording_looks();
    let (inbox, inbox_seen) = recording_looks();
    appearance.listen("main", main);
    appearance.listen("decisions", inbox);
    let mut look = LookSettings::default();
    // Nothing changed: nothing sent.
    assert!(!appearance.set_look(look.clone()));
    look.zoom = 125;
    assert!(appearance.set_look(look.clone()));
    look.terminal.font_family = "\"Fira Code\", monospace".into();
    look.terminal.cursor_style = CursorStyle::Bar;
    assert!(appearance.set_look(look.clone()));
    look.editor.font_size = 15.0;
    assert!(appearance.set_look(look.clone()));
    for seen in [&main_seen, &inbox_seen] {
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0]["zoom"], 125);
        assert_eq!(
            seen[1]["terminal"]["fontFamily"],
            "\"Fira Code\", monospace"
        );
        assert_eq!(seen[1]["terminal"]["cursorStyle"], "bar");
        assert_eq!(seen[2]["editor"]["fontSize"], 15.0);
        assert!(seen.iter().all(|l| l["theme"] == "dark"));
    }
    assert!(hook.lock().unwrap().is_empty());
    assert_eq!(appearance.zoom_factor(), 1.25);
    // The theme still reports its own change only.
    assert_eq!(
        appearance.set_preference(ThemePreference::Light),
        Some(Theme::Light)
    );
    assert_eq!(*hook.lock().unwrap(), vec![Theme::Light]);
    assert_eq!(main_seen.lock().unwrap().len(), 4);
}

#[test]
fn the_look_settings_are_read_again_from_the_global_file() {
    let dir = tempfile::tempdir().unwrap();
    let appearance = Appearance::new(ThemePreference::System);
    let (channel, seen) = recording_looks();
    appearance.listen("main", channel);
    fs::write(
        dir.path().join("settings.json"),
        r#"{ "appearance": { "zoom": 150 },
             "terminal": { "fontFamily": "Iosevka", "cursorStyle": "underline", "cursorBlink": false },
             "documents": { "fontFamily": "JetBrains Mono", "fontSize": 16 } }"#,
    )
    .unwrap();
    // The theme did not change: None, but the look was pushed.
    assert_eq!(appearance.reload_settings(Some(dir.path())), None);
    let look = appearance.look();
    assert_eq!(look.settings.zoom, 150);
    assert_eq!(look.settings.terminal.font_family, "Iosevka");
    assert_eq!(look.settings.terminal.cursor_style, CursorStyle::Underline);
    assert!(!look.settings.terminal.cursor_blink);
    assert_eq!(look.settings.editor.font_family, "JetBrains Mono");
    assert_eq!(look.settings.editor.font_size, 16.0);
    assert_eq!(seen.lock().unwrap().len(), 1);
    // A broken edit of the zoom keeps the value it had (the settings reader's rule); the other keys still apply.
    fs::write(
        dir.path().join("settings.json"),
        r#"{ "appearance": { "zoom": 1000 }, "documents": { "fontSize": 16 } }"#,
    )
    .unwrap();
    appearance.reload_settings(Some(dir.path()));
    assert_eq!(appearance.look().settings.zoom, 150);
    assert_eq!(appearance.look().settings.terminal.font_family, "");
    // No config directory: the defaults.
    appearance.reload_settings(None);
    assert_eq!(appearance.look().settings, LookSettings::default());
}

#[test]
fn the_zoom_factor_is_the_percentage_within_its_bounds() {
    assert_eq!(zoom_factor(100), 1.0);
    assert_eq!(zoom_factor(50), 0.5);
    assert_eq!(zoom_factor(300), 3.0);
    assert_eq!(zoom_factor(10), 0.5);
    assert_eq!(zoom_factor(1000), 3.0);
    assert_eq!(LookSettings::default().zoom, 100);
}
