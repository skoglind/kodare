//! The environment of programs started from the AppImage (T-INV-12, PLAT-03): a fake environment built the way the
//! released AppImage's chain builds it (runtime → `AppRun` → GTK hook → `AppRun.wrapped`), scrubbed back.

use std::collections::BTreeMap;
use std::ffi::OsString;

use kodare_lib::child_env::changes;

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
fn a_non_utf8_entry_is_kept() {
    use std::os::unix::ffi::OsStringExt;
    let odd = OsString::from_vec(b"/opt/\xff/bin".to_vec());
    let mut path = OsString::from(format!("{APPDIR}/usr/bin:"));
    path.push(&odd);
    let out = changes([("APPDIR".into(), APPDIR.into()), ("PATH".into(), path)]);
    assert!(out.contains(&("PATH".into(), Some(odd))));
}
