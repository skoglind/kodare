//! Path guard, listing and reading on temporary trees (AC-M3-01, -02, -06, -07; D-026..D-028).

use kodare_core::platform::os::symlink;
#[cfg(unix)]
use std::ffi::OsStr;
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::fs::exclude::{check_pattern, Exclude};
use kodare_lib::fs::guard::{resolve_in_root, resolve_new, validate_name};
use kodare_lib::fs::list::{list_dir, DirEntry, EntryKind, MAX_DIR_ENTRIES};
use kodare_lib::fs::read::{
    cut_to_whole_lines, image_mime, read_file, read_file_as, read_image, stat, Encoding,
    FileContent, BINARY_SNIFF, EDITABLE_MAX, HEAD_MAX, IMAGE_MAX, READ_MAX,
};
use kodare_lib::fs::relpath;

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

fn names(entries: &[DirEntry]) -> Vec<&str> {
    entries.iter().map(|e| e.name.as_str()).collect()
}

// AC-M3-01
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

// AC-M3-01: links leading out, including paths beneath a linked directory and a sibling with a common prefix.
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
    assert_eq!(kind(stat(&t.root, Path::new("file-out"))), "OutsideRoot");
    assert_eq!(kind(stat(&t.root, Path::new("../outside"))), "OutsideRoot");
    std::fs::write(t.base.join("outside/pic.png"), "png").unwrap();
    symlink(t.base.join("outside/pic.png"), t.root.join("pic.png")).unwrap();
    assert_eq!(
        kind(read_image(&t.root, Path::new("pic.png"))),
        "OutsideRoot"
    );
    assert_eq!(
        kind(read_image(&t.root, Path::new("../outside/pic.png"))),
        "OutsideRoot"
    );
    // Reading goes through the same guard.
    assert_eq!(
        kind(read_file(&t.root, Path::new("dir-out/passwd"))),
        "OutsideRoot"
    );
    assert_eq!(
        kind(read_file(&t.root, Path::new("file-out"))),
        "OutsideRoot"
    );
    assert_eq!(
        kind(list_dir(&t.root, Path::new("dir-out"), &no_exclude(), true)),
        "OutsideRoot"
    );
}

// AC-M3-02
#[test]
fn links_inside_loops_and_missing_paths() {
    let t = tree();
    symlink("sub", t.root.join("to-sub")).unwrap();
    symlink("loop-b", t.root.join("loop-a")).unwrap();
    symlink("loop-a", t.root.join("loop-b")).unwrap();
    assert_eq!(
        resolve_in_root(&t.root, Path::new("to-sub/b.txt")).unwrap(),
        t.root.join("sub/b.txt")
    );
    let started = Instant::now();
    assert_eq!(
        kind(resolve_in_root(&t.root, Path::new("loop-a"))),
        "Invalid"
    );
    assert_eq!(kind(read_file(&t.root, Path::new("loop-a/x"))), "Invalid");
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(kind(read_file(&t.root, Path::new("nope.md"))), "NotFound");
    // A linked directory lists under the link's own path.
    let listing = list_dir(&t.root, Path::new("to-sub"), &no_exclude(), true).unwrap();
    let b = listing.entries.iter().find(|e| e.name == "b.txt").unwrap();
    assert_eq!(b.path, "to-sub/b.txt");
}

// AC-M3-02: a non-UTF-8 name is listed with a lossy name and opened through its wire path.
#[test]
#[cfg(unix)] // byte names (Windows' names are UTF-16: `wire_paths_round_trip_and_reject_malformed_input`)
fn non_utf8_names_are_listed_and_opened() {
    let t = tree();
    let raw = OsStr::from_bytes(b"caf\xe9.txt");
    match std::fs::write(t.root.join("sub").join(raw), "latin-1 name\n") {
        // APFS (macOS) refuses a name that is not UTF-8: there is none to list (TASK-000023).
        Err(e) if e.raw_os_error() == Some(libc::EILSEQ) => return,
        r => r.unwrap(),
    }
    let listing = list_dir(&t.root, Path::new("sub"), &no_exclude(), true).unwrap();
    let e = listing
        .entries
        .iter()
        .find(|e| e.name.starts_with("caf"))
        .unwrap();
    assert_eq!(e.name, "caf\u{fffd}.txt");
    assert!(e.path.starts_with("sub/\0"));
    let rel = relpath::decode(&e.path).unwrap();
    assert_eq!(rel.as_os_str().as_bytes(), b"sub/caf\xe9.txt");
    match read_file(&t.root, &rel).unwrap() {
        FileContent::Text { text, .. } => assert_eq!(text, "latin-1 name\n"),
        other => panic!("{other:?}"),
    }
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
        // Per component: a directory's wire path stays a prefix of its children's (F-T-M3-01-02).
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
        // The hex form only for names that are not UTF-8: not `..`, `.` or plain text (F-M3-S-05).
        "\u{0}2e2e",
        "x/\u{0}2e",
        "\u{0}6869",
    ] {
        assert_eq!(kind(relpath::decode(bad)), "Invalid", "{bad:?}");
    }
}

