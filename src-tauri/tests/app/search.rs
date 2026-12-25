//! The content search.

use kodare_core::platform::os::symlink;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use kodare_core::platform::os::Canonical;
use kodare_lib::fs::exclude::Exclude;
use kodare_lib::fs::walk::list_files;
use kodare_lib::search::{compile, run, scope_in, Hit, Query, SearchMessage};

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(base.join("outside")).unwrap();
    Tree { _tmp: tmp, root }
}

fn write(root: &Path, rel: &str, content: &[u8]) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

fn none() -> Exclude {
    Exclude::new::<&str>(&[])
}

fn literal(text: &str) -> Query {
    Query {
        text: text.into(),
        ..Query::default()
    }
}

/// Runs a search to completion and returns (hits, done message).
fn search(root: &Path, query: &str, exclude: &Exclude) -> (Vec<Hit>, SearchMessage) {
    search_for(root, &literal(query), exclude)
}

fn search_for(root: &Path, query: &Query, exclude: &Exclude) -> (Vec<Hit>, SearchMessage) {
    let pattern = compile(query).unwrap();
    let cancel = AtomicBool::new(false);
    let mut hits = Vec::new();
    let mut done = None;
    let mut receive = |m| match m {
        SearchMessage::Hits(batch) => {
            assert!(done.is_none(), "hits after done");
            assert!(
                !batch.is_empty() && batch.len() <= 50,
                "batch of {}",
                batch.len()
            );
            hits.extend(batch);
        }
        d @ SearchMessage::Done { .. } => {
            assert!(done.is_none(), "done sent twice");
            done = Some(d);
        }
    };
    run(
        root,
        Path::new(""),
        &pattern,
        exclude,
        &[],
        &cancel,
        &mut receive,
    );
    (hits, done.expect("done is sent"))
}

/// Columns are the editor's: UTF-16 units.
#[test]
fn a_hit_is_where_the_editor_selects_it() {
    let t = tree();
    let of = |text: &str, regex: bool, whole_word: bool| Query {
        regex,
        whole_word,
        ..literal(text)
    };
    for (query, line, column) in [
        (of("f(x)-[y]", false, false), "call F(X)-[Y] here", [5, 13]),
        (of("åÄ", false, false), "på åä", [3, 5]),
        (of("foo", false, false), "å😀 foo bar", [4, 7]),
        (of("a.c", true, false), "a😀c", [0, 4]),
        (of("foo", false, true), "foobar a_foo foo-bar", [13, 16]),
        (of("a|b+", true, true), "ab B bb", [3, 4]),
    ] {
        write(&t.root, "a.txt", format!("\r\n\r{line}\n").as_bytes());
        let hits = search_for(&t.root, &query, &none()).0;
        assert_eq!((hits[0].line, hits[0].column), (3, column), "{line}");
    }
    for refused in ["a|", "(a", r"(\w{100}){100}"] {
        assert!(compile(&of(refused, true, false)).is_err(), "{refused}");
    }
}

/// Expressions that take other engines, and one that takes this one too, longer than anyone waits.
#[test]
fn no_expression_hangs_the_search() {
    let t = tree();
    // Without a period, so that no expression can go by what it has seen.
    let mut x = 12345u64;
    let signs: Vec<u8> = (0..600_000)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            b'a' + u8::from(x & 1 == 0)
        })
        .collect();
    write(
        &t.root,
        "a.txt",
        &signs.chunks(60).collect::<Vec<_>>().join(&b'\n'),
    );
    let regex = |text: &str| Query {
        regex: true,
        ..literal(text)
    };
    let too_slow = |text: &str, patience: Duration| {
        let mut pattern = compile(&regex(text)).unwrap();
        pattern.patience = patience;
        let (mut slow, cancel) = (None, AtomicBool::new(false));
        let to = &mut |m| match m {
            SearchMessage::Done { too_slow, .. } => slow = Some(too_slow),
            SearchMessage::Hits(hits) => panic!("{text}: {hits:?}"),
        };
        run(&t.root, Path::new(""), &pattern, &none(), &[], &cancel, to);
        slow.unwrap()
    };
    let long = Duration::from_secs(600);
    assert!(!too_slow(r"(a+)+$c", long));
    assert!(too_slow(r"[ab]*a[ab]{40}c", Duration::from_millis(50)));
}

// `.gitignore` at every level with negation, `.git/info/exclude`, an ignored directory's contents
// and `.git` itself, on top of the exclude globs. Outside a repository a `.gitignore` means
// nothing.
#[test]
fn git_ignored_files_are_skipped() {
    let t = tree();
    let r = &t.root;
    std::fs::create_dir_all(r.join(".git/info")).unwrap();
    write(r, ".git/info/exclude", b"private-notes.md\n");
    write(r, ".git/HEAD", b"needle\n");
    write(r, ".gitignore", b"generated-out/\n*.tmpx\n!keep.tmpx\n");
    write(r, "src/.gitignore", b"local-only.rs\n");
    write(r, "src/main.rs", b"needle\n");
    write(r, "src/local-only.rs", b"needle\n");
    write(r, "lib/local-only.rs", b"needle\n");
    write(r, "generated-out/deep/x.rs", b"needle\n");
    write(r, "a.tmpx", b"needle\n");
    write(r, "keep.tmpx", b"needle\n");
    write(r, "private-notes.md", b"needle\n");
    write(r, "target/x.rs", b"needle\n");
    let ex = Exclude::new(&["target"]);
    let (hits, _) = search(r, "needle", &ex);
    let mut paths: Vec<_> = hits.iter().map(|h| h.path.clone()).collect();
    paths.sort();
    assert_eq!(paths, ["keep.tmpx", "lib/local-only.rs", "src/main.rs"]);
    // Not a repository: `.gitignore` is not consulted.
    std::fs::remove_dir_all(r.join(".git")).unwrap();
    assert!(list_files(r, &ex, 50_000)
        .files
        .contains(&"a.tmpx".to_owned()));
}

#[test]
fn a_search_is_limited_to_a_real_folder_inside_the_project() {
    let t = tree();
    let r = &t.root;
    write(r, "top.rs", b"");
    write(r, "src/sub/b.rs", b"");
    symlink("src/sub", r.join("sub-link")).unwrap();
    symlink("../outside", r.join("out-link")).unwrap();
    assert_eq!(scope_in(r, "src/sub").unwrap(), Path::new("src/sub"));
    for (bad, kind) in [
        ("../outside", "OutsideRoot"),
        ("src/../src", "OutsideRoot"),
        ("out-link", "OutsideRoot"),
        ("sub-link", "Invalid"),
        ("top.rs", "NotADirectory"),
        ("nope", "NotFound"),
    ] {
        assert_eq!(scope_in(r, bad).unwrap_err().kind(), kind, "{bad}");
    }
}
