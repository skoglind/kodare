//! The service's programs when Kodare is an AppImage. They come in a mount that ends with the window (its folder is gone at
//! once, also under a program in another unit), so they run from copies in the user's data folder: one folder for each
//! version, closed to others, and removed when nothing runs from it any more.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Error};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kodare_core::files::{self, Links, OTHERS};
use kodare_core::platform::os::{self, OpenOptionsExt};
use kodare_core::platform::sys;

use super::launch::PROGRAM;
use crate::platform::process;
use crate::pty::hooks::HOOK_BINARY;
use crate::pty::start::{DECISION_BIN, TASK_BIN};

/// The service, and what it gives its terminals, beside it.
const PROGRAMS: [&str; 4] = [PROGRAM, HOOK_BINARY, DECISION_BIN, TASK_BIN];

/// Of one program. A debug build's is about 40 MB.
const MAX_BYTES: u64 = 256 * 1024 * 1024;

/// For another Kodare that writes here or starts its service.
const TURN_WITHIN: Duration = Duration::from_secs(10);

/// What is not finished, and what was taken away while something ran from it.
const NEW: &str = ".new-";
const OLD: &str = ".old-";

#[derive(Debug, Clone)]
pub struct Copies {
    data: PathBuf,
    /// Where the programs are now: beside Kodare in its mount.
    from: PathBuf,
    build: String,
}

/// The copied service. While `turn` is held, no other Kodare removes it.
pub struct Ready {
    pub program: PathBuf,
    pub turn: Turn,
}

const LOCK: &str = ".lock";

/// Below the data folder, which may itself be a link: the user's choice.
fn folder(data: &Path) -> io::Result<PathBuf> {
    Ok(data.canonicalize()?.join("kodare").join("service"))
}

/// Held by whoever writes, starts a service or removes here.
pub struct Turn(File);

impl Drop for Turn {
    fn drop(&mut self) {
        // A program being started right now has a copy of the file until it runs.
        os::unlock(&self.0);
    }
}

