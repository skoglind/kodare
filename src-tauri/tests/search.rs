//! Recursive file list and content search (AC-M3-31, AC-M3-32; D-040).

use kodare_core::platform::os::symlink;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::fs::exclude::Exclude;
use kodare_lib::fs::walk::{list_files, Filter};
use kodare_lib::search::{
    compile, hit_in_line, run, run_within, scope_in, wildcard_regex, Hit, SearchMessage, MAX_HITS,
};

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    base: PathBuf,
}

fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(base.join("outside")).unwrap();
    Tree {
        _tmp: tmp,
        root,
        base,
    }
}

fn write(root: &Path, rel: &str, content: &[u8]) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

fn none() -> Exclude {
    Exclude::new::<&str>(&[])
}

/// The Explorer filter; Git-ignored files left out (the default, D-137).
fn filter(exclude: &Exclude, show_excluded: bool) -> Filter<'_> {
    Filter {
        exclude,
        show_excluded,
        include_ignored: false,
    }
}

/// Runs a search to completion and returns (hits, done message).
fn search(
    root: &Path,
    query: &str,
    exclude: &Exclude,
    show_excluded: bool,
) -> (Vec<Hit>, SearchMessage) {
    search_with(root, query, filter(exclude, show_excluded))
}

fn search_with(root: &Path, query: &str, filter: Filter<'_>) -> (Vec<Hit>, SearchMessage) {
    search_in(root, "", query, filter)
}

/// [`search_with`] limited to the folder `scope` (a wire path, checked by `scope_in`), or the whole root for "".
fn search_in(
    root: &Path,
    scope: &str,
    query: &str,
    filter: Filter<'_>,
) -> (Vec<Hit>, SearchMessage) {
    let re = compile(query).unwrap();
    let cancel = AtomicBool::new(false);
    let mut hits = Vec::new();
    let mut done = None;
    let scope = scope_in(root, scope).unwrap();
    run_within(root, &scope, &re, filter, &cancel, &mut |m| match m {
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
    });
    (hits, done.expect("done is sent"))
}

// AC-M3-31: every character but `*` and `?` is literal.
#[test]
fn wildcard_translation() {
    for (query, regex) in [
        ("a.b", r"a\.b"),
        ("(x)", r"\(x\)"),
        ("[", r"\["),
        ("\\", r"\\"),
        ("$", r"\$"),
        ("a*b", "a.*?b"),
        ("a?c", "a.c"),
        ("*", ".*?"),
        ("^x|y+", r"\^x\|y\+"),
    ] {
        assert_eq!(wildcard_regex(query), regex, "{query}");
    }
    let m = |q: &str, line: &str| compile(q).unwrap().is_match(line);
    assert!(m("a.b", "xa.by"));
    assert!(!m("a.b", "axb"));
    assert!(m("(x)", "f(x)"));
    assert!(m("[", "a[0]"));
    assert!(m("\\", "C:\\x"));
    assert!(m("$", "cost $5"));
    assert!(m("a*b", "a---b"));
    assert!(m("a?c", "abc"));
    assert!(!m("a?c", "ac"));
    // Case-insensitive including non-ASCII.
    assert!(m("Å", "på"));
    assert!(m("ÄÖ", "xäöy"));
    assert!(m("σ", "ΣΟΦΙΑ"));
    // A query matching an empty string would report every line.
    assert!(compile("*").is_err());
    assert!(compile("").is_err());
    assert!(compile("**").is_err());
}

