//! The exclusive create of `decisions/`, with both resolvers of `fs::beneath`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Barrier;

use kodare_core::fs::beneath;
use kodare_core::platform::os::symlink;
use kodare_core::platform::sys::AsFd;
use kodare_core::records::create::{create_exclusive, CreateError};

use crate::common::{both, names};

const NAME: &str = "DEC-000012.answer.2.yaml";
/// Large enough that a partial file would be seen as one.
const SIZE: usize = 256 * 1024;
const CREATORS: usize = 16;

/// The AI workspace with `decisions/`, and a folder outside it.
fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let base = kodare_core::platform::os::canonicalize(tmp.path()).unwrap();
    let (aiws, outside) = (base.join("ai"), base.join("outside"));
    std::fs::create_dir_all(aiws.join("decisions")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    (tmp, aiws, outside)
}

#[test]
fn nothing_at_the_name_is_ever_replaced_nor_a_link_followed() {
    both(|| {
        let (_tmp, aiws, outside) = setup();
        let decisions = aiws.join("decisions");
        let dir = beneath::open_dir(&aiws, Path::new("decisions")).unwrap();
        std::fs::write(outside.join("target"), "outside").unwrap();
        std::fs::write(decisions.join("file.yaml"), "old").unwrap();
        symlink("nowhere", decisions.join("dangling.yaml")).unwrap();
        symlink(outside.join("target"), decisions.join("link.yaml")).unwrap();
        let before = names(&decisions);
        for name in ["file.yaml", "dangling.yaml", "link.yaml"] {
            let got = create_exclusive(dir.as_fd(), OsStr::new(name), b"new");
            assert!(
                matches!(got, Err(CreateError::Exists(_))),
                "{name}: {got:?}"
            );
        }
        for name in ["", "..", "../escape.yaml", "sub/x.yaml", ".hidden.yaml"] {
            let got = create_exclusive(dir.as_fd(), OsStr::new(name), b"new");
            assert!(matches!(got, Err(CreateError::InvalidName(_))), "{name}");
        }
        assert_eq!(names(&decisions), before);
        assert_eq!(std::fs::read(decisions.join("file.yaml")).unwrap(), b"old");
        assert_eq!(std::fs::read(outside.join("target")).unwrap(), b"outside");

        // The folder is swapped for a link after it was opened.
        std::fs::rename(&decisions, aiws.join("moved")).unwrap();
        symlink(&outside, &decisions).unwrap();
        create_exclusive(dir.as_fd(), OsStr::new(NAME), b"x").unwrap();
        assert!(aiws.join("moved").join(NAME).is_file());
        assert_eq!(names(&outside), ["target"]);
    });
}

/// While a reader keeps reading the name: it may never see a part.
#[test]
fn of_sixteen_racing_for_one_name_one_wins() {
    both(|| {
        let (_tmp, aiws, _) = setup();
        let target = aiws.join("decisions").join(NAME);
        let (barrier, done) = (Barrier::new(CREATORS), AtomicBool::new(false));
        let resolver = beneath::resolver();
        let create = |i: usize| {
            beneath::with_resolver(resolver, || {
                let dir = beneath::open_dir(&aiws, Path::new("decisions")).unwrap();
                barrier.wait();
                create_exclusive(dir.as_fd(), OsStr::new(NAME), &vec![i as u8; SIZE])
            })
        };
        let results: Vec<_> = std::thread::scope(|scope| {
            scope.spawn(|| {
                while !done.load(Ordering::Relaxed) {
                    if let Ok(bytes) = std::fs::read(&target) {
                        assert_eq!(bytes.len(), SIZE, "a partial file was read");
                    }
                }
            });
            let create = &create;
            let creators: Vec<_> = (0..CREATORS)
                .map(|i| scope.spawn(move || create(i)))
                .collect();
            let results = creators.into_iter().map(|t| t.join().unwrap()).collect();
            done.store(true, Ordering::Relaxed);
            results
        });
        let winners: Vec<usize> = (0..CREATORS).filter(|i| results[*i].is_ok()).collect();
        assert_eq!(winners.len(), 1, "{results:?}");
        assert_eq!(std::fs::read(&target).unwrap(), [winners[0] as u8; SIZE]);
        assert_eq!(names(&aiws.join("decisions")), [NAME], "no temporary file");
    });
}
