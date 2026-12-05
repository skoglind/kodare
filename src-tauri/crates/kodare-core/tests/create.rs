//! The exclusive create of `decisions/` (T-M6-03, AC-M6-07): one winner among concurrent creators (threads and
//! processes), no temporary file left, no partial file ever seen, nothing at the name ever replaced, and the folder
//! descriptor — not its path — decides where the file lands. Both resolvers of `fs::beneath`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier};
use std::time::{Duration, Instant};

use kodare_core::decisions::create::{create_exclusive, is_temp_name, CreateError};
use kodare_core::fs::beneath::{self, Resolver};
use kodare_core::platform::os::symlink;
use kodare_core::platform::sys::{self, AsFd, OwnedFd};

const NAME: &str = "DEC-000012.answer.2.yaml";
/// Large enough that a partial file would be seen as one.
const SIZE: usize = 256 * 1024;
const CREATORS: usize = 16;

fn both(f: impl Fn()) {
    let detected = beneath::resolver();
    for r in [Resolver::Openat2, Resolver::Walk] {
        if r == Resolver::Openat2 && detected != Resolver::Openat2 {
            eprintln!("openat2 unavailable here; its half of the test is skipped");
            continue;
        }
        beneath::with_resolver(r, &f);
    }
}

struct Setup {
    _tmp: tempfile::TempDir,
    aiws: PathBuf,
    decisions: PathBuf,
    outside: PathBuf,
}

fn setup() -> Setup {
    let tmp = tempfile::tempdir().unwrap();
    let base = kodare_core::platform::os::canonicalize(tmp.path()).unwrap();
    let aiws = base.join("ai");
    let decisions = aiws.join("decisions");
    let outside = base.join("outside");
    std::fs::create_dir_all(&decisions).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    Setup {
        _tmp: tmp,
        aiws,
        decisions,
        outside,
    }
}

fn open_decisions(s: &Setup) -> OwnedFd {
    beneath::open_dir(&s.aiws, Path::new("decisions")).unwrap()
}

fn names(dir: &Path) -> Vec<String> {
    let mut n: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    n.sort();
    n
}

fn no_temp(dir: &Path) {
    let left: Vec<String> = names(dir)
        .into_iter()
        .filter(|n| is_temp_name(n) || n.contains(".tmp-"))
        .collect();
    assert!(left.is_empty(), "temporary files left: {left:?}");
}

fn content(i: usize) -> Vec<u8> {
    vec![b'a' + (i % 26) as u8; SIZE]
}

#[test]
fn creates_the_complete_file_with_mode_0644() {
    both(|| {
        let s = setup();
        let dir = open_decisions(&s);
        create_exclusive(dir.as_fd(), OsStr::new(NAME), b"answer: 1\n").unwrap();
        let path = s.decisions.join(NAME);
        assert_eq!(std::fs::read(&path).unwrap(), b"answer: 1\n");
        let meta = std::fs::symlink_metadata(&path).unwrap();
        assert!(meta.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(meta.permissions().mode() & 0o7777, 0o644);
            assert_eq!(std::os::unix::fs::MetadataExt::nlink(&meta), 1);
        }
        assert_eq!(names(&s.decisions), vec![NAME.to_owned()]);
    });
}

#[test]
fn nothing_at_the_name_is_ever_replaced() {
    both(|| {
        let s = setup();
        let dir = open_decisions(&s);
        std::fs::write(s.outside.join("target"), "outside").unwrap();
        std::fs::write(s.decisions.join("file.yaml"), "old").unwrap();
        symlink("nowhere", s.decisions.join("dangling.yaml")).unwrap();
        symlink(s.outside.join("target"), s.decisions.join("link.yaml")).unwrap();
        std::fs::create_dir(s.decisions.join("folder.yaml")).unwrap();
        for name in ["file.yaml", "dangling.yaml", "link.yaml", "folder.yaml"] {
            let got = create_exclusive(dir.as_fd(), OsStr::new(name), b"new");
            assert!(
                matches!(got, Err(CreateError::Exists(_))),
                "{name}: {got:?}"
            );
        }
        assert_eq!(
            std::fs::read(s.decisions.join("file.yaml")).unwrap(),
            b"old"
        );
        assert_eq!(
            std::fs::read_link(s.decisions.join("dangling.yaml")).unwrap(),
            Path::new("nowhere")
        );
        assert!(!s.decisions.join("nowhere").exists());
        assert_eq!(std::fs::read(s.outside.join("target")).unwrap(), b"outside");
        assert!(std::fs::read_dir(s.decisions.join("folder.yaml"))
            .unwrap()
            .next()
            .is_none());
        no_temp(&s.decisions);
    });
}

#[test]
fn a_name_that_is_not_one_plain_name_is_refused() {
    let s = setup();
    let dir = open_decisions(&s);
    for bad in [
        "",
        ".",
        "..",
        "../escape.yaml",
        "sub/x.yaml",
        ".hidden.yaml",
    ] {
        let got = create_exclusive(dir.as_fd(), OsStr::new(bad), b"x");
        assert!(
            matches!(got, Err(CreateError::InvalidName(_))),
            "{bad:?}: {got:?}"
        );
    }
    assert!(names(&s.decisions).is_empty());
    assert!(!s.aiws.join("escape.yaml").exists());
}