// AC-M3-31: columns in UTF-16 code units, snippet ≤ 200 characters centred on the match, every match highlighted.
#[test]
fn hits_carry_utf16_columns_and_a_centred_snippet() {
    let re = compile("foo").unwrap();
    let hit = hit_in_line(&re, "a.txt", 2, "å😀 foo bar FOO").unwrap();
    assert_eq!(hit.line, 3);
    assert_eq!(hit.column, [4, 7]); // å = 1 unit, 😀 = 2, space = 1
    assert_eq!(hit.snippet, "å😀 foo bar FOO");
    assert_eq!(hit.highlights, vec![[4, 7], [12, 15]]);
    assert!(!hit.cut_start && !hit.cut_end);

    let line = format!("{}needle{}", "x".repeat(500), "y".repeat(500));
    let hit = hit_in_line(&compile("needle").unwrap(), "a.txt", 0, &line).unwrap();
    assert_eq!(hit.snippet.chars().count(), 200);
    assert!(hit.cut_start && hit.cut_end);
    let at = hit.snippet.find("needle").unwrap();
    assert!((95..=100).contains(&at), "centred, at {at}");
    assert_eq!(hit.highlights, vec![[at as u32, at as u32 + 6]]);
    // A match at the very start keeps the window inside the line.
    let line = format!("needle{}", "z".repeat(500));
    let hit = hit_in_line(&compile("needle").unwrap(), "a.txt", 0, &line).unwrap();
    assert!(hit.snippet.starts_with("needle") && !hit.cut_start && hit.cut_end);
    assert!(hit_in_line(&re, "a.txt", 0, "nothing").is_none());
}

// AC-M3-31: line based, one hit per line, filter and skip rules.
#[test]
fn search_rules() {
    let t = tree();
    let r = &t.root;
    write(r, "a.txt", b"one TODO\ntwo\nTODO todo\r\nTO\nDO\n");
    write(r, "node_modules/pkg/x.js", b"TODO in deps\n");
    write(r, "bin.dat", b"TODO\0binary");
    write(r, "latin1.txt", b"TODO caf\xe9");
    let mut big = vec![b'a'; 5 * 1024 * 1024];
    big.extend_from_slice(b"\nTODO");
    write(r, "big.txt", &big);
    write(&t.base, "outside/o.txt", b"TODO outside\n");
    symlink(t.base.join("outside/o.txt"), r.join("out.txt")).unwrap();
    symlink(t.base.join("outside"), r.join("out-dir")).unwrap();
    write(r, "sub/in.txt", b"TODO inside\n");
    symlink("sub", r.join("sub-link")).unwrap();
    let ex = Exclude::new(&["node_modules"]);

    let (hits, done) = search(r, "todo", &ex, false);
    let found: Vec<(String, u32, [u32; 2])> = hits
        .iter()
        .map(|h| (h.path.clone(), h.line, h.column))
        .collect();
    assert_eq!(
        found,
        [
            ("a.txt".to_owned(), 1, [4, 8]),
            ("a.txt".to_owned(), 3, [0, 4]),
            // Text in another encoding is searched as Documents shows it, decoded (T-INV-63).
            ("latin1.txt".to_owned(), 1, [0, 4]),
            ("sub/in.txt".to_owned(), 1, [0, 4]),
        ]
    );
    // The second match on line 3 is highlighted, the CR is not part of the line.
    assert_eq!(hits[1].highlights, vec![[0, 4], [5, 9]]);
    assert_eq!(hits[1].snippet, "TODO todo");
    assert_eq!(hits[2].snippet, "TODO café");
    match done {
        SearchMessage::Done {
            limited, cancelled, ..
        } => assert!(!limited && !cancelled),
        other => panic!("{other:?}"),
    }
    // "Show excluded" searches the excluded tree too.
    let (hits, _) = search(r, "todo", &ex, true);
    assert!(hits.iter().any(|h| h.path == "node_modules/pkg/x.js"));
    // Never spans lines.
    let (hits, _) = search(r, "TO*DO", &ex, false);
    assert!(hits.iter().all(|h| !(h.path == "a.txt" && h.line == 4)));
}

// AC-M3-31: at most 1 000 hits, then `limited`; results arrive in several batches.
#[test]
fn hit_cap_and_batches() {
    let t = tree();
    for i in 0..30 {
        write(
            &t.root,
            &format!("f{i:02}.txt"),
            "match\n".repeat(50).as_bytes(),
        );
    }
    let re = compile("match").unwrap();
    let cancel = AtomicBool::new(false);
    let mut batches = 0;
    let mut hits = 0;
    let mut limited = false;
    run(
        &t.root,
        &re,
        filter(&none(), false),
        &cancel,
        &mut |m| match m {
            SearchMessage::Hits(b) => {
                batches += 1;
                hits += b.len();
            }
            SearchMessage::Done { limited: l, .. } => limited = l,
        },
    );
    assert_eq!(hits, MAX_HITS);
    assert!(limited);
    assert!(batches > 1);
}

