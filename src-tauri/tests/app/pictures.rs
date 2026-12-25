//! `.kodare/pictures/`: what is listed, the marks, and above all what is never moved to the trash. A file's time of
//! arrival cannot be set, so the tests move the clock instead.

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use kodare_core::fs::relpath;
use kodare_core::platform::os::{symlink, Canonical};
use kodare_lib::error::{AppError, AppResult};
use kodare_lib::pictures::{keep, list, review, save, sweep, Verdict, RECORD_FILE};
use kodare_lib::settings::KeepDays;

const MONTH: KeepDays = KeepDays::Days(30);

struct Project {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    root: PathBuf,
    /// Where the fake trash puts them.
    bin: PathBuf,
}

fn project(names: &[&str]) -> Project {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    let bin = base.join("bin");
    fs::create_dir_all(root.join(".kodare/pictures")).unwrap();
    fs::create_dir(&bin).unwrap();
    let p = Project {
        _tmp: tmp,
        base,
        root,
        bin,
    };
    for name in names {
        p.save(name);
    }
    p
}

/// `days` and `hours` from now.
fn after(days: u64, hours: u64) -> SystemTime {
    SystemTime::now() + Duration::from_secs((days * 24 + hours) * 3600)
}

fn wire(name: &str) -> String {
    format!(".kodare/pictures/{name}")
}

/// As the page's name for it is read, with this system's separators.
fn rel(name: &str) -> PathBuf {
    relpath::decode(&wire(name)).unwrap()
}

impl Project {
    fn at(&self, name: &str) -> PathBuf {
        self.root.join(wire(name))
    }

    fn save(&self, name: &str) {
        fs::write(self.at(name), name).unwrap();
    }

    fn record(&self) -> PathBuf {
        self.root.join(".kodare").join(RECORD_FILE)
    }

    fn to_bin(&self, rel: &Path) -> AppResult<()> {
        let to = self.bin.join(rel.file_name().unwrap());
        fs::rename(self.root.join(rel), to).map_err(|e| AppError::Io(e.to_string()))
    }

    fn sweep(&self, now: SystemTime) -> AppResult<usize> {
        sweep(&self.root, MONTH, now, &|rel| self.to_bin(rel))
    }

    /// Found old once, and again more than a day later.
    fn sweep_twice(&self) -> usize {
        assert_eq!(self.sweep(after(31, 0)).unwrap(), 0);
        self.sweep(after(32, 1)).unwrap()
    }

    fn binned(&self) -> Vec<String> {
        names_in(&self.bin)
    }

    fn keep(&self, name: &str, on: bool) {
        keep(&self.root, &rel(name), on).unwrap();
    }

    fn saved_at(&self, name: &str) -> i64 {
        let all = list(&self.root).unwrap().pictures;
        all.iter().find(|x| x.path == wire(name)).unwrap().saved_at
    }

