//! The environment of programs started from the AppImage: a fake one, built the way the released
//! AppImage's chain builds it (runtime, `AppRun`, GTK hook, `AppRun.wrapped`), and scrubbed back.
//! Unix only, as the AppImage and its `:`-separated lists are.
#![cfg(unix)]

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

/// As the runtime, linuxdeploy's GTK hook (v26.4.373) and AppImageKit's `AppRun.wrapped` leave them.
#[test]
fn a_child_gets_the_environment_from_before_the_chain() {
    let a = APPDIR;
    let launched = env(&[
        ("HOME", "/home/u"),
        ("APPDIR", a),
        ("APPIMAGE", "/home/u/kodare-x86_64.AppImage"),
        ("ARGV0", "./kodare-x86_64.AppImage"),
        ("OWD", "/home/u"),
        (
            "PATH",
            &format!("{a}/usr/bin/:{a}/sbin/:/opt/x/bin:/usr/bin"),
        ),
        // Unset before: nothing of the user's is left in it.
        ("LD_LIBRARY_PATH", &format!("{a}/usr/lib/:{a}/lib64/:")),
        ("PYTHONHOME", &format!("{a}/usr/")),
        ("PYTHONPATH", &format!("{a}/usr/share/pyshared/:/home/u/py")),
        // The user's own list starts with /usr/share: only the hook's copy goes.
        (
            "XDG_DATA_DIRS",
            &format!("{a}/usr/share/:{a}/usr/share:/usr/share:/usr/share:/opt/share"),
        ),
        // Set outright: what the user had is gone before Kodare starts.
        ("GTK_THEME", "Adwaita:dark"),
        ("GTK_PATH", &format!("{a}//usr/lib/gtk-3.0")),
        ("PYTHONDONTWRITEBYTECODE", "1"),
    ]);
    let before = env(&[
        ("HOME", "/home/u"),
        ("PATH", "/opt/x/bin:/usr/bin"),
        ("PYTHONPATH", "/home/u/py"),
        ("XDG_DATA_DIRS", "/usr/share:/opt/share"),
    ]);
    assert_eq!(scrubbed(&launched), before);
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