// AC-M3-31: cancellation stops a search over a 10 000-file tree within 100 ms.
#[test]
fn cancel_stops_quickly() {
    let t = tree();
    for d in 0..100 {
        for f in 0..100 {
            write(
                &t.root,
                &format!("d{d:03}/f{f:03}.txt"),
                "nothing here\n".repeat(20).as_bytes(),
            );
        }
    }
    let root = t.root.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let re = compile("needle").unwrap();
        run(&root, &re, filter(&none(), false), &flag, &mut |m| {
            if let SearchMessage::Done { cancelled, .. } = m {
                tx.send((Instant::now(), cancelled)).unwrap();
            }
        });
    });
    std::thread::sleep(Duration::from_millis(20));
    let cancelled_at = Instant::now();
    cancel.store(true, Ordering::Relaxed);
    let (done_at, cancelled) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    worker.join().unwrap();
    assert!(
        cancelled,
        "the search ended by itself before the cancel; make the tree larger"
    );
    assert!(done_at.duration_since(cancelled_at) < Duration::from_millis(100));
}

// AC-M3-32: breadth-first, filtered, outside links skipped, loops end, capped.
#[test]
fn file_list() {
    let t = tree();
    let r = &t.root;
    for i in 0..50 {
        write(r, &format!("node_modules/a/b/c/d{i}.js"), b"");
    }
    write(r, "src/main.rs", b"");
    write(r, "README.md", b"");
    write(r, "target/x.o", b"");
    write(&t.base, "outside/o.txt", b"");
    symlink(t.base.join("outside"), r.join("out")).unwrap();
    symlink(".", r.join("src/loop")).unwrap();
    symlink("..", r.join("src/up")).unwrap();
    let list = list_files(r, filter(&Exclude::new(&["target"]), false), 10);
    assert!(list.limited);
    assert_eq!(list.files.len(), 10);
    // Root files first, then the first level, before the deep dependency tree.
    assert_eq!(&list.files[..2], ["README.md", "src/main.rs"]);
    assert!(list.files[2..]
        .iter()
        .all(|f| f.starts_with("node_modules/")));
    let all = list_files(r, filter(&Exclude::new(&["target"]), false), 50_000);
    assert!(!all.limited);
    assert_eq!(all.files.len(), 52); // links into visited directories add nothing
    assert!(!all
        .files
        .iter()
        .any(|f| f.starts_with("out/") || f.starts_with("target/")));
    let with_excluded = list_files(r, filter(&Exclude::new(&["target"]), true), 50_000);
    assert!(with_excluded.files.contains(&"target/x.o".to_owned()));
}

// AC-M3-31: one active search per project — a new one cancels the previous; `search_cancel` by id; other projects
// are unaffected.
#[test]
fn one_active_search_per_project() {
    use kodare_lib::search::commands::Searches;
    let searches = Searches::default();
    let (first_id, first) = searches.begin("p1");
    let (_, other_project) = searches.begin("p2");
    let (second_id, second) = searches.begin("p1");
    assert!(first.load(Ordering::Relaxed));
    assert!(!second.load(Ordering::Relaxed) && !other_project.load(Ordering::Relaxed));
    searches.cancel(&first_id); // already replaced: nothing else happens
    assert!(!second.load(Ordering::Relaxed));
    searches.cancel(&second_id);
    assert!(second.load(Ordering::Relaxed));
    // A finished search is forgotten only if no newer one replaced it.
    let (third_id, third) = searches.begin("p1");
    searches.finish("p1", &second_id);
    searches.cancel(&third_id);
    assert!(third.load(Ordering::Relaxed));
}

fn limited_of(done: &SearchMessage) -> bool {
    match done {
        SearchMessage::Done { limited, .. } => *limited,
        other => panic!("{other:?}"),
    }
}

