//! The path guard, listing and reading on temporary trees.

use kodare_core::platform::os::symlink;
#[cfg(unix)]
use std::ffi::OsStr;
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::fs::exclude::Exclude;
use kodare_lib::fs::guard::resolve_in_root;
use kodare_lib::fs::list::list_dir;
use kodare_lib::fs::read::{read_file, read_image, stat, FileContent};
use kodare_lib::fs::relpath;

const MIB: u64 = 1024 * 1024;

/// `<tmp>/proj` (the root, canonical) next to `<tmp>/proj2` and `<tmp>/outside` (not inside the root).
struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    base: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    std::fs::create_dir_all(root.join("sub/deep")).unwrap();
    std::fs::write(root.join("a.txt"), "a\n").unwrap();
    std::fs::write(root.join("sub/b.txt"), "b\n").unwrap();
    std::fs::create_dir_all(base.join("outside/dir")).unwrap();
    std::fs::write(base.join("outside/secret"), "secret\n").unwrap();
    std::fs::write(base.join("outside/dir/passwd"), "x\n").unwrap();
    std::fs::create_dir_all(base.join("proj2")).unwrap();
    std::fs::write(base.join("proj2/x"), "x\n").unwrap();
    Tree {
        _tmp: tmp,
        root,
        base,
    }
}

fn kind(r: Result<impl std::fmt::Debug, AppError>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.kind(),
    }
}

fn no_exclude() -> Exclude {
    Exclude::new::<&str>(&[])
}

#[test]
fn traversal_table() {
    let t = tree();
    let cases: &[(&str, &str)] = &[
        ("", "ok"),
        (".", "ok"),
        ("a.txt", "ok"),
        ("sub/b.txt", "ok"),
        ("sub/../a.txt", "ok"),
        ("./sub/./deep", "ok"),
        ("..", "OutsideRoot"),
        ("../x", "OutsideRoot"),
        ("a/../../x", "OutsideRoot"),
        ("sub/../../proj/a.txt", "OutsideRoot"),
        ("../outside/secret", "OutsideRoot"),
        ("missing/../../x", "OutsideRoot"),
        ("/etc/passwd", "OutsideRoot"),
        ("/", "OutsideRoot"),
        ("missing.txt", "NotFound"),
        ("a.txt/below", "NotFound"),
    ];
    for (rel, want) in cases {
        assert_eq!(
            kind(resolve_in_root(&t.root, Path::new(rel))),
            *want,
            "path {rel:?}"
        );
    }
    assert_eq!(
        resolve_in_root(&t.root, Path::new("sub/../a.txt")).unwrap(),
        t.root.join("a.txt")
    );
}

// Also paths beneath a linked directory, and a sibling with a common prefix.
#[test]
fn links_out_of_the_root_are_rejected() {
    let t = tree();
    symlink(t.base.join("outside/secret"), t.root.join("file-out")).unwrap();
    symlink(t.base.join("outside/dir"), t.root.join("dir-out")).unwrap();
    symlink(t.base.join("proj2"), t.root.join("sibling")).unwrap();
    symlink(t.base.join("outside/missing"), t.root.join("dangling-out")).unwrap();
    for rel in [
        "file-out",
        "dir-out",
        "dir-out/passwd",
        "dir-out/missing",
        "sibling/x",
        "dangling-out",
    ] {
        assert_eq!(
            kind(resolve_in_root(&t.root, Path::new(rel))),
            "OutsideRoot",
            "{rel}"
        );
    }
    // Dangling links: a chain that leads out, a relative one, and a missing child of a linked outside directory say
    // OutsideRoot; a dangling link inside the root is just missing.
    symlink("dangling-out", t.root.join("chain")).unwrap();
    symlink("../outside/none", t.root.join("rel-out")).unwrap();
    symlink("sub/none", t.root.join("dangling-in")).unwrap();
    for (rel, want) in [
        ("chain", "OutsideRoot"),
        ("rel-out", "OutsideRoot"),
        ("chain/below", "OutsideRoot"),
        ("dangling-in", "NotFound"),
        ("sub/none/below", "NotFound"),
    ] {
        assert_eq!(
            kind(resolve_in_root(&t.root, Path::new(rel))),
            want,
            "{rel}"
        );
    }
    // `..` after a link is resolved as the kernel does, not lexically (`dir-out/..` is outside/). Windows itself reads
    // `..` lexically, before any link is followed: there the path names `<root>/secret`, which does not exist.
    let after_link = if cfg!(windows) {
        "NotFound"
    } else {
        "OutsideRoot"
    };
    assert_eq!(
        kind(resolve_in_root(&t.root, Path::new("dir-out/../secret"))),
        after_link
    );
    assert_eq!(
        kind(read_file(&t.root, Path::new("dir-out/../secret"))),
        after_link
    );
    // Every entry point refuses outside paths.
    for rel in ["file-out", "dir-out/passwd"] {
        let rel = Path::new(rel);
        assert_eq!(kind(stat(&t.root, rel)), "OutsideRoot");
        assert_eq!(kind(read_file(&t.root, rel)), "OutsideRoot");
    }
    symlink(t.base.join("outside/secret"), t.root.join("pic.png")).unwrap();
    let image = read_image(&t.root, Path::new("pic.png"));
    assert_eq!(kind(image), "OutsideRoot");
    let listed = list_dir(&t.root, Path::new("dir-out"), &no_exclude());
    assert_eq!(kind(listed), "OutsideRoot");
}