// AC-M3-03 (guard part, used by T-M3-02)
#[test]
fn new_names_are_validated_and_their_parent_guarded() {
    let t = tree();
    for bad in ["", ".", "..", "a/b", "a\0b"] {
        assert_eq!(kind(validate_name(bad)), "InvalidName", "{bad:?}");
    }
    assert_eq!(
        resolve_new(&t.root, Path::new("sub"), "new.md").unwrap(),
        t.root.join("sub/new.md")
    );
    assert_eq!(
        kind(resolve_new(&t.root, Path::new(".."), "x")),
        "OutsideRoot"
    );
    assert_eq!(
        kind(resolve_new(&t.root, Path::new("a.txt"), "x")),
        "NotADirectory"
    );
    assert_eq!(
        kind(resolve_new(&t.root, Path::new("sub"), "../x")),
        "InvalidName"
    );
}

// AC-M3-06
#[test]
fn listing_sorts_directories_first_case_insensitively_and_marks_links() {
    let t = tree();
    let r = &t.root;
    std::fs::create_dir(r.join("Zeta")).unwrap();
    std::fs::create_dir(r.join("alpha")).unwrap();
    std::fs::write(r.join("B.md"), "").unwrap();
    std::fs::write(r.join("c.md"), "").unwrap();
    symlink("sub", r.join("link-dir")).unwrap();
    symlink("a.txt", r.join("link-file")).unwrap();
    symlink(t.base.join("outside/dir"), r.join("out-dir")).unwrap();
    symlink("missing", r.join("dangling")).unwrap();
    symlink("../outside/none", r.join("dangling-out")).unwrap();
    let listing = list_dir(r, Path::new(""), &no_exclude(), false).unwrap();
    assert!(!listing.limited);
    assert_eq!(
        names(&listing.entries),
        [
            "alpha",
            "link-dir",
            "sub",
            "Zeta",
            "a.txt",
            "B.md",
            "c.md",
            "dangling",
            "dangling-out",
            "link-file",
            "out-dir"
        ]
    );
    let get = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap();
    let plain = get("sub");
    assert!(!plain.symlink && !plain.outside_root && !plain.broken);
    assert_eq!(plain.path, "sub");
    let link = get("link-dir");
    assert!(link.symlink && !link.outside_root);
    assert_eq!(link.kind, EntryKind::Dir);
    assert_eq!(get("link-file").kind, EntryKind::File);
    // Outside links: never resolved or stat'ed by listing (F-T-M3-01-04), dangling or not; same verdict as the guard.
    let out = get("out-dir");
    assert!(out.symlink && out.outside_root && !out.broken);
    assert_eq!(out.kind, EntryKind::Other);
    let dangling_out = get("dangling-out");
    assert!(dangling_out.outside_root && !dangling_out.broken);
    let dangling = get("dangling");
    assert!(dangling.symlink && dangling.broken && !dangling.outside_root);
    assert_eq!(dangling.kind, EntryKind::Other);
    // A file is not a directory; nested listings carry the full relative path.
    assert_eq!(
        kind(list_dir(r, Path::new("a.txt"), &no_exclude(), false)),
        "NotADirectory"
    );
    let sub = list_dir(r, Path::new("sub"), &no_exclude(), false).unwrap();
    assert_eq!(
        sub.entries
            .iter()
            .map(|e| e.path.as_str())
            .collect::<Vec<_>>(),
        ["sub/deep", "sub/b.txt"]
    );
}

