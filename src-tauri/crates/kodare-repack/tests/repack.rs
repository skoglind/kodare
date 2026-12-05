// TASK-000125: the packages' desktop entry renamed after the Tauri bundler wrote them. The packages here are built the
// way the bundler builds them (tauri-bundler 2.x: rpm's PackageBuilder with files at paths; a .deb of debian-binary,
// control.tar.gz with control and md5sums, data.tar.gz of the data folder), then renamed and read back.

use std::io::{Cursor, Read};

use kodare_repack::{rename_in_deb, rename_in_file, rename_in_rpm, summarize_rpm};
use rpm::{Dependency, FileOptions, Package, PackageBuilder};

const OLD: &str = "/usr/share/applications/Kodare.desktop";
const NEW: &str = "/usr/share/applications/app.kodare.Kodare.desktop";
const ENTRY: &[u8] = b"[Desktop Entry]\nName=Kodare\nExec=kodare %F\n";

fn bundler_rpm(with_script: bool) -> Package {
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
    if with_script {
        b.post_install_script("true");
    }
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
    .unwrap();
    b.build().unwrap()
}

#[test]
fn rpm_renames_the_entry_and_keeps_everything_else() {
    let original = bundler_rpm(false);
    let renamed = rename_in_rpm(&original, OLD, NEW).unwrap();
    let before = summarize_rpm(&original).unwrap();
    let after = summarize_rpm(&renamed).unwrap();

    let paths: Vec<&str> = after.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "/usr/bin/kodare",
            NEW,
            "/usr/share/icons/hicolor/128x128/apps/kodare.png"
        ]
    );
    let entry = after.files.iter().find(|f| f.path == NEW).unwrap();
    assert_eq!(entry.content, ENTRY);
    assert_eq!(entry.permissions, 0o644);
    assert_eq!(
        (entry.user.as_str(), entry.group.as_str()),
        ("root", "root")
    );
    let binary = after
        .files
        .iter()
        .find(|f| f.path == "/usr/bin/kodare")
        .unwrap();
    assert_eq!(binary.permissions, 0o755);

    assert_eq!(after.nevra, before.nevra);
    assert_eq!(after.description, before.description);
    assert_eq!(after.build_time, before.build_time);
    assert_eq!(after.compression, before.compression);
    // The same dependencies: the bundler's three, the automatic rpmlib() ones and the package's own provides, once.
    assert_eq!(after.requires, before.requires);
    assert_eq!(after.provides, before.provides);
    assert!(after.requires.iter().any(|r| r.starts_with("curl ")));
    assert_eq!(
        after
            .provides
            .iter()
            .filter(|p| p.starts_with("kodare "))
            .count(),
        1
    );

    // It is a package rpm can read (header and payload digests are new and match).
    let mut bytes = Vec::new();
    renamed.write(&mut bytes).unwrap();
    let back = Package::parse(&mut Cursor::new(bytes)).unwrap();
    back.verify_digests().unwrap();
}

#[test]
fn rpm_refuses_what_it_would_not_rebuild_faithfully() {
    let original = bundler_rpm(false);
    assert!(
        rename_in_rpm(&original, "/usr/share/applications/nope.desktop", NEW)
            .unwrap_err()
            .contains("no /usr/share/applications/nope.desktop")
    );
    assert!(rename_in_rpm(&original, OLD, "/usr/bin/kodare")
        .unwrap_err()
        .contains("already has"));
    assert!(rename_in_rpm(&original, OLD, "relative/path")
        .unwrap_err()
        .contains("not an absolute path"));
    assert!(rename_in_rpm(&original, OLD, "/usr/../etc/x")
        .unwrap_err()
        .contains("not a plain path"));
    assert!(rename_in_rpm(&bundler_rpm(true), OLD, NEW)
        .unwrap_err()
        .contains("scriptlet"));
}