// AC-M3-31: exactly 1 000 hits is not `limited`; 1 001 is.
#[test]
fn hit_cap_boundary() {
    let t = tree();
    write(&t.root, "a.txt", "x\n".repeat(MAX_HITS).as_bytes());
    let (hits, done) = search(&t.root, "x", &none(), false);
    assert_eq!(hits.len(), MAX_HITS);
    assert!(!limited_of(&done));
    write(&t.root, "b.txt", b"x\n");
    let (hits, done) = search(&t.root, "x", &none(), false);
    assert_eq!(hits.len(), MAX_HITS);
    assert!(limited_of(&done));
}

// F-T-M3-04-09: line breaks as CodeMirror counts them (\r\n, \r, \n); a match never spans a lone \r.
#[test]
fn line_breaks_like_the_editor() {
    let t = tree();
    write(&t.root, "a.txt", b"one\rTODO\r\ntwo\nTODO x\rTO\rDO");
    let (hits, _) = search(&t.root, "todo", &none(), false);
    assert_eq!(hits.iter().map(|h| h.line).collect::<Vec<_>>(), [2, 4]);
    assert_eq!(hits[1].snippet, "TODO x");
    let (hits, _) = search(&t.root, "TO?DO", &none(), false);
    assert!(hits.is_empty(), "{hits:?}");
}

// AC-M3-31 / F-T-M3-04-11: the 5 MiB bound, snippet edge cases.
#[test]
fn size_bound_and_snippet_edges() {
    let t = tree();
    let mut exact = vec![b'a'; 5 * 1024 * 1024 - 7];
    exact.extend_from_slice(b"\nneedle");
    write(&t.root, "exact.txt", &exact);
    let mut over = exact.clone();
    over.push(b'!');
    write(&t.root, "over.txt", &over);
    let (hits, _) = search(&t.root, "needle", &none(), false);
    assert_eq!(
        hits.iter().map(|h| h.path.as_str()).collect::<Vec<_>>(),
        ["exact.txt"]
    );

    // Multi-byte characters before the window: highlight offsets are UTF-16 units of the snippet.
    let line = format!("{}needle{}", "å".repeat(300), "x".repeat(300));
    let hit = hit_in_line(&compile("needle").unwrap(), "a", 0, &line).unwrap();
    let at = hit.snippet.find("needle").unwrap();
    let units = hit.snippet[..at].encode_utf16().count() as u32;
    assert_eq!(hit.highlights[0], [units, units + 6]);
    assert_eq!(hit.column, [300, 306]);
    // A match at the end of a long line: the window ends at the line's end.
    let line = format!("{}needle", "x".repeat(500));
    let hit = hit_in_line(&compile("needle").unwrap(), "a", 0, &line).unwrap();
    assert!(hit.snippet.ends_with("needle") && hit.cut_start && !hit.cut_end);
    assert_eq!(hit.snippet.chars().count(), 200);
    // A match longer than the snippet: its first 200 characters.
    let line = format!("ab{}cd", "-".repeat(400));
    let hit = hit_in_line(&compile("a*d").unwrap(), "a", 0, &line).unwrap();
    assert_eq!(hit.snippet.chars().count(), 200);
    assert!(hit.snippet.starts_with("ab") && !hit.cut_start && hit.cut_end);
    assert_eq!(hit.column, [0, 404]);
}

// AC-M3-32 / F-T-M3-04-05: directory links are not followed (the real path is walked), file links inside are listed but
// not searched, loops / broken / outside links are skipped; excludes apply through the walk.
#[test]
fn walk_links_and_excludes() {
    let t = tree();
    let r = &t.root;
    write(r, "releases/v2/x.txt", b"needle\n");
    symlink("releases/v2", r.join("current")).unwrap();
    symlink("releases/v2/x.txt", r.join("x-link.txt")).unwrap();
    symlink("loop-b", r.join("loop-a")).unwrap();
    symlink("loop-a", r.join("loop-b")).unwrap();
    symlink("missing", r.join("broken")).unwrap();
    symlink("../outside", r.join("rel-out")).unwrap();
    write(&t.base, "outside/o.txt", b"needle\n");
    write(r, "build/out.txt", b"needle\n");
    write(r, "docs/build", b"needle\n"); // a file named build: `build/` does not match it
    write(r, "docs/gen/g.txt", b"needle\n");
    let ex = Exclude::new(&["build/", "docs/gen"]);
    let list = list_files(r, filter(&ex, false), 50_000);
    assert_eq!(
        list.files,
        ["x-link.txt", "docs/build", "releases/v2/x.txt"]
    );
    let (hits, _) = search(r, "needle", &ex, false);
    assert_eq!(
        hits.iter().map(|h| h.path.as_str()).collect::<Vec<_>>(),
        ["docs/build", "releases/v2/x.txt"]
    );
}