// AC-M3-06
#[test]
fn excluded_entries_are_hidden_or_marked() {
    let t = tree();
    let r = &t.root;
    std::fs::create_dir_all(r.join("node_modules/pkg")).unwrap();
    std::fs::write(r.join("debug.log"), "").unwrap();
    let ex = Exclude::new(&["node_modules", "*.log"]);
    let hidden = list_dir(r, Path::new(""), &ex, false).unwrap();
    assert_eq!(names(&hidden.entries), ["sub", "a.txt"]);
    let shown = list_dir(r, Path::new(""), &ex, true).unwrap();
    assert_eq!(
        shown
            .entries
            .iter()
            .map(|e| (e.name.as_str(), e.excluded))
            .collect::<Vec<_>>(),
        [
            ("node_modules", true),
            ("sub", false),
            ("a.txt", false),
            ("debug.log", true)
        ]
    );
    // Inside an excluded directory everything is excluded.
    let inner = list_dir(r, Path::new("node_modules"), &ex, true).unwrap();
    assert!(inner.entries.iter().all(|e| e.excluded));
    assert!(list_dir(r, Path::new("node_modules"), &ex, false)
        .unwrap()
        .entries
        .is_empty());
    // No patterns: everything is shown and nothing is marked.
    let all = list_dir(r, Path::new(""), &no_exclude(), false).unwrap();
    assert_eq!(all.entries.len(), 4);
    assert!(all.entries.iter().all(|e| !e.excluded));
}

// D-027
#[test]
fn exclude_glob_semantics() {
    let ex = Exclude::new(&[
        "target",
        "*.snap",
        "docs/build",
        "/dist",
        "cache/",
        "src/**/gen",
    ]);
    let cases: &[(&str, bool, bool)] = &[
        ("target", true, true),
        ("crates/a/target", true, true),
        ("target/debug/x", false, true),
        ("a.snap", false, true),
        ("src/deep/a.snap", false, true),
        ("docs/build", true, true),
        ("x/docs/build", true, false),
        ("dist", true, true),
        ("pkg/dist", true, false),
        ("cache", true, true),
        ("cache", false, false),
        ("src/a/b/gen", true, true),
        ("src/gen", true, true),
        ("docs/buildx", true, false),
        ("targets", true, false),
    ];
    for (path, is_dir, want) in cases {
        assert_eq!(
            ex.is_excluded(Path::new(path), *is_dir),
            *want,
            "{path} (dir: {is_dir})"
        );
    }
    // `*` does not cross `/`.
    assert!(!Exclude::new(&["docs/*.md"]).is_excluded(Path::new("docs/a/b.md"), false));
    assert!(Exclude::new(&["docs/*.md"]).is_excluded(Path::new("docs/b.md"), false));
    assert!(check_pattern("src/[").is_err());
    assert!(check_pattern("**/*.md").is_ok());
    assert!(!Exclude::new(&["[", "  "]).is_excluded(Path::new("x"), false));
}

#[test]
fn a_huge_directory_is_capped_after_sorting() {
    let t = tree();
    let big = t.root.join("big");
    std::fs::create_dir(&big).unwrap();
    for i in 0..MAX_DIR_ENTRIES + 5 {
        std::fs::File::create(big.join(format!("f{i:05}"))).unwrap();
    }
    std::fs::create_dir(big.join("zz-dir")).unwrap();
    let listing = list_dir(&t.root, Path::new("big"), &no_exclude(), false).unwrap();
    assert!(listing.limited);
    assert_eq!(listing.entries.len(), MAX_DIR_ENTRIES);
    // Sorted before capping: the directory comes first, then the lowest names.
    assert_eq!(listing.entries[0].name, "zz-dir");
    assert_eq!(listing.entries[1].name, "f00000");
}

// AC-M3-07
#[test]
fn reading_text_with_a_baseline() {
    let t = tree();
    std::fs::write(t.root.join("hello.txt"), "hello\n").unwrap();
    match read_file(&t.root, Path::new("hello.txt")).unwrap() {
        FileContent::Text {
            text,
            editable,
            baseline,
            decision,
            read_only,
            encoding,
            truncated,
        } => {
            assert_eq!(decision, None);
            assert_eq!(encoding, None);
            assert_eq!(truncated, None);
            assert!(!read_only);
            assert_eq!(text, "hello\n");
            assert!(editable);
            assert_eq!(baseline.size, 6);
            assert_eq!(
                baseline.sha256,
                "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03"
            );
            let meta = std::fs::metadata(t.root.join("hello.txt")).unwrap();
            #[cfg(unix)]
            let ns = {
                use std::os::unix::fs::MetadataExt;
                i128::from(meta.mtime()) * 1_000_000_000 + i128::from(meta.mtime_nsec())
            };
            #[cfg(windows)]
            let ns = meta
                .modified()
                .unwrap()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos() as i128;
            assert_eq!(baseline.mtime_ns, ns.to_string());
        }
        other => panic!("{other:?}"),
    }
    let st = stat(&t.root, Path::new("hello.txt")).unwrap();
    assert_eq!((st.kind, st.size), (EntryKind::File, 6));
    assert_eq!(
        stat(&t.root, Path::new("sub")).unwrap().kind,
        EntryKind::Dir
    );
}