fn turn(folder: &Path, within: Duration) -> io::Result<Turn> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(sys::O_NOFOLLOW | sys::O_CLOEXEC)
        .open(folder.join(LOCK))?;
    let end = Instant::now() + within;
    while !os::try_lock(&file, true)? {
        if Instant::now() >= end {
            return Err(Error::other("another Kodare holds the folder"));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(Turn(file))
}

fn unfinished(prefix: &str) -> String {
    format!("{prefix}{}", uuid::Uuid::new_v4().simple())
}

fn is_version(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_digit())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

impl Copies {
    /// Nothing is written yet. `data`: the user's data folder; `from`: the folder with the programs.
    pub fn new(data: &Path, from: &Path, build: &str) -> io::Result<Self> {
        if !is_version(build) {
            return Err(Error::other(format!("{build:?} is not a version")));
        }
        Ok(Copies {
            data: data.to_owned(),
            from: from.to_owned(),
            build: build.to_owned(),
        })
    }

    /// Whether it is a service's program here, of any version. `program`: as the kernel names it.
    pub fn holds(&self, program: &Path) -> bool {
        let of = program.parent().and_then(Path::parent);
        program.file_name() == Some(OsStr::new(PROGRAM))
            && of.is_some_and(|of| folder(&self.data).is_ok_and(|f| f == of))
    }

    /// The programs of this version, copied when they are not there as they should be.
    pub fn ready(&self) -> io::Result<Ready> {
        files::create_private_dir(&self.data)?;
        let folder = folder(&self.data)?;
        let kodare = folder.parent().unwrap_or(&folder);
        files::create_private_dir(kodare)?;
        let meta = fs::symlink_metadata(kodare)?;
        if !meta.is_dir() || !files::is_own(&meta, 0o022) {
            let why = format!("{} is not a folder of this user's alone", kodare.display());
            return Err(Error::other(why));
        }
        files::require_private_dir(&folder)
            .map_err(|e| Error::other(format!("{}: {e}", folder.display())))?;
        let turn = turn(&folder, TURN_WITHIN)?;
        let there = folder.join(&self.build);
        if !self.is_whole(&there) {
            self.put(&folder, &there)?;
        }
        let program = there.join(PROGRAM);
        if !os::access(&program, sys::X_OK) {
            let why = format!("programs may not run from {}", folder.display());
            return Err(Error::other(why));
        }
        Ok(Ready { program, turn })
    }

    fn original(&self, name: &str) -> io::Result<Vec<u8>> {
        files::read(&self.from.join(name), Links::Refuse, MAX_BYTES)
            .map_err(|e| Error::new(e.kind(), format!("{name}: {e}")))
    }

    /// The four programs as they come with this Kodare, and nothing else.
    fn is_whole(&self, there: &Path) -> bool {
        let same = |name: &str| {
            let copy = there.join(name);
            let runs = fs::symlink_metadata(&copy).is_ok_and(|m| os::mode_of(&m) & 0o777 == 0o700);
            runs && files::read_own(&copy, OTHERS, MAX_BYTES)
                .is_ok_and(|copy| self.original(name).is_ok_and(|original| original == copy))
        };
        let names = || -> io::Result<BTreeSet<_>> {
            let entries = fs::read_dir(there)?.take(PROGRAMS.len() + 1);
            entries.map(|e| Ok(e?.file_name())).collect()
        };
        files::check_private_dir(there).is_ok()
            && names().is_ok_and(|n| n == PROGRAMS.map(Into::into).into())
            && PROGRAMS.into_iter().all(same)
    }

    /// Written beside and renamed: never half.
    fn put(&self, folder: &Path, there: &Path) -> io::Result<()> {
        let new = folder.join(unfinished(NEW));
        let write = || {
            files::require_private_dir(&new)?;
            for name in PROGRAMS {
                files::write_new(&new.join(name), &self.original(name)?, Some(0o700))?;
            }
            let old = fs::symlink_metadata(there).is_ok();
            // A folder cannot be renamed over one that is not empty.
            let aside = folder.join(unfinished(OLD));
            if old {
                fs::rename(there, &aside)?;
            }
            fs::rename(&new, there)?;
            if old {
                remove_unused(&aside, &running());
            }
            Ok(())
        };
        write().map_err(|e: Error| {
            let _ = fs::remove_dir_all(&new);
            let why = format!("its programs could not be copied to {}", folder.display());
            Error::new(e.kind(), format!("{why}: {e}"))
        })
    }
}

/// The programs of this user's processes.
fn running() -> Vec<PathBuf> {
    process::pids()
        .filter_map(|pid| process::exe(u32::try_from(pid).ok()?))
        .collect()
}

/// `running`: from before nothing new could start here.
fn remove_unused(path: &Path, running: &[PathBuf]) {
    if running.iter().any(|program| program.starts_with(path)) {
        return;
    }
    // Neither follows a link.
    let removed = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        _ => fs::remove_file(path),
    };
    if let Err(e) = removed {
        crate::diag_warn!("service", "kodare: {} is left behind: {e}", path.display());
    }
}