#[test]
fn a_folder_swapped_for_a_link_after_it_was_opened_does_not_redirect_the_file() {
    both(|| {
        let s = setup();
        let dir = open_decisions(&s);
        std::fs::rename(&s.decisions, s.aiws.join("moved")).unwrap();
        symlink(&s.outside, &s.decisions).unwrap();
        create_exclusive(dir.as_fd(), OsStr::new(NAME), b"x").unwrap();
        assert!(s.aiws.join("moved").join(NAME).is_file());
        assert!(names(&s.outside).is_empty(), "{:?}", names(&s.outside));
    });
}

/// 16 threads create the same name at once while a reader keeps reading it: one wins, 15 find it taken, the file is
/// exactly the winner's bytes, no reader ever saw a prefix, and no temporary file is left. A few rounds.
#[test]
fn sixteen_threads_racing_for_one_name_one_wins() {
    both(|| {
        let s = setup();
        for round in 0..4 {
            let name = format!("DEC-00001{round}.answer.yaml");
            let target = s.decisions.join(&name);
            let barrier = Arc::new(Barrier::new(CREATORS + 1));
            let done = Arc::new(AtomicBool::new(false));
            let reader = {
                let (target, done) = (target.clone(), done.clone());
                std::thread::spawn(move || {
                    let mut seen = 0;
                    while !done.load(Ordering::Relaxed) {
                        if let Ok(bytes) = std::fs::read(&target) {
                            assert_eq!(bytes.len(), SIZE, "a partial file was read");
                            assert!(
                                bytes.iter().all(|b| *b == bytes[0]),
                                "mixed bytes were read"
                            );
                            seen += 1;
                        }
                    }
                    seen
                })
            };
            let resolver = beneath::resolver();
            let creators: Vec<_> = (0..CREATORS)
                .map(|i| {
                    let (aiws, name, barrier) = (s.aiws.clone(), name.clone(), barrier.clone());
                    std::thread::spawn(move || {
                        beneath::with_resolver(resolver, || {
                            let dir = beneath::open_dir(&aiws, Path::new("decisions")).unwrap();
                            barrier.wait();
                            create_exclusive(dir.as_fd(), OsStr::new(&name), &content(i))
                        })
                    })
                })
                .collect();
            barrier.wait();
            let results: Vec<_> = creators.into_iter().map(|t| t.join().unwrap()).collect();
            done.store(true, Ordering::Relaxed);
            reader.join().unwrap();
            let winners: Vec<usize> = (0..CREATORS).filter(|i| results[*i].is_ok()).collect();
            assert_eq!(winners.len(), 1, "{results:?}");
            assert!(
                results
                    .iter()
                    .filter(|r| r.is_err())
                    .all(|r| matches!(r, Err(CreateError::Exists(_)))),
                "{results:?}"
            );
            assert_eq!(std::fs::read(&target).unwrap(), content(winners[0]));
            no_temp(&s.decisions);
        }
    });
}

const CHILD_ENV: &str = "KODARE_TEST_CREATE_CHILD";
const EXIT_EXISTS: i32 = 17;

/// The creator process of [`sixteen_processes_racing_for_one_name_one_wins`] (this test binary run again): does
/// nothing unless the environment names its folder and fill byte.
#[test]
fn child_creator() {
    let Some(spec) = std::env::var_os(CHILD_ENV) else {
        return;
    };
    let spec = spec.into_string().unwrap();
    let (decisions, i) = spec.split_once('\t').unwrap();
    let decisions = PathBuf::from(decisions);
    let i: usize = i.parse().unwrap();
    let go = decisions.parent().unwrap().join("go");
    let dir = beneath::open_path(&decisions, beneath::O_PATH | sys::O_DIRECTORY).unwrap();
    let start = Instant::now();
    while !go.exists() {
        assert!(start.elapsed() < Duration::from_secs(30), "never started");
        std::thread::sleep(Duration::from_millis(1));
    }
    let code = match create_exclusive(dir.as_fd(), OsStr::new(NAME), &content(i)) {
        Ok(()) => 0,
        Err(CreateError::Exists(_)) => EXIT_EXISTS,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    };
    std::process::exit(code);
}

#[test]
fn sixteen_processes_racing_for_one_name_one_wins() {
    let s = setup();
    let exe = std::env::current_exe().unwrap();
    let children: Vec<_> = (0..CREATORS)
        .map(|i| {
            Command::new(&exe)
                .args([
                    "--exact",
                    "child_creator",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env(CHILD_ENV, format!("{}\t{i}", s.decisions.display()))
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap()
        })
        .collect();
    std::fs::write(s.aiws.join("go"), "").unwrap();
    let codes: Vec<i32> = children
        .into_iter()
        .map(|mut c| c.wait().unwrap().code().unwrap())
        .collect();
    let winners: Vec<usize> = (0..CREATORS).filter(|i| codes[*i] == 0).collect();
    assert_eq!(winners.len(), 1, "{codes:?}");
    assert_eq!(
        codes.iter().filter(|c| **c == EXIT_EXISTS).count(),
        CREATORS - 1,
        "{codes:?}"
    );
    assert_eq!(
        std::fs::read(s.decisions.join(NAME)).unwrap(),
        content(winners[0])
    );
    assert_eq!(names(&s.decisions), vec![NAME.to_owned()]);
}