/// A tar entry: its path, and a file's content and mode (None: a folder).
type TarEntry<'a> = (&'a str, Option<(&'a [u8], u32)>);

/// A tar.gz as the bundler writes one: GNU headers, paths relative without "./", folders first.
fn tar_gz(entries: &[TarEntry]) -> Vec<u8> {
    let mut b = tar::Builder::new(flate2::write::GzEncoder::new(
        Vec::new(),
        flate2::Compression::default(),
    ));
    for (path, file) in entries {
        let mut h = tar::Header::new_gnu();
        h.set_mtime(1_700_000_000);
        match file {
            None => {
                h.set_entry_type(tar::EntryType::Directory);
                h.set_mode(0o755);
                h.set_size(0);
                b.append_data(&mut h, path, std::io::empty()).unwrap();
            }
            Some((content, mode)) => {
                h.set_mode(*mode);
                h.set_size(content.len() as u64);
                b.append_data(&mut h, path, *content).unwrap();
            }
        }
    }
    b.into_inner().unwrap().finish().unwrap()
}

fn bundler_deb() -> Vec<u8> {
    let control = b"Package: kodare\nVersion: 26.4.1000\nArchitecture: arm64\n";
    let md5sums = b"0123456789abcdef0123456789abcdef  usr/bin/kodare\n\
fedcba9876543210fedcba9876543210  usr/share/applications/Kodare.desktop\n";
    let control_tar = tar_gz(&[
        ("control", Some((control, 0o644))),
        ("md5sums", Some((md5sums, 0o644))),
    ]);
    let data_tar = tar_gz(&[
        ("usr", None),
        ("usr/bin", None),
        ("usr/bin/kodare", Some((b"\x7fELF kodare", 0o755))),
        ("usr/share", None),
        ("usr/share/applications", None),
        (
            "usr/share/applications/Kodare.desktop",
            Some((ENTRY, 0o644)),
        ),
    ]);
    let mut ar = ar::Builder::new(Vec::new());
    for (name, body) in [
        ("debian-binary", b"2.0\n".to_vec()),
        ("control.tar.gz", control_tar),
        ("data.tar.gz", data_tar),
    ] {
        ar.append(
            &ar::Header::new(name.into(), body.len() as u64),
            body.as_slice(),
        )
        .unwrap();
    }
    ar.into_inner().unwrap()
}

/// The members of a .deb, and the entries of a tar.gz member: (path, mode, content).
fn members(deb: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut a = ar::Archive::new(deb);
    let mut out = Vec::new();
    while let Some(e) = a.next_entry() {
        let mut e = e.unwrap();
        let name = String::from_utf8(e.header().identifier().to_vec()).unwrap();
        let mut body = Vec::new();
        e.read_to_end(&mut body).unwrap();
        out.push((name, body));
    }
    out
}

fn entries(tar_gz: &[u8]) -> Vec<(String, u32, Vec<u8>)> {
    let mut a = tar::Archive::new(flate2::read::GzDecoder::new(tar_gz));
    a.entries()
        .unwrap()
        .map(|e| {
            let mut e = e.unwrap();
            let path = e.path().unwrap().to_string_lossy().into_owned();
            let mode = e.header().mode().unwrap();
            let mut body = Vec::new();
            e.read_to_end(&mut body).unwrap();
            (path, mode, body)
        })
        .collect()
}

#[test]
fn deb_renames_the_entry_and_its_md5sums_line() {
    let deb = rename_in_deb(&bundler_deb(), OLD, NEW).unwrap();
    let m = members(&deb);
    let names: Vec<&str> = m.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, ["debian-binary", "control.tar.gz", "data.tar.gz"]);
    assert_eq!(m[0].1, b"2.0\n");

    let data = entries(&m[2].1);
    let paths: Vec<&str> = data.iter().map(|(p, _, _)| p.as_str()).collect();
    assert_eq!(
        paths,
        [
            "usr",
            "usr/bin",
            "usr/bin/kodare",
            "usr/share",
            "usr/share/applications",
            "usr/share/applications/app.kodare.Kodare.desktop"
        ]
    );
    assert_eq!(data[5].1, 0o644);
    assert_eq!(data[5].2, ENTRY);
    assert_eq!(data[2].1, 0o755);

    let control = entries(&m[1].1);
    assert_eq!(control[0].0, "control");
    assert_eq!(
        String::from_utf8(control[1].2.clone()).unwrap(),
        "0123456789abcdef0123456789abcdef  usr/bin/kodare\n\
fedcba9876543210fedcba9876543210  usr/share/applications/app.kodare.Kodare.desktop\n"
    );
}

#[test]
fn deb_refuses_a_missing_file_or_a_clash() {
    assert!(
        rename_in_deb(&bundler_deb(), "/usr/share/applications/nope.desktop", NEW)
            .unwrap_err()
            .contains("md5sums does not list")
    );
    assert!(rename_in_deb(&bundler_deb(), OLD, "/usr/bin/kodare")
        .unwrap_err()
        .contains("already lists"));
}

#[test]
fn a_file_is_replaced_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let deb = dir.path().join("kodare.deb");
    std::fs::write(&deb, bundler_deb()).unwrap();
    rename_in_file(&deb, OLD, NEW).unwrap();
    let m = members(&std::fs::read(&deb).unwrap());
    assert!(entries(&m[2].1)
        .iter()
        .any(|(p, _, _)| p.ends_with("app.kodare.Kodare.desktop")));
    // A second run finds no old entry and leaves the file as it is.
    let bytes = std::fs::read(&deb).unwrap();
    assert!(rename_in_file(&deb, OLD, NEW).is_err());
    assert_eq!(std::fs::read(&deb).unwrap(), bytes);

    let rpm = dir.path().join("kodare.rpm");
    let mut bytes = Vec::new();
    bundler_rpm(false).write(&mut bytes).unwrap();
    std::fs::write(&rpm, bytes).unwrap();
    rename_in_file(&rpm, OLD, NEW).unwrap();
    let back = Package::open(&rpm).unwrap();
    assert!(back
        .metadata
        .get_file_paths()
        .unwrap()
        .iter()
        .any(|p| p.to_str() == Some(NEW)));
    assert_eq!(
        std::fs::read_dir(dir.path()).unwrap().count(),
        2,
        "no temporary file left"
    );
    assert!(rename_in_file(&dir.path().join("x.zip"), OLD, NEW).is_err());
}
