//! The packages here are built the way the bundler (tauri-bundler 2.x) builds them.

use std::io::Cursor;

use kodare_repack::{rename_in_rpm, summarize_rpm};
use rpm::{Dependency, FileOptions, Package, PackageBuilder};

const OLD: &str = "/usr/share/applications/Kodare.desktop";
const NEW: &str = "/usr/share/applications/app.kodare.Kodare.desktop";
const PLUGIN: &str = "/usr/lib/Kodare/gstreamer-1.0/libgsttauriasset.so";
const ENTRY: &[u8] = b"[Desktop Entry]\nName=Kodare\nExec=kodare %F\n";

fn bundler_rpm() -> Package {
    let mut b = PackageBuilder::new(
        "kodare",
        "26.4.1000",
        "MIT with Commons Clause",
        "aarch64",
        "Terminal-centric engineering workspace",
    );
    b.release("1")
        .description("Kodare is a project-based workspace around Claude Code.")
        .requires(Dependency::any("curl"))
        .requires(Dependency::any("libdbus-1.so.3()(64bit)"))
        .requires(Dependency::any("libc.so.6(GLIBC_2.34)(64bit)"));
    b.with_file_contents(
        b"\x7fELF kodare".to_vec(),
        FileOptions::new("/usr/bin/kodare").permissions(0o755),
    )
    .unwrap()
    .with_file_contents(ENTRY.to_vec(), FileOptions::new(OLD).permissions(0o644))
    .unwrap()
    .with_file_contents(
        b"PNG".to_vec(),
        FileOptions::new("/usr/share/icons/hicolor/128x128/apps/kodare.png").permissions(0o644),
    )
    .unwrap()
    .with_dir_entry(FileOptions::dir("/usr/lib/Kodare").permissions(0o755))
    .unwrap()
    .with_dir_entry(FileOptions::dir("/usr/lib/Kodare/gstreamer-1.0").permissions(0o755))
    .unwrap()
    .with_file_contents(
        b"\x7fELF plugin".to_vec(),
        FileOptions::new(PLUGIN).permissions(0o755),
    )
    .unwrap();
    b.build().unwrap()
}

#[test]
fn rpm_renames_the_entry_leaves_the_plugin_out_and_keeps_the_rest() {
    let original = bundler_rpm();
    let renamed = rename_in_rpm(&original, OLD, NEW).unwrap();
    let before = summarize_rpm(&original).unwrap();
    let after = summarize_rpm(&renamed).unwrap();

    // The raw list: the summary itself leaves the plugin out.
    let mut paths = renamed.metadata.get_file_paths().unwrap();
    paths.sort();
    let paths: Vec<&str> = paths.iter().filter_map(|p| p.to_str()).collect();
    assert_eq!(
        paths,
        [
            "/usr/bin/kodare",
            NEW,
            "/usr/share/icons/hicolor/128x128/apps/kodare.png"
        ]
    );
    let file = |path: &str| after.files.iter().find(|f| f.path == path).unwrap();
    assert_eq!(file(NEW).content, ENTRY);
    assert_eq!(
        (file(NEW).permissions, file("/usr/bin/kodare").permissions),
        (0o644, 0o755)
    );
    assert_eq!((&*file(NEW).user, &*file(NEW).group), ("root", "root"));

    assert_eq!(after.nevra, before.nevra);
    assert_eq!(after.description, before.description);
    assert_eq!(after.build_time, before.build_time);
    assert_eq!(after.compression, before.compression);
    // The bundler's three, the automatic rpmlib() ones and the package's own provides, once.
    assert_eq!(after.requires, before.requires);
    assert_eq!(after.provides, before.provides);

    // It is a package rpm can read (header and payload digests are new and match).
    let mut bytes = Vec::new();
    renamed.write(&mut bytes).unwrap();
    let back = Package::parse(&mut Cursor::new(bytes)).unwrap();
    back.verify_digests().unwrap();
}