// AC-M3-07: size thresholds.
#[test]
fn size_thresholds() {
    let t = tree();
    let at_limit = vec![b'a'; EDITABLE_MAX as usize];
    std::fs::write(t.root.join("five.txt"), &at_limit).unwrap();
    let mut over = at_limit.clone();
    over.push(b'b');
    std::fs::write(t.root.join("six.txt"), &over).unwrap();
    // Over 50 MiB: zeros (sparse) are binary, whatever the size.
    let huge = std::fs::File::create(t.root.join("huge.bin")).unwrap();
    huge.set_len(50 * 1024 * 1024 + 1).unwrap();
    let editable = |rel: &str| match read_file(&t.root, Path::new(rel)).unwrap() {
        FileContent::Text { editable, .. } => editable,
        other => panic!("{rel}: {other:?}"),
    };
    assert!(editable("five.txt"));
    assert!(!editable("six.txt"));
    assert!(matches!(
        read_file(&t.root, Path::new("huge.bin")).unwrap(),
        FileContent::Binary { size } if size == 50 * 1024 * 1024 + 1
    ));
}

// T-INV-71 (STAB-20, D-277): text over 50 MiB opens by its head, read-only, ending on a whole line; only the head is
// read (a sparse tail of zeros after it is never looked at).
#[test]
fn a_huge_text_file_opens_by_its_head() {
    let t = tree();
    let line = "2026-11-30T12:00:00Z INFO a line of the log\n";
    let head_lines = HEAD_MAX as usize / line.len() + 10;
    let log = std::fs::File::create(t.root.join("huge.log")).unwrap();
    use std::io::Write;
    let mut w = std::io::BufWriter::new(&log);
    for _ in 0..head_lines {
        w.write_all(line.as_bytes()).unwrap();
    }
    drop(w);
    log.set_len(READ_MAX + 1024).unwrap(); // the rest sparse: zeros nobody reads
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
            assert_eq!(truncated, Some(READ_MAX + 1024));
            assert_eq!(encoding, None);
            assert!(text.len() as u64 <= HEAD_MAX);
            assert!(text.len() as u64 > HEAD_MAX - line.len() as u64);
            assert!(text.ends_with('\n') && text.len() % line.len() == 0);
            assert_eq!(baseline.size, text.len() as u64);
        }
        other => panic!("{other:?}"),
    }
    // Latin-1 over the limit: decoded and named, still only the head.
    let latin = std::fs::File::create(t.root.join("latin.txt")).unwrap();
    let mut w = std::io::BufWriter::new(&latin);
    for _ in 0..HEAD_MAX / 8 + 10 {
        w.write_all(b"caf\xe9 ok\n").unwrap();
    }
    drop(w);
    latin.set_len(READ_MAX + 1).unwrap();
    match read_file(&t.root, Path::new("latin.txt")).unwrap() {
        FileContent::Text {
            text,
            encoding,
            truncated,
            ..
        } => {
            assert_eq!(encoding, Some(Encoding::Windows1252));
            assert_eq!(truncated, Some(READ_MAX + 1));
            assert!(text.starts_with("café ok\n") && text.ends_with("ok\n"));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_head_is_cut_on_a_whole_line_or_a_whole_character() {
    let cut = |b: &[u8]| {
        let mut v = b.to_vec();
        cut_to_whole_lines(&mut v);
        v
    };
    // After the last line break in the second half.
    assert_eq!(cut(b"aaaa\nbbbb\ncc"), b"aaaa\nbbbb\n");
    // No line break late enough: the text is kept, but a character cut in two is dropped.
    assert_eq!(cut(b"a\nbbbbbbbbbb"), b"a\nbbbbbbbbbb");
    assert_eq!(cut("abcdé".as_bytes()), "abcdé".as_bytes());
    assert_eq!(cut(&"abcd€".as_bytes()[..6]), b"abcd");
    assert_eq!(cut(&"abcd😀".as_bytes()[..7]), b"abcd");
    // Invalid bytes are no character to keep whole: left for the decoding.
    assert_eq!(cut(b"abcd\xff"), b"abcd\xff");
    // UTF-16 by its units: after the last line feed, else an odd byte or a lone high surrogate is dropped.
    let le = |s: &str| {
        let mut v = vec![0xFF, 0xFE];
        v.extend(s.encode_utf16().flat_map(u16::to_le_bytes));
        v
    };
    assert_eq!(cut(&le("ab\ncd\nef")), le("ab\ncd\n"));
    let mut odd = le("abcdefgh");
    odd.push(b'x');
    assert_eq!(cut(&odd), le("abcdefgh"));
    let emoji = le("abcdefgh😀");
    assert_eq!(cut(&emoji[..emoji.len() - 2]), le("abcdefgh"));
}

// AC-M3-07: binary and images.
#[test]
fn binary_and_images() {
    let t = tree();
    let r = &t.root;
    let mut late_nul = vec![b'a'; 9000];
    late_nul[8500] = 0;
    // Not `nul.bin`: Windows reads that name as its NUL device.
    std::fs::write(r.join("zero.bin"), b"ab\0cd").unwrap();
    std::fs::write(r.join("late-nul.txt"), &late_nul).unwrap();
    std::fs::write(r.join("latin1.txt"), b"caf\xe9\n").unwrap();
    std::fs::write(r.join("pic.PNG"), b"\x89PNG not really").unwrap();
    std::fs::write(r.join("icon.svg"), "<svg/>").unwrap();
    std::fs::write(r.join("empty.txt"), "").unwrap();
    let k = |rel: &str| match read_file(r, Path::new(rel)).unwrap() {
        FileContent::Text { .. } => "text",
        FileContent::Binary { .. } => "binary",
        FileContent::Image { .. } => "image",
        FileContent::TooLarge { .. } => "tooLarge",
    };
    assert_eq!(k("zero.bin"), "binary");
    // A NUL after the first 8 KiB is no binary marker, but it is not text either: NUL is valid UTF-8, so it stays text.
    assert_eq!(k("late-nul.txt"), "text");
    // Text in another encoding is text, read-only (T-INV-63; `the_encoding_of_text_that_is_not_utf8`).
    assert_eq!(k("latin1.txt"), "text");
    assert_eq!(k("pic.PNG"), "image");
    assert_eq!(k("empty.txt"), "text");
    match read_file(r, Path::new("icon.svg")).unwrap() {
        FileContent::Image { mime, size } => {
            assert_eq!((mime.as_str(), size), ("image/svg+xml", 6))
        }
        other => panic!("{other:?}"),
    }
    for (ext, mime) in [
        ("a.png", "image/png"),
        ("a.jpg", "image/jpeg"),
        ("a.JPEG", "image/jpeg"),
        ("a.gif", "image/gif"),
        ("a.webp", "image/webp"),
        ("a.bmp", "image/bmp"),
        ("a.ico", "image/x-icon"),
        // REQ-DOC-23: PDFs are read as bytes too (T-M4-14).
        ("doc.PDF", "application/pdf"),
    ] {
        assert_eq!(image_mime(Path::new(ext)), Some(mime));
    }
    assert_eq!(image_mime(Path::new("a.tiff")), None);
    assert_eq!(
        read_image(r, Path::new("pic.PNG")).unwrap(),
        b"\x89PNG not really"
    );
    assert_eq!(kind(read_image(r, Path::new("a.txt"))), "Invalid");
}

// REQ-DOC-13: special files are refused without blocking.
#[test]
fn fifos_and_directories_are_refused_without_hanging() {
    let t = tree();
    // A FIFO (Unix; Windows has none in the file system).
    #[cfg(unix)]
    {
        let fifo = t.root.join("pipe");
        let c = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
        // SAFETY: mkfifo with a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
    }
    let started = Instant::now();
    #[cfg(unix)]
    assert_eq!(kind(read_file(&t.root, Path::new("pipe"))), "Invalid");
    assert_eq!(kind(read_file(&t.root, Path::new("sub"))), "Invalid");
    assert!(started.elapsed() < Duration::from_secs(2));
    #[cfg(unix)]
    {
        let listing = list_dir(&t.root, Path::new(""), &no_exclude(), false).unwrap();
        let pipe = listing.entries.iter().find(|e| e.name == "pipe").unwrap();
        assert_eq!(pipe.kind, EntryKind::Other);
    }
}

// The root directory replaced by a link after the project was opened: nothing beneath the link is reachable.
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
        kind(list_dir(&t.root, Path::new(""), &no_exclude(), true)),
        "OutsideRoot"
    );
}