// AC-M3-31 / F-T-M3-04-01: cancellation also stops within large files (checked between chunks and hits).
#[test]
fn cancel_stops_inside_large_files() {
    let t = tree();
    let content = "some text that does not match the query at all\n".repeat(100_000); // ~4.8 MB
    for i in 0..20 {
        write(&t.root, &format!("big{i:02}.txt"), content.as_bytes());
    }
    let root = t.root.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        let re = compile("a????????????????????b").unwrap();
        run(&root, &re, filter(&none(), false), &flag, &mut |m| {
            if let SearchMessage::Done { cancelled, .. } = m {
                tx.send((Instant::now(), cancelled)).unwrap();
            }
        });
    });
    std::thread::sleep(Duration::from_millis(30));
    let cancelled_at = Instant::now();
    cancel.store(true, Ordering::Relaxed);
    let (done_at, cancelled) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    worker.join().unwrap();
    assert!(cancelled, "the search ended before the cancel");
    let took = done_at.duration_since(cancelled_at);
    assert!(took < Duration::from_millis(100), "took {took:?}");
}

#[test]
fn query_bounds_and_project_cancel() {
    assert!(compile(&"a".repeat(200)).is_ok());
    assert!(compile(&"a".repeat(201)).is_err());
    use kodare_lib::search::commands::Searches;
    let searches = Searches::default();
    let (_, flag) = searches.begin("p1");
    searches.cancel_project("p1");
    assert!(flag.load(Ordering::Relaxed));
    searches.cancel_project("unknown"); // nothing to do
}

// H9 (REQ-SRCH-06, REQ-NAV-02): search and the Ctrl+P list skip what Git ignores — `.gitignore` at every level with
// negation, `.git/info/exclude`, an ignored directory's contents, `.git` itself — on top of the exclude globs;
// the project setting `search.includeIgnored` (D-137) includes them. Outside a repository a `.gitignore` means nothing.
#[test]
fn git_ignored_files_are_skipped_unless_the_project_includes_them() {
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
    let mut listed = list_files(r, filter(&ex, false), 50_000).files;
    listed.sort();
    assert_eq!(
        listed,
        [
            ".gitignore",
            "keep.tmpx",
            "lib/local-only.rs",
            "src/.gitignore",
            "src/main.rs"
        ]
    );
    let (hits, _) = search(r, "needle", &ex, false);
    let mut paths: Vec<_> = hits.iter().map(|h| h.path.clone()).collect();
    paths.sort();
    assert_eq!(paths, ["keep.tmpx", "lib/local-only.rs", "src/main.rs"]);
    // "Show excluded" brings back the exclude globs' matches only; Git-ignored files stay out.
    let shown = list_files(r, filter(&ex, true), 50_000).files;
    assert!(shown.contains(&"target/x.rs".to_owned()));
    assert!(!shown.contains(&"a.tmpx".to_owned()));
    // The project's `search.includeIgnored`: ignored files (and `.git`) listed and searched, the globs still apply.
    let include = Filter {
        exclude: &ex,
        show_excluded: false,
        include_ignored: true,
    };
    let all = list_files(r, include, 50_000).files;
    for f in [
        "src/local-only.rs",
        "generated-out/deep/x.rs",
        "a.tmpx",
        "private-notes.md",
        ".git/HEAD",
    ] {
        assert!(all.contains(&f.to_owned()), "{f}");
    }
    assert!(!all.contains(&"target/x.rs".to_owned()));
    let (hits, _) = search_with(r, "needle", include);
    assert_eq!(hits.len(), 8);
    // Not a repository: `.gitignore` is not consulted.
    std::fs::remove_dir_all(r.join(".git")).unwrap();
    assert!(list_files(r, filter(&ex, false), 50_000)
        .files
        .contains(&"a.tmpx".to_owned()));
}

