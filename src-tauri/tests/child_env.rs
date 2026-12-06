//! The environment of programs started from the AppImage (T-INV-12, PLAT-03): a fake environment built the way the
//! released AppImage's chain builds it (runtime → `AppRun` → GTK hook → `AppRun.wrapped`), scrubbed back. The
//! classic snap's the same way (T-PUB-08c): `snap run` and the app's `environment:`, scrubbed back.
//!
//! Unix only: the AppImage and the snap are Linux packages, and their `:`-separated lists are Unix's.
#![cfg(unix)]

use std::collections::BTreeMap;
use std::ffi::OsString;

use kodare_lib::child_env::{changes, snap_changes};

const APPDIR: &str = "/tmp/.mount_kodareAbC123";

type Env = BTreeMap<String, String>;

fn env(pairs: &[(&str, &str)]) -> Env {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

/// What Kodare's process sees, from the environment it was started in: the runtime, then
/// `apprun-hooks/linuxdeploy-plugin-gtk.sh` (v26.4.373), then AppImageKit's `AppRun.wrapped` (its format strings).
fn chain(original: &Env) -> Env {
    let a = APPDIR;
    let mut e = original.clone();
    let get = |e: &Env, k: &str| e.get(k).cloned();
    // The runtime.
    e.insert("APPDIR".into(), a.into());
    e.insert(
        "APPIMAGE".into(),
        "/home/u/Apps/kodare-x86_64.AppImage".into(),
    );
    e.insert("ARGV0".into(), "./kodare-x86_64.AppImage".into());
    e.insert("OWD".into(), "/home/u".into());
    // The GTK hook.
    e.insert("GTK_DATA_PREFIX".into(), a.into());
    e.insert("GTK_THEME".into(), "Adwaita:dark".into());
    let xdg = get(&e, "XDG_DATA_DIRS").unwrap_or_default();
    e.insert(
        "XDG_DATA_DIRS".into(),
        format!("{a}/usr/share:/usr/share:{xdg}"),
    );
    for (k, v) in [
        ("GSETTINGS_SCHEMA_DIR", "/usr/share/glib-2.0/schemas"),
        ("GI_TYPELIB_PATH", "/usr/lib/girepository-1.0"),
        ("GIO_MODULE_DIR", "/usr/lib/gio/modules"),
        ("GTK_EXE_PREFIX", "/usr"),
        ("GTK_PATH", "/usr/lib/gtk-3.0"),
        (
            "GTK_IM_MODULE_FILE",
            "/usr/lib/gtk-3.0/3.0.0/immodules.cache",
        ),
        (
            "GDK_PIXBUF_MODULE_FILE",
            "/usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache",
        ),
    ] {
        e.insert(k.into(), format!("{a}/{v}"));
    }
    // AppRun.wrapped.
    let old = |e: &Env, k: &str| get(e, k).unwrap_or_default();
    e.insert("PYTHONHOME".into(), format!("{a}/usr/"));
    let path = old(&e, "PATH");
    e.insert(
        "PATH".into(),
        format!("{a}/usr/bin/:{a}/usr/sbin/:{a}/usr/games/:{a}/bin/:{a}/sbin/:{path}"),
    );
    let ld = old(&e, "LD_LIBRARY_PATH");
    let libs: String = [
        "usr/lib/",
        "usr/lib/i386-linux-gnu/",
        "usr/lib/x86_64-linux-gnu/",
        "usr/lib32/",
        "usr/lib64/",
        "lib/",
        "lib/i386-linux-gnu/",
        "lib/x86_64-linux-gnu/",
        "lib32/",
        "lib64/",
    ]
    .iter()
    .map(|l| format!("{a}/{l}:"))
    .collect();
    e.insert("LD_LIBRARY_PATH".into(), format!("{libs}{ld}"));
    let py = old(&e, "PYTHONPATH");
    e.insert("PYTHONPATH".into(), format!("{a}/usr/share/pyshared/:{py}"));
    let xdg = get(&e, "XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share/:/usr/share/".into());
    e.insert("XDG_DATA_DIRS".into(), format!("{a}/usr/share/:{xdg}"));
    let perl = old(&e, "PERLLIB");
    e.insert(
        "PERLLIB".into(),
        format!("{a}/usr/share/perl5/:{a}/usr/lib/perl5/:{perl}"),
    );
    let schemas = old(&e, "GSETTINGS_SCHEMA_DIR");
    e.insert(
        "GSETTINGS_SCHEMA_DIR".into(),
        format!("{a}/usr/share/glib-2.0/schemas/:{schemas}"),
    );
    let qt = old(&e, "QT_PLUGIN_PATH");
    e.insert(
        "QT_PLUGIN_PATH".into(),
        format!("{a}/usr/lib/qt4/plugins/:{a}/usr/lib64/qt5/plugins/:{qt}"),
    );
    let gst = old(&e, "GST_PLUGIN_SYSTEM_PATH");
    e.insert(
        "GST_PLUGIN_SYSTEM_PATH".into(),
        format!("{a}/usr/lib/gstreamer:{gst}"),
    );
    let gst1 = old(&e, "GST_PLUGIN_SYSTEM_PATH_1_0");
    e.insert(
        "GST_PLUGIN_SYSTEM_PATH_1_0".into(),
        format!("{a}/usr/lib/gstreamer-1.0:{gst1}"),
    );
    e.insert("PYTHONDONTWRITEBYTECODE".into(), "1".into());
    e
}

/// `e` with [`changes`] applied: what a child gets.
fn scrubbed(e: &Env) -> Env {
    let vars = e
        .iter()
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
    let mut out = e.clone();
    for (k, v) in changes(vars) {
        let k = k.into_string().unwrap();
        match v {
            Some(v) => out.insert(k, v.into_string().unwrap()),
            None => out.remove(&k),
        };
    }
    out
}

#[test]
fn a_child_gets_the_environment_from_before_the_chain() {
    let original = env(&[
        ("HOME", "/home/u"),
        ("PATH", "/home/u/.local/bin:/usr/local/bin:/usr/bin:/bin"),
        (
            "XDG_DATA_DIRS",
            "/home/u/.local/share/flatpak/exports/share:/usr/local/share:/usr/share",
        ),
        ("LANG", "sv_SE.UTF-8"),
        ("XDG_RUNTIME_DIR", "/run/user/1000"),
    ]);
    let launched = chain(&original);
    assert!(launched["LD_LIBRARY_PATH"].starts_with(APPDIR));
    assert_eq!(scrubbed(&launched), original);
}

#[test]
fn variables_that_were_set_keep_their_values_and_order() {
    let original = env(&[
        ("PATH", "/opt/x/bin:/usr/bin"),
        ("LD_LIBRARY_PATH", "/opt/x/lib"),
        ("PYTHONPATH", "/home/u/py"),
        ("PERLLIB", "/home/u/perl"),
        ("QT_PLUGIN_PATH", "/opt/qt/plugins"),
        ("GST_PLUGIN_SYSTEM_PATH_1_0", "/opt/gst"),
        // The user's own list starting with /usr/share: only the hook's copy goes.
        ("XDG_DATA_DIRS", "/usr/share:/opt/share"),
    ]);
    assert_eq!(scrubbed(&chain(&original)), original);
}

#[test]
fn an_unset_xdg_data_dirs_is_unset_again() {
    // The hook makes it non-empty, so AppRun.wrapped's default is not used; GLib's own default applies once it is
    // removed.
    let original = env(&[("PATH", "/usr/bin")]);
    let child = scrubbed(&chain(&original));
    assert_eq!(child, original);
    assert!(!child.contains_key("XDG_DATA_DIRS"));
    assert!(!child.contains_key("LD_LIBRARY_PATH"));
}

#[test]
fn values_the_chain_overwrote_are_removed() {
    // The hook sets these outright: the user's own value is gone before Kodare starts, so the child gets none.
    let original = env(&[
        ("PATH", "/usr/bin"),
        ("GTK_THEME", "Breeze"),
        ("GSETTINGS_SCHEMA_DIR", "/home/u/schemas"),
        ("PYTHONDONTWRITEBYTECODE", "1"),
    ]);
    let child = scrubbed(&chain(&original));
    assert_eq!(child, env(&[("PATH", "/usr/bin")]));
}

#[test]
fn appdir_entries_anywhere_go_and_relative_entries_stay() {
    let a = APPDIR;
    let vars = env(&[
        ("APPDIR", a),
        ("PATH", &format!("bin:/usr/bin:{a}//usr/bin:{a}:/usr/sbin")),
        ("LD_LIBRARY_PATH", &format!("{a}/usr/lib/")),
        // Same prefix, another folder: not inside APPDIR.
        ("PERLLIB", &format!("{a}x/perl")),
        // Not a variable of the chain.
        ("MY_DIRS", &format!("{a}/usr/share")),
    ]);
    let child = scrubbed(&vars);
    assert_eq!(
        child,
        env(&[
            ("PATH", "bin:/usr/bin:/usr/sbin"),
            ("PERLLIB", &format!("{a}x/perl")),
            ("MY_DIRS", &format!("{a}/usr/share")),
        ])
    );
}

#[test]
fn without_appdir_nothing_changes() {
    let mut launched = chain(&env(&[("PATH", "/usr/bin")]));
    launched.remove("APPDIR");
    let vars = launched
        .iter()
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
    assert!(changes(vars).is_empty());
}

#[test]
fn an_appdir_that_is_not_an_absolute_folder_below_the_root_changes_nothing() {
    for appdir in ["", "/", "relative/mount"] {
        let vars = [
            ("APPDIR".into(), OsString::from(appdir)),
            ("PATH".into(), OsString::from("/usr/bin:relative/mount/bin")),
            ("GTK_THEME".into(), OsString::from("Adwaita:dark")),
        ];
        assert!(changes(vars).is_empty(), "APPDIR={appdir:?}");
    }
}

#[test]
#[cfg(unix)] // bytes that are not UTF-8 (Windows' strings are UTF-16)
fn a_non_utf8_entry_is_kept() {
    use std::os::unix::ffi::OsStringExt;
    let odd = OsString::from_vec(b"/opt/\xff/bin".to_vec());
    let mut path = OsString::from(format!("{APPDIR}/usr/bin:"));
    path.push(&odd);
    let out = changes([("APPDIR".into(), APPDIR.into()), ("PATH".into(), path)]);
    assert!(out.contains(&("PATH".into(), Some(odd))));
}

// The classic snap (T-PUB-08c).

const SNAP: &str = "/snap/kodare/42";

/// What Kodare's process sees in the snap: `snap run`'s variables for a classic app (snapd `snap/snapenv`: `HOME` and
/// `XDG_RUNTIME_DIR` stay), then the app's `environment:` from `snap/snapcraft.yaml` (outright, `$SNAP` expanded).
fn snap_run(original: &Env) -> Env {
    let s = SNAP;
    let mut e = original.clone();
    for (k, v) in [
        ("SNAP", s.to_string()),
        ("SNAP_COMMON", "/var/snap/kodare/common".into()),
        ("SNAP_DATA", "/var/snap/kodare/42".into()),
        ("SNAP_NAME", "kodare".into()),
        ("SNAP_INSTANCE_NAME", "kodare".into()),
        ("SNAP_INSTANCE_KEY", String::new()),
        ("SNAP_VERSION", "26.4.400".into()),
        ("SNAP_REVISION", "42".into()),
        ("SNAP_ARCH", "amd64".into()),
        (
            "SNAP_LIBRARY_PATH",
            "/var/lib/snapd/lib/gl:/var/lib/snapd/lib/gl32:/var/lib/snapd/void".into(),
        ),
        ("SNAP_REEXEC", String::new()),
        ("SNAP_UID", "1000".into()),
        ("SNAP_EUID", "1000".into()),
        ("SNAP_APP_NAME", "kodare".into()),
        ("SNAP_APP_COMMON_ID", "app.kodare.Kodare".into()),
        ("SNAP_USER_COMMON", "/home/u/snap/kodare/common".into()),
        ("SNAP_USER_DATA", "/home/u/snap/kodare/42".into()),
        ("SNAP_REAL_HOME", "/home/u".into()),
        (
            "BAMF_DESKTOP_FILE_HINT",
            "/var/lib/snapd/desktop/applications/kodare_kodare.desktop".into(),
        ),
        // snapcraft.yaml, apps.kodare.environment.
        (
            "GSETTINGS_SCHEMA_DIR",
            format!("{s}/usr/share/glib-2.0/schemas"),
        ),
        (
            "GDK_PIXBUF_MODULE_FILE",
            format!("{s}/usr/lib/x86_64-linux-gnu/gdk-pixbuf-2.0/2.10.0/loaders.cache"),
        ),
        (
            "GIO_MODULE_DIR",
            format!("{s}/usr/lib/x86_64-linux-gnu/gio/modules"),
        ),
        (
            "GBM_BACKENDS_PATH",
            format!("{s}/usr/lib/x86_64-linux-gnu/gbm"),
        ),
        (
            "LIBGL_DRIVERS_PATH",
            format!("{s}/usr/lib/x86_64-linux-gnu/dri"),
        ),
        ("DRIRC_CONFIGDIR", format!("{s}/usr/share/drirc.d")),
        (
            "GST_PLUGIN_SYSTEM_PATH_1_0",
            format!("{s}/usr/lib/x86_64-linux-gnu/gstreamer-1.0"),
        ),
        (
            "GST_PLUGIN_SCANNER_1_0",
            format!("{s}/usr/lib/x86_64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"),
        ),
        // The host's default vendor folders, then the snap's.
        (
            "__EGL_VENDOR_LIBRARY_DIRS",
            format!(
                "/etc/glvnd/egl_vendor.d:/usr/share/glvnd/egl_vendor.d:{s}/usr/share/glvnd/egl_vendor.d"
            ),
        ),
    ] {
        e.insert(k.into(), v);
    }
    e
}

#[test]
fn a_users_own_egl_vendor_folders_stay() {
    // Only the default left: removed (snap_run's case); anything else left: kept.
    let s = SNAP;
    let vars = env(&[
        ("SNAP", s),
        (
            "__EGL_VENDOR_LIBRARY_DIRS",
            &format!("/opt/egl:{s}/usr/share/glvnd/egl_vendor.d"),
        ),
    ]);
    assert_eq!(
        snap_scrubbed(&vars),
        env(&[("__EGL_VENDOR_LIBRARY_DIRS", "/opt/egl")])
    );
}

/// `e` with [`snap_changes`] applied.
fn snap_scrubbed(e: &Env) -> Env {
    let vars = e
        .iter()
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
    let mut out = e.clone();
    for (k, v) in snap_changes(vars) {
        let k = k.into_string().unwrap();
        match v {
            Some(v) => out.insert(k, v.into_string().unwrap()),
            None => out.remove(&k),
        };
    }
    out
}

#[test]
fn a_child_gets_the_environment_from_before_snap_run() {
    let original = env(&[
        ("HOME", "/home/u"),
        (
            "PATH",
            "/home/u/.local/bin:/usr/local/bin:/usr/bin:/bin:/snap/bin",
        ),
        (
            "XDG_DATA_DIRS",
            "/usr/local/share:/usr/share:/var/lib/snapd/desktop",
        ),
        ("XDG_RUNTIME_DIR", "/run/user/1000"),
        ("LANG", "sv_SE.UTF-8"),
    ]);
    let launched = snap_run(&original);
    assert_eq!(snap_scrubbed(&launched), original);
    // The AppImage's scrub leaves the snap alone.
    let vars = launched
        .iter()
        .map(|(k, v)| (OsString::from(k), OsString::from(v)));
    assert!(changes(vars).is_empty());
}

#[test]
fn snap_entries_go_from_any_variable_and_the_users_own_stay_in_order() {
    let s = SNAP;
    let gl = "/var/lib/snapd/lib/gl:/var/lib/snapd/lib/gl32:/var/lib/snapd/void";
    let other = format!("{s}0/x:/snap/kodare/current/usr/bin:snap/kodare/42");
    let hint = "/var/lib/snapd/desktop/applications/code_code.desktop";
    let vars = env(&[
        ("SNAP", s),
        ("SNAP_INSTANCE_NAME", "kodare"),
        ("SNAP_LIBRARY_PATH", gl),
        // A snapcraft.yaml that prepends to lists (snapcraft's strict-snap defaults).
        (
            "PATH",
            &format!("{s}/usr/sbin:{s}/usr/bin:/opt/x/bin:/usr/bin"),
        ),
        ("LD_LIBRARY_PATH", &format!("{gl}:{s}/usr/lib:/opt/x/lib")),
        ("SOME_FUTURE_VAR", &format!("{s}/usr/share/thing")),
        // Same prefix, another folder; the `current` link; a relative entry: not inside $SNAP.
        ("OTHER", &other),
        // snapd's GL folder outside LD_LIBRARY_PATH.
        ("NOT_LD", "/var/lib/snapd/lib/gl"),
        // Another snap's menu hint is not Kodare's.
        ("BAMF_DESKTOP_FILE_HINT", hint),
        ("SNAPCRAFT_BUILD_INFO", "1"),
    ]);
    assert_eq!(
        snap_scrubbed(&vars),
        env(&[
            ("PATH", "/opt/x/bin:/usr/bin"),
            ("LD_LIBRARY_PATH", "/opt/x/lib"),
            ("OTHER", &other),
            ("NOT_LD", "/var/lib/snapd/lib/gl"),
            ("BAMF_DESKTOP_FILE_HINT", hint),
            ("SNAPCRAFT_BUILD_INFO", "1"),
        ])
    );
}

#[test]
fn fedoras_snap_mount_folder_is_scrubbed_the_same_way() {
    let s = "/var/lib/snapd/snap/kodare/42";
    let vars = env(&[
        ("SNAP", s),
        ("SNAP_NAME", "kodare"),
        (
            "GIO_MODULE_DIR",
            &format!("{s}/usr/lib/aarch64-linux-gnu/gio/modules"),
        ),
        ("PATH", "/usr/bin"),
    ]);
    assert_eq!(snap_scrubbed(&vars), env(&[("PATH", "/usr/bin")]));
}

#[test]
fn without_a_snap_folder_nothing_changes() {
    for snap in [
        None,
        Some(""),
        Some("/"),
        Some("/snap"),
        Some("relative/kodare/1"),
    ] {
        let mut vars = vec![
            ("SNAP_NAME".into(), OsString::from("kodare")),
            (
                "PATH".into(),
                OsString::from("/snap/kodare/1/usr/bin:/usr/bin"),
            ),
        ];
        if let Some(s) = snap {
            vars.push(("SNAP".into(), s.into()));
        }
        assert!(snap_changes(vars).is_empty(), "SNAP={snap:?}");
    }
}