// F-T-M3-01-03: a request with `.` or `..` lists under the canonical path, so keys and exclude marks are plain.
#[test]
fn listing_a_non_plain_path_uses_the_canonical_location() {
    let t = tree();
    std::fs::create_dir_all(t.root.join("docs/build")).unwrap();
    let ex = Exclude::new(&["docs/build"]);
    for rel in ["sub/../docs", "./docs", "docs/."] {
        let listing = list_dir(&t.root, Path::new(rel), &ex, true).unwrap();
        let build = &listing.entries[0];
        assert_eq!(
            (build.path.as_str(), build.excluded),
            ("docs/build", true),
            "{rel}"
        );
    }
    let root_listing = list_dir(&t.root, Path::new("sub/.."), &ex, true).unwrap();
    assert!(root_listing.entries.iter().any(|e| e.path == "sub"));
}

// AC-M3-07 boundaries: exactly 50 MiB is still text (read-only); the binary sniff covers exactly 8 KiB; invalid UTF-8
// late in the file is text in another encoding (T-INV-63); an image above the image limit is `tooLarge`.
#[test]
fn boundaries() {
    let t = tree();
    let r = &t.root;
    std::fs::write(r.join("fifty.txt"), vec![b'a'; READ_MAX as usize]).unwrap();
    match read_file(r, Path::new("fifty.txt")).unwrap() {
        FileContent::Text { editable, text, .. } => {
            assert!(!editable);
            assert_eq!(text.len() as u64, READ_MAX);
        }
        other => panic!("{other:?}"),
    }
    let mut last_sniffed = vec![b'a'; 9000];
    last_sniffed[BINARY_SNIFF - 1] = 0;
    std::fs::write(r.join("nul-8191.txt"), &last_sniffed).unwrap();
    let mut first_unsniffed = vec![b'a'; 9000];
    first_unsniffed[BINARY_SNIFF] = 0;
    std::fs::write(r.join("nul-8192.txt"), &first_unsniffed).unwrap();
    // Invalid UTF-8 late in the file: Windows-1252 text (T-INV-63), unless a control byte says binary.
    let mut late_invalid = vec![b'a'; 20_000];
    late_invalid[19_000] = 0xff;
    std::fs::write(r.join("late-invalid.txt"), &late_invalid).unwrap();
    late_invalid[19_500] = 0x01;
    std::fs::write(r.join("late-control.txt"), &late_invalid).unwrap();
    let is_text = |rel: &str| {
        matches!(
            read_file(r, Path::new(rel)).unwrap(),
            FileContent::Text { .. }
        )
    };
    assert!(!is_text("nul-8191.txt"));
    assert!(is_text("nul-8192.txt"));
    assert!(is_text("late-invalid.txt"));
    assert!(!is_text("late-control.txt"));
    let big = std::fs::File::create(r.join("huge.png")).unwrap();
    big.set_len(IMAGE_MAX + 1).unwrap();
    assert!(matches!(
        read_file(r, Path::new("huge.png")).unwrap(),
        FileContent::TooLarge { size } if size == IMAGE_MAX + 1
    ));
    assert_eq!(kind(read_image(r, Path::new("huge.png"))), "TooLarge");
}

