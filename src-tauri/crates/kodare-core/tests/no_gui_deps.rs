//! The core links no GUI (T-DEC-01, J7, C6): `kodare-core`'s normal dependency tree holds no Tauri, GTK, WebKit, wry
//! or tao crate, so the `kodare-decision` binary that links only this crate starts without them. Checked with the
//! `cargo tree` of the cargo that runs the test (D-167: no extra tool).

use std::process::Command;

/// Crate names (or name prefixes) that must not appear: the GUI stack and what pulls it in.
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
];

fn forbidden(name: &str) -> bool {
    FORBIDDEN.iter().any(|f| {
        name == *f || name.starts_with(&format!("{f}-")) || name.starts_with(&format!("{f}_"))
    })
}

#[test]
fn the_core_has_no_gui_dependency() {
    let manifest = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml");
    let out = Command::new(env!("CARGO"))
        .args([
            "tree",
            "--locked",
            "--manifest-path",
            manifest,
            "-p",
            "kodare-core",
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
    assert!(
        names.first() == Some(&"kodare-core"),
        "unexpected cargo tree output:\n{tree}"
    );
    let bad: Vec<&str> = names.iter().copied().filter(|n| forbidden(n)).collect();
    assert!(
        bad.is_empty(),
        "kodare-core must not depend on a GUI crate (T-DEC-01): {bad:?}\n{tree}"
    );
}

#[test]
fn the_check_recognises_gui_crates() {
    for name in [
        "tauri",
        "tauri-runtime-wry",
        "gtk",
        "gdk-sys",
        "webkit2gtk",
        "wry",
        "tao",
        "glib-sys",
    ] {
        assert!(forbidden(name), "{name}");
    }
    for name in ["serde", "uuid", "globset", "libc", "taoist", "url"] {
        assert!(!forbidden(name), "{name}");
    }
}