#[test]
fn wire_paths_round_trip_and_reject_malformed_input() {
    for p in ["", "a/b.txt", "å ä/ö.md"] {
        assert_eq!(relpath::encode(Path::new(p)), p);
        assert_eq!(relpath::decode(p).unwrap(), PathBuf::from(p));
    }
    #[cfg(unix)]
    {
        let raw = Path::new(OsStr::from_bytes(b"x/\xff\xfe/y"));
        // Per component: a directory's wire path stays a prefix of its children's.
        assert_eq!(relpath::encode(raw), "x/\0fffe/y");
        assert_eq!(relpath::decode("x/\0fffe/y").unwrap(), raw);
        let dir = relpath::encode(Path::new(OsStr::from_bytes(b"\xff")));
        assert_eq!(
            relpath::decode(&format!("{dir}/new.md"))
                .unwrap()
                .as_os_str()
                .as_bytes(),
            b"\xff/new.md"
        );
    }
    // Windows: a name that is not Unicode has an unpaired surrogate; it travels as its UTF-16 units, little-endian.
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        let lone = std::ffi::OsString::from_wide(&[u16::from(b'x'), 0xD800]);
        let raw = Path::new("x").join(&lone).join("y");
        assert_eq!(relpath::encode(&raw), "x/\u{0}780000d8/y");
        assert_eq!(relpath::decode("x/\u{0}780000d8/y").unwrap(), raw);
    }
    // Only the canonical lower-case form decodes, so each name has one key.
    for bad in [
        "a\0b",
        "\0",
        "\0f",
        "\0zz",
        "\x0000",
        "\0e",
        "\0FF",
        "\0+f",
        "\u{0}2f",
        "a/\0/b",
        // The hex form only for names that are not UTF-8: not `..`, `.` or plain text.
        "\u{0}2e2e",
        "x/\u{0}2e",
        "\u{0}6869",
    ] {
        assert_eq!(kind(relpath::decode(bad)), "Invalid", "{bad:?}");
    }
}

// Read-only, ending on a whole line; only the head is read.
#[test]
fn a_huge_text_file_opens_by_its_head() {
    let t = tree();
    let line = "2026-11-30T12:00:00Z INFO a line of the log\n";
    let head_lines = (5 * MIB) as usize / line.len() + 10;
    let log = std::fs::File::create(t.root.join("huge.log")).unwrap();
    use std::io::Write;
    let mut w = std::io::BufWriter::new(&log);
    for _ in 0..head_lines {
        w.write_all(line.as_bytes()).unwrap();
    }
    drop(w);
    log.set_len(50 * MIB + 1024).unwrap(); // the rest sparse: zeros nobody reads
    match read_file(&t.root, Path::new("huge.log")).unwrap() {
        FileContent::Text {
            text,
            editable,
            baseline,
            truncated,
            encoding,
            ..
        } => {
            assert!(!editable);
            assert_eq!(truncated, Some(50 * MIB + 1024));
            assert_eq!(encoding, None);
            assert!(text.len() as u64 <= 5 * MIB);
            assert!(text.len() as u64 > 5 * MIB - line.len() as u64);
            assert!(text.ends_with('\n') && text.len() % line.len() == 0);
            assert_eq!(baseline.size, text.len() as u64);
        }
        other => panic!("{other:?}"),
    }
}