// D-044: an SVG reads as an image, or as text for its text modes; other images stay images.
#[test]
fn svg_reads_as_text_on_request() {
    let t = tree();
    std::fs::write(t.root.join("a.svg"), "<svg/>\n").unwrap();
    std::fs::write(t.root.join("a.png"), [0x89, b'P', b'N', b'G', 0]).unwrap();
    assert!(matches!(
        read_file_as(&t.root, Path::new("a.svg"), false).unwrap(),
        FileContent::Image { .. }
    ));
    match read_file_as(&t.root, Path::new("a.svg"), true).unwrap() {
        FileContent::Text { text, .. } => assert_eq!(text, "<svg/>\n"),
        other => panic!("expected text, got {other:?}"),
    }
    assert!(matches!(
        read_file_as(&t.root, Path::new("a.png"), true).unwrap(),
        FileContent::Image { .. }
    ));
}

// F-M3-S-09: a pattern set too complex to build is reported, not silently ignored.
#[test]
fn an_exclude_set_too_complex_to_build_is_reported() {
    let patterns: Vec<String> = (0..500)
        .map(|i| format!("{}{i}", "*?".repeat(240)))
        .collect();
    assert!(Exclude::problem(&patterns).is_some());
    assert!(Exclude::problem(&["node_modules", "*.log"]).is_none());
}