fn files_searched(done: &SearchMessage) -> u32 {
    match done {
        SearchMessage::Done { files_searched, .. } => *files_searched,
        SearchMessage::Hits(_) => unreachable!(),
    }
}

// TASK-000102: a search limited to one folder finds, and counts, exactly the whole search's files under it: the
// exclude globs and Git's ignore rules apply as they do from the root (an ignored or excluded folder stays empty),
// a sibling whose name starts like the folder is not in it, and the scope is a real folder inside the project.
#[test]
fn a_search_can_be_limited_to_a_folder() {
    let t = tree();
    let r = &t.root;
    std::fs::create_dir_all(r.join(".git")).unwrap();
    write(r, ".gitignore", b"gen/\n*.log\n");
    write(r, "top.rs", b"needle\n");
    write(r, "src/a.rs", b"needle\n");
    write(r, "src/x.log", b"needle\n");
    write(r, "src/.gitignore", b"local.rs\n");
    write(r, "src/local.rs", b"needle\n");
    write(r, "src/sub/b.rs", b"needle\nneedle again\n");
    write(r, "srcx/c.rs", b"needle\n");
    write(r, "gen/d.rs", b"needle\n");
    write(r, "vendor/e.rs", b"needle\n");
    write(&t.base, "outside/o.txt", b"needle\n");
    symlink("src/sub", r.join("sub-link")).unwrap();
    let ex = Exclude::new(&["vendor"]);
    let paths = |hits: &[Hit]| hits.iter().map(|h| h.path.clone()).collect::<Vec<_>>();

    let (hits, done) = search_in(r, "src", "needle", filter(&ex, false));
    assert_eq!(paths(&hits), ["src/a.rs", "src/sub/b.rs", "src/sub/b.rs"]);
    assert_eq!(files_searched(&done), 3); // src/.gitignore, src/a.rs, src/sub/b.rs
    assert!(!limited_of(&done));
    let (hits, done) = search_in(r, "src/sub", "needle", filter(&ex, false));
    assert_eq!(paths(&hits), ["src/sub/b.rs", "src/sub/b.rs"]);
    assert_eq!(files_searched(&done), 1);
    // The root ("" or ".") is the whole search.
    let (all, _) = search_in(r, "", "needle", filter(&ex, false));
    assert_eq!(all.len(), 5);
    assert_eq!(search_in(r, ".", "needle", filter(&ex, false)).0, all);
    // Ignored and excluded folders stay out, as from the root; "Show excluded" brings the excluded one back.
    assert!(search_in(r, "gen", "needle", filter(&ex, false))
        .0
        .is_empty());
    assert!(search_in(r, "vendor", "needle", filter(&ex, false))
        .0
        .is_empty());
    assert_eq!(
        paths(&search_in(r, "vendor", "needle", filter(&ex, true)).0),
        ["vendor/e.rs"]
    );

    // The guard: plain names of an existing real folder inside the root.
    assert_eq!(scope_in(r, "src/sub").unwrap(), Path::new("src/sub"));
    assert!(matches!(
        scope_in(r, "../outside"),
        Err(AppError::OutsideRoot(_))
    ));
    assert!(matches!(
        scope_in(r, "src/../src"),
        Err(AppError::OutsideRoot(_))
    ));
    assert!(matches!(scope_in(r, "nope"), Err(AppError::NotFound(_))));
    assert!(matches!(
        scope_in(r, "top.rs"),
        Err(AppError::NotADirectory(_))
    ));
    assert!(matches!(scope_in(r, "sub-link"), Err(AppError::Invalid(_))));
    symlink("../outside", r.join("out-link")).unwrap();
    assert!(matches!(
        scope_in(r, "out-link"),
        Err(AppError::OutsideRoot(_))
    ));
}