/// Removes the copies nothing runs from, but not those of the version `keep`. Waits while a service is being started
/// from here; at the next start of Kodare when that takes too long.
pub fn tidy(data: &Path, keep: Option<&str>) {
    let Ok(folder) = folder(data) else { return };
    let private = |dir: &Path| files::check_private_dir(dir).is_ok();
    let real = |dir: &Path| fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir());
    if !folder.parent().is_some_and(real) || !private(&folder) {
        return;
    }
    let Ok(_turn) = turn(&folder, TURN_WITHIN) else {
        return;
    };
    let Ok(entries) = fs::read_dir(&folder) else {
        return;
    };
    let running = running();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let ours = is_version(&name) || name.starts_with(NEW) || name.starts_with(OLD);
        if ours && keep != Some(&*name) {
            remove_unused(&entry.path(), &running);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::started;
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::process::{Child, Command};

    struct World {
        dir: tempfile::TempDir,
    }

    impl World {
        fn new() -> World {
            let w = World {
                dir: tempfile::tempdir().unwrap(),
            };
            fs::create_dir(w.path("mount")).unwrap();
            for name in PROGRAMS {
                fs::copy("/bin/sleep", w.path("mount").join(name)).unwrap();
            }
            w
        }

        fn path(&self, name: &str) -> PathBuf {
            self.dir.path().canonicalize().unwrap().join(name)
        }

        fn folder(&self) -> PathBuf {
            self.path("data/kodare/service")
        }

        fn copies(&self, build: &str) -> Copies {
            Copies::new(&self.path("data"), &self.path("mount"), build).unwrap()
        }

        fn there(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(self.folder())
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .filter(|name| name != LOCK)
                .collect();
            names.sort();
            names
        }

        fn tidy(&self, keep: Option<&str>) {
            tidy(&self.path("data"), keep);
        }
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// Runs until it is dropped.
    struct Running(Child);

    impl Running {
        fn of(program: &Path) -> Running {
            let child = started(Command::new(program).arg("60"));
            for _ in 0..200 {
                if process::exe(child.id()).as_deref() == Some(program) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Running(child)
        }
    }

    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn a_folder_that_is_there_is_checked_and_not_trusted() {
        type Spoil = fn(&Path);
        let spoils: [(&str, Spoil); 4] = [
            ("another program", |d| {
                fs::write(d.join(PROGRAM), "x").unwrap()
            }),
            ("a link to the same", |d| {
                fs::remove_file(d.join(PROGRAM)).unwrap();
                symlink("/bin/sleep", d.join(PROGRAM)).unwrap();
            }),
            ("open to others", |d| os::set_mode(d, 0o755).unwrap()),
            ("a program others may write", |d| {
                os::set_mode(d.join(PROGRAM), 0o777).unwrap()
            }),
        ];
        for (what, spoil) in spoils {
            let w = World::new();
            let folder = w.folder().join("26.4.1");
            drop(w.copies("26.4.1").ready().unwrap());
            spoil(&folder);
            let program = w.copies("26.4.1").ready().unwrap().program;
            assert_eq!(w.there(), ["26.4.1"], "{what}");
            assert_eq!(mode(&folder), 0o700, "{what}");
            assert_eq!(fs::read_dir(&folder).unwrap().count(), 4, "{what}");
            let meta = fs::symlink_metadata(&program).unwrap();
            assert!(meta.is_file() && mode(&program) == 0o700, "{what}");
            assert_eq!(fs::read(&program).unwrap(), fs::read("/bin/sleep").unwrap());
        }
    }

    #[test]
    fn a_folder_that_is_a_link_or_open_to_others_is_refused() {
        for at in ["data/kodare", "data/kodare/service"] {
            let w = World::new();
            fs::create_dir_all(w.path(at).parent().unwrap()).unwrap();
            fs::create_dir(w.path("elsewhere")).unwrap();
            os::set_mode(w.path("elsewhere"), 0o700).unwrap();
            symlink(w.path("elsewhere"), w.path(at)).unwrap();
            assert!(w.copies("26.4.1").ready().is_err(), "{at}");
            w.tidy(None);
            assert_eq!(fs::read_dir(w.path("elsewhere")).unwrap().count(), 0);
        }
        let w = World::new();
        fs::create_dir_all(w.folder()).unwrap();
        os::set_mode(w.folder(), 0o777).unwrap();
        assert!(w.copies("26.4.1").ready().is_err());
    }

    #[test]
    fn what_nothing_runs_from_is_removed_and_the_rest_left() {
        let w = World::new();
        for build in ["26.4.1", "26.4.2", "26.4.3"] {
            drop(w.copies(build).ready().unwrap());
        }
        // A start that was cut off, and what is not Kodare's.
        fs::create_dir(w.folder().join(".new-1")).unwrap();
        fs::create_dir(w.folder().join("mine")).unwrap();
        // Any of its programs counts, not only the service.
        let running = Running::of(&w.folder().join("26.4.1").join(HOOK_BINARY));
        w.tidy(Some("26.4.3"));
        assert_eq!(w.there(), ["26.4.1", "26.4.3", "mine"]);
        drop(running);
        w.tidy(Some("26.4.3"));
        assert_eq!(w.there(), ["26.4.3", "mine"]);
        w.tidy(None);
        assert_eq!(w.there(), ["mine"]);
    }

    /// The same version built again, or a copy that was damaged under a running service.
    #[test]
    fn a_program_that_runs_keeps_its_file_when_its_folder_is_replaced() {
        let w = World::new();
        let program = w.copies("26.4.1").ready().unwrap().program;
        let running = Running::of(&program);
        fs::write(w.path("mount").join(TASK_BIN), "another").unwrap();
        let copies = w.copies("26.4.1");
        assert_eq!(copies.ready().unwrap().program, program);
        let old = process::exe(running.0.id()).unwrap();
        assert!(old != program && old.is_file(), "{}", old.display());
        assert!(copies.holds(&old), "the window still knows its service");
        w.tidy(Some("26.4.1"));
        assert!(old.is_file());
        drop(running);
        w.tidy(Some("26.4.1"));
        assert_eq!(w.there(), ["26.4.1"]);
    }
}