// T-M4-05: the same pattern list is compiled once; a changed list gets its own compiled set.
#[test]
fn exclude_lists_are_compiled_once_per_list() {
    let a = Exclude::shared(&["t-m4-05-cache-a", "*.tmp"]);
    let again = Exclude::shared(&["t-m4-05-cache-a", "*.tmp"]);
    assert!(std::sync::Arc::ptr_eq(&a, &again));
    let changed = Exclude::shared(&["t-m4-05-cache-b"]);
    assert!(!std::sync::Arc::ptr_eq(&a, &changed));
    assert!(changed.is_excluded(Path::new("t-m4-05-cache-b"), false));
}

// F-M3-A-07 / T-M4-07: one bounded read for Documents and search; a binary file is judged on its first 8 KiB only.
#[test]
fn the_bounded_read_judges_binary_early_and_stops_at_its_limit() {
    use kodare_lib::fs::read::{bounded_text, Bounded, BINARY_SNIFF};
    use std::io::Seek;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("f");
    let open = |content: &[u8]| {
        std::fs::write(&path, content).unwrap();
        std::fs::File::open(&path).unwrap()
    };
    let mut big_binary = vec![b'a'; 1024 * 1024];
    big_binary[10] = 0;
    let mut f = open(&big_binary);
    assert_eq!(
        bounded_text(&mut f, 5 * 1024 * 1024).unwrap(),
        Bounded::Binary
    );
    assert!(f.stream_position().unwrap() <= BINARY_SNIFF as u64);
    assert_eq!(
        bounded_text(&mut open(b"hello"), 10).unwrap(),
        Bounded::Text("hello".into())
    );
    assert_eq!(
        bounded_text(&mut open(b"hello!"), 5).unwrap(),
        Bounded::TooLarge
    );
    // A UTF-16 byte-order mark followed by an odd number of bytes is no UTF-16.
    assert_eq!(
        bounded_text(&mut open(&[0xff, 0xfe, b'a']), 10).unwrap(),
        Bounded::Binary
    );
}

// T-INV-63 (DOC-08, DEC-000015 `encodings`, D-266): text that is not UTF-8 is decoded, read-only with its encoding
// named; what is not text stays binary.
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
    // An ANSI escape is text (a log); its other control bytes and Windows-1252's undefined bytes are not.
    assert_eq!(
        decoded(b"\x1b[31mr\xf6d\x1b[0m\n"),
        Some(("\u{1b}[31mröd\u{1b}[0m\n".into(), Encoding::Windows1252))
    );
    assert_eq!(decoded(b"caf\xe9\x01"), None);
    assert_eq!(decoded(b"caf\xe9\x81"), None);
    assert_eq!(decoded(b"caf\xe9 \0 late"), None);
    // UTF-8 with a stray invalid byte: UTF-8, the byte shown as U+FFFD.
    assert_eq!(
        decoded(
            "smörgås, smörgåsar och "
                .bytes()
                .chain(*b"r\xe4ka")
                .collect::<Vec<_>>()
                .as_slice()
        ),
        Some((
            "smörgås, smörgåsar och r\u{FFFD}ka".into(),
            Encoding::Utf8Invalid
        ))
    );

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
    std::fs::write(t.root.join("wide.txt"), utf16("wide text\n", false)).unwrap();
    match read_file(&t.root, Path::new("wide.txt")).unwrap() {
        FileContent::Text { text, encoding, .. } => {
            assert_eq!(text, "wide text\n");
            assert_eq!(encoding, Some(Encoding::Utf16Le));
        }
        other => panic!("{other:?}"),
    }
}