    fn listed(&self) -> Vec<(String, bool)> {
        let list = list(&self.root).unwrap();
        list.pictures
            .into_iter()
            .map(|p| (p.path.rsplit('/').next().unwrap().to_owned(), p.kept))
            .collect()
    }
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn an_old_picture_goes_when_it_was_old_a_day_ago_too() {
    let p = project(&["a.png"]);
    assert_eq!(p.sweep(after(29, 23)).unwrap(), 0);
    assert!(!p.record().exists());
    assert_eq!(p.sweep(after(31, 0)).unwrap(), 0);
    assert_eq!(p.sweep(after(31, 23)).unwrap(), 0);
    assert!(p.at("a.png").exists());
    assert_eq!(p.sweep(after(32, 1)).unwrap(), 1);
    assert_eq!(p.binned(), ["a.png"]);
    // Nothing is remembered of it.
    assert_eq!(p.sweep(after(33, 0)).unwrap(), 0);
    assert!(!fs::read_to_string(p.record()).unwrap().contains("a.png"));
}

#[test]
fn a_clock_that_was_wrong_for_a_while_removes_nothing() {
    let p = project(&["a.png"]);
    // Years ahead at one start, right at the next: what was found is forgotten.
    assert_eq!(p.sweep(after(2000, 0)).unwrap(), 0);
    assert_eq!(p.sweep(after(0, 1)).unwrap(), 0);
    assert!(!fs::read_to_string(p.record()).unwrap().contains("a.png"));
    assert_eq!(p.sweep(after(2002, 0)).unwrap(), 0);
    // Set back while the picture is old by both clocks: the day counts anew.
    assert_eq!(p.sweep(after(40, 0)).unwrap(), 0);
    assert_eq!(p.sweep(after(40, 12)).unwrap(), 0);
    assert_eq!(p.sweep(after(41, 1)).unwrap(), 1);
}

#[test]
fn only_plain_picture_files_directly_in_the_folder_go() {
    let p = project(&["a.png", "notes.md", "noext", ".tmp.png", "a.png.part"]);
    fs::create_dir_all(p.at("sub")).unwrap();
    p.save("sub/deep.png");
    fs::create_dir(p.at("folder.png")).unwrap();
    fs::write(p.root.join("outside.png"), "x").unwrap();
    fs::write(p.root.join(".kodare/beside.png"), "x").unwrap();
    let linked = symlink(p.root.join("outside.png"), p.at("link.png")).is_ok();
    #[cfg(unix)]
    kodare_testkit::fifo(&p.at("fifo.png"));
    assert_eq!(p.sweep_twice(), 1);
    assert_eq!(p.binned(), ["a.png"]);
    for name in [
        "notes.md",
        "noext",
        ".tmp.png",
        "a.png.part",
        "sub/deep.png",
        "folder.png",
    ] {
        assert!(p.at(name).exists(), "{name}");
    }
    assert!(p.root.join("outside.png").exists() && p.root.join(".kodare/beside.png").exists());
    assert_eq!(fs::symlink_metadata(p.at("link.png")).is_ok(), linked);
    #[cfg(unix)]
    assert!(p.at("fifo.png").exists());
}

#[test]
fn a_folder_that_is_a_link_is_not_read_or_emptied() {
    let p = project(&[]);
    let photos = p.base.join("photos");
    fs::create_dir(&photos).unwrap();
    fs::write(photos.join("holiday.png"), "x").unwrap();
    // Inside the project too: `.kodare/pictures` -> `assets`.
    fs::create_dir(p.root.join("assets")).unwrap();
    fs::write(p.root.join("assets/logo.png"), "x").unwrap();
    for target in [&photos, &p.root.join("assets")] {
        let _ =
            fs::remove_dir(p.at("")).or_else(|_| fs::remove_file(p.root.join(".kodare/pictures")));
        if symlink(target, p.root.join(".kodare/pictures")).is_err() {
            return; // Windows without the right to make links
        }
        assert!(matches!(list(&p.root), Err(AppError::Invalid(_))));
        for now in [after(400, 0), after(500, 0)] {
            assert!(matches!(p.sweep(now), Err(AppError::Invalid(_))));
        }
        assert!(keep(&p.root, &rel("logo.png"), true).is_err());
    }
    assert!(photos.join("holiday.png").exists() && p.root.join("assets/logo.png").exists());
}

#[test]
fn a_marked_picture_stays_also_renamed_or_saved_anew() {
    let p = project(&["keep.png", "renamed.png", "anew.png", "go.png"]);
    for name in ["keep.png", "renamed.png", "anew.png"] {
        p.keep(name, true);
    }
    fs::rename(p.at("renamed.png"), p.at("better name.png")).unwrap();
    // As programs save: a new file moved over the old one.
    fs::write(p.root.join("tmp"), "new").unwrap();
    fs::rename(p.root.join("tmp"), p.at("anew.png")).unwrap();
    // A new picture under the old name of a renamed one: both are kept.
    p.save("renamed.png");
    let kept = |p: &Project| {
        let mut names: Vec<String> = p
            .listed()
            .into_iter()
            .filter(|x| x.1)
            .map(|x| x.0)
            .collect();
        names.sort();
        names
    };
    let all = ["anew.png", "better name.png", "keep.png", "renamed.png"];
    assert_eq!(kept(&p), all);
    assert_eq!(p.sweep_twice(), 1);
    assert_eq!(p.binned(), ["go.png"]);
    assert_eq!(p.sweep(after(900, 0)).unwrap(), 0);
    assert_eq!(kept(&p), all);
}

#[test]
fn marks_that_cannot_be_read_stop_the_removal_and_are_not_written_over() {
    let p = project(&["keep.png", "a.png"]);
    p.keep("keep.png", true);
    assert_eq!(p.sweep(after(31, 0)).unwrap(), 0);
    let good = fs::read_to_string(p.record()).unwrap();
    for bad in [
        "",
        "{",
        "[]",
        "{}",
        &good.replace("\"version\": 1", "\"version\": 2"),
    ] {
        fs::write(p.record(), bad).unwrap();
        assert!(
            matches!(p.sweep(after(99, 0)), Err(AppError::Unavailable(_))),
            "{bad}"
        );
        assert!(keep(&p.root, &rel("a.png"), true).is_err());
        let all = list(&p.root).unwrap();
        assert_eq!(all.pictures.len(), 2);
        assert!(all.problem.unwrap().contains(RECORD_FILE));
        assert_eq!(fs::read_to_string(p.record()).unwrap(), bad);
    }
    // A link in its place, even to good marks.
    let elsewhere = p.base.join("marks.json");
    fs::write(&elsewhere, &good).unwrap();
    fs::remove_file(p.record()).unwrap();
    if symlink(&elsewhere, p.record()).is_ok() {
        assert!(p.sweep(after(99, 0)).is_err());
        fs::remove_file(p.record()).unwrap();
    }
    assert!(p.binned().is_empty());
    fs::write(p.record(), &good).unwrap();
    assert_eq!(p.sweep(after(32, 1)).unwrap(), 1);
    assert_eq!(p.binned(), ["a.png"]);
}

#[test]
fn what_is_exchanged_while_the_old_ones_go_stays() {
    let p = project(&["1.png", "2.png", "3.png"]);
    assert_eq!(p.sweep(after(31, 0)).unwrap(), 0);
    let seen = RefCell::new(Vec::new());
    let exchange = |rel: &Path| {
        p.to_bin(rel)?;
        seen.borrow_mut().push(rel.to_path_buf());
        assert_eq!(seen.borrow().len(), 1);
        // Another becomes another file; then the folder another folder. The order is the file system's.
        let next = p.at(&names_in(&p.at(""))[0]);
        fs::remove_file(&next).unwrap();
        fs::write(p.root.join("tmp"), "new").unwrap();
        fs::rename(p.root.join("tmp"), next).unwrap();
        fs::rename(p.at(""), p.root.join("away")).unwrap();
        fs::create_dir(p.at("")).unwrap();
        fs::write(p.at("3.png"), "another").unwrap();
        Ok(())
    };
    assert_eq!(sweep(&p.root, MONTH, after(32, 1), &exchange).unwrap(), 1);
    assert_eq!(p.binned().len(), 1);
    assert_eq!(names_in(&p.at("")), ["3.png"]);
    assert_eq!(names_in(&p.root.join("away")).len(), 2);
}

#[test]
fn only_a_picture_of_the_folder_can_be_marked_or_judged() {
    let p = project(&["a.png", "notes.txt"]);
    fs::write(p.root.join("b.png"), "x").unwrap();
    for bad in [
        "b.png",
        ".kodare/pictures",
        ".kodare/pictures/notes.txt",
        ".kodare/pictures/gone.png",
        ".kodare/pictures/../../b.png",
        ".kodare/pictures/../pictures/a.png",
        ".kodare/pictures/sub/../a.png",
        "/etc/a.png",
        "",
    ] {
        let bad = Path::new(bad);
        assert!(keep(&p.root, bad, true).is_err(), "{bad:?}");
        let judged = review(
            &p.root,
            bad,
            p.saved_at("a.png"),
            Some(Verdict::Approved),
            "",
        );
        assert!(judged.is_err(), "{bad:?}");
    }
    assert!(!p.record().exists());
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n and the rest";

#[test]
fn nothing_is_saved_through_a_link_or_without_an_ai_workspace() {
    let p = project(&[]);
    let now = SystemTime::now();
    let elsewhere = p.base.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    fs::remove_dir(p.root.join(".kodare/pictures")).unwrap();
    symlink(&elsewhere, p.root.join(".kodare/pictures")).unwrap();
    assert!(save(&p.root, "pasted", PNG, now).is_err());
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
    fs::remove_dir_all(p.root.join(".kodare")).unwrap();
    assert!(matches!(
        save(&p.root, "pasted", PNG, now),
        Err(AppError::NotFound(_))
    ));
    assert!(!p.root.join(".kodare").exists());
}
