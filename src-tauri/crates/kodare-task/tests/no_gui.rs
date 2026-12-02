//! `kodare-task` never starts, focuses or talks to the GUI (T-TASK-b, as kodare-decision: T-DEC-02, AC-M6-09): its normal dependency tree holds
//! no Tauri/GTK/WebKit crate, no single-instance plugin and no D-Bus crate (so it cannot reach a running Kodare's
//! single-instance name), and the built binary links no GTK, WebKit or libsoup library (`ldd`).

use std::process::Command;

/// Crate names (or name prefixes) that must not appear.
const FORBIDDEN: &[&str] = &[
    "tauri",
    "gtk",
    "gdk",
    "webkit2gtk",
    "javascriptcore",
    "wry",
    "tao",
    "soup",
    "glib",
    "cairo",
    "pango",
    "atk",
    "zbus",
    "dbus",
];

fn forbidden(name: &str) -> bool {
    FORBIDDEN.iter().any(|f| {
        name == *f || name.starts_with(&format!("{f}-")) || name.starts_with(&format!("{f}_"))
    })
}

#[test]
fn no_gui_or_dbus_crate_in_the_tree() {
    let manifest = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml");
    let out = Command::new(env!("CARGO"))
        .args([
            "tree",
            "--locked",
            "--manifest-path",
            manifest,
            "-p",
            "kodare-task",
            "-e",
            "normal",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ])
        .output()
        .expect("cargo tree runs");
    assert!(
        out.status.success(),
        "cargo tree failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let tree = String::from_utf8(out.stdout).expect("cargo tree prints UTF-8");
    let names: Vec<&str> = tree
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .collect();
    assert_eq!(names.first(), Some(&"kodare-task"), "{tree}");
    let bad: Vec<&str> = names.iter().copied().filter(|n| forbidden(n)).collect();
    assert!(
        bad.is_empty(),
        "kodare-task must not depend on a GUI or D-Bus crate: {bad:?}\n{tree}"
    );
}

#[test]
fn the_binary_links_no_gui_library() {
    let out = match Command::new("ldd")
        .arg(env!("CARGO_BIN_EXE_kodare-task"))
        .output()
    {
        Ok(o) if o.status.success() => o,
        // No ldd (a static or foreign build host): the dependency tree check above still holds.
        _ => return,
    };
    let libs = String::from_utf8_lossy(&out.stdout);
    for lib in [
        "libgtk",
        "libgdk",
        "libwebkit2gtk",
        "libjavascriptcore",
        "libsoup",
        "libdbus",
    ] {
        assert!(!libs.contains(lib), "kodare-task links {lib}:\n{libs}");
    }
}

#[test]
fn the_check_recognises_the_crates() {
    for name in [
        "tauri-plugin-single-instance",
        "zbus",
        "zbus_names",
        "gtk",
        "wry",
    ] {
        assert!(forbidden(name), "{name}");
    }
    for name in ["kodare-core", "serde", "uuid", "taoist"] {
        assert!(!forbidden(name), "{name}");
    }
}