// One that opened the pipe would hang here.
#[test]
fn fifos_and_directories_are_refused() {
    let t = tree();
    // Windows has none in the file system.
    #[cfg(unix)]
    kodare_testkit::fifo(&t.root.join("pipe"));
    #[cfg(unix)]
    assert_eq!(kind(read_file(&t.root, Path::new("pipe"))), "Invalid");
    assert_eq!(kind(read_file(&t.root, Path::new("sub"))), "Invalid");
}

// The root directory replaced by a link after the project was opened: nothing beneath the link is
// reachable.
#[test]
fn a_root_swapped_for_a_link_is_outside() {
    let t = tree();
    std::fs::rename(&t.root, t.base.join("moved")).unwrap();
    symlink(t.base.join("outside"), &t.root).unwrap();
    for rel in ["", "secret", "dir/passwd"] {
        assert_eq!(
            kind(resolve_in_root(&t.root, Path::new(rel))),
            "OutsideRoot",
            "{rel:?}"
        );
    }
    assert_eq!(kind(read_file(&t.root, Path::new("secret"))), "OutsideRoot");
    assert_eq!(
        kind(list_dir(&t.root, Path::new(""), &no_exclude())),
        "OutsideRoot"
    );
}

// Decoded, read-only with its encoding named; what is not text stays binary.
#[test]
fn the_encoding_of_text_that_is_not_utf8() {
    use kodare_lib::fs::read::{decode_other, Bounded, Encoding};
    let decoded = |bytes: &[u8]| match decode_other(bytes.to_vec()) {
        Bounded::Decoded {
            text,
            encoding,
            bytes: kept,
        } => {
            assert_eq!(kept, bytes, "the file's bytes are kept for the baseline");
            Some((text, encoding))
        }
        Bounded::Binary => None,
        other => panic!("{other:?}"),
    };
    let utf16 = |text: &str, big_endian: bool| -> Vec<u8> {
        let mut bytes = if big_endian {
            vec![0xFE, 0xFF]
        } else {
            vec![0xFF, 0xFE]
        };
        for unit in text.encode_utf16() {
            bytes.extend(if big_endian {
                unit.to_be_bytes()
            } else {
                unit.to_le_bytes()
            });
        }
        bytes
    };
    // UTF-16 by its byte-order mark, both orders, the mark not part of the text; a surrogate pair is one character.
    assert_eq!(
        decoded(&utf16("Grüße 🎉\r\n", false)),
        Some(("Grüße 🎉\r\n".into(), Encoding::Utf16Le))
    );
    assert_eq!(
        decoded(&utf16("häst\n", true)),
        Some(("häst\n".into(), Encoding::Utf16Be))
    );
    // An unpaired surrogate, or a control character in it, is no text.
    assert_eq!(decoded(&[0xFF, 0xFE, 0x00, 0xD8, b'a', 0]), None);
    assert_eq!(decoded(&utf16("a\u{1}b", false)), None);
    // A single-byte file: Windows-1252 (ISO-8859-1's letters, and its signs at 0x80..=0x9F).
    assert_eq!(
        decoded(b"r\xe4ksm\xf6rg\xe5s \x80 \x93quoted\x94\t\r\n"),
        Some((
            "räksmörgås € \u{201C}quoted\u{201D}\t\r\n".into(),
            Encoding::Windows1252
        ))
    );
    assert_eq!(decoded(b"caf\xe9 \0 late"), None);

    // Documents: read-only, the baseline of the file's bytes; search finds the decoded text.
    let t = tree();
    let latin1 = b"caf\xe9 au lait\n";
    std::fs::write(t.root.join("latin1.txt"), latin1).unwrap();
    match read_file(&t.root, Path::new("latin1.txt")).unwrap() {
        FileContent::Text {
            text,
            editable,
            baseline,
            encoding,
            ..
        } => {
            assert_eq!(text, "café au lait\n");
            assert!(!editable);
            assert_eq!(encoding, Some(Encoding::Windows1252));
            assert_eq!(baseline.size, latin1.len() as u64);
        }
        other => panic!("{other:?}"),
    }
}
