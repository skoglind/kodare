//! Which programs the two sides are to each other. An installed Kodare and its service lie beside each other; an AppImage's
//! window is in its mount, another one at each start, and its service in one of the `copies`.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use kodare_core::sync::lock;

use super::copies::{Copies, Turn};
use super::door::Peer;
use crate::platform::process;

/// The window's program, also in an AppImage's `usr/bin`.
const WINDOW: &str = "kodare";

/// The service's program, for the window.
#[derive(Debug, Clone)]
pub enum Programs {
    Beside(PathBuf),
    Copied(Copies),
}

impl Programs {
    /// Err: the process is no service of Kodare's. One of another version is.
    pub fn check(&self, peer: &Peer) -> Result<(), String> {
        match self {
            Programs::Beside(program) => peer.check(program),
            Programs::Copied(copies) => {
                let program = process::exe(peer.pid)
                    .map(|exe| crate::pty::hooks::live_path(&exe))
                    .filter(|exe| copies.holds(exe))
                    .ok_or_else(|| format!("process {} is not Kodare", peer.pid))?;
                peer.check(&program)
            }
        }
    }

    /// The program to start. The second is held until the service answers.
    pub fn ready(&self) -> io::Result<(PathBuf, Option<Turn>)> {
        match self {
            Programs::Beside(program) => Ok((program.clone(), None)),
            Programs::Copied(copies) => copies.ready().map(|r| (r.program, Some(r.turn))),
        }
    }
}

/// The window's program, for the service.
#[derive(Debug)]
pub enum Kodare {
    Beside(PathBuf),
    /// The file of the window that was here last: it may have been moved since.
    AppImage(Mutex<Option<PathBuf>>),
}

impl Kodare {
    /// `service`: the running service's own program.
    pub fn of(service: &Path) -> Self {
        let beside = service.with_file_name(WINDOW);
        if beside.is_file() {
            Kodare::Beside(beside)
        } else {
            Kodare::AppImage(Mutex::default())
        }
    }

    /// Err: the process is no window of Kodare's. Ok: the AppImage it is of.
    pub fn check(&self, peer: &Peer) -> Result<Option<PathBuf>, String> {
        match self {
            Kodare::Beside(program) => peer.check(program).map(|()| None),
            Kodare::AppImage(_) => {
                let (image, program) = appimage(peer.pid)
                    .ok_or_else(|| format!("process {} is not Kodare's AppImage", peer.pid))?;
                peer.check(&program).map(|()| Some(image))
            }
        }
    }

    /// A window was let in: `image` as [`Kodare::check`] gave it.
    pub fn seen(&self, image: Option<PathBuf>) {
        if let (Kodare::AppImage(last), Some(image)) = (self, image) {
            *lock(last) = Some(image);
        }
    }

    /// What opens a window. Err, for the user: it is not there any more.
    pub fn to_open(&self) -> Result<PathBuf, String> {
        let program = match self {
            Kodare::Beside(program) => Some(program.clone()),
            Kodare::AppImage(last) => lock(last).clone(),
        };
        match program {
            Some(program) if program.is_file() => Ok(program),
            Some(program) => Err(format!("{} is not there any more", program.display())),
            None => Err("no window was here yet".into()),
        }
    }
}

/// The AppImage's file and the program in its mount, from the variables its runtime gave the process.
fn appimage(pid: u32) -> Option<(PathBuf, PathBuf)> {
    let vars = process::environ(pid)?;
    let path = |name: &str| {
        let (_, value) = vars.iter().find(|(k, _)| k == name)?;
        kodare_core::xdg::absolute(Some(value.clone()))
    };
    let mount = path("APPDIR")?.canonicalize().ok()?;
    Some((path("APPIMAGE")?, mount.join("usr/bin").join(WINDOW)))
}

#[cfg(test)]
mod tests {
    use super::super::tests::started;
    use super::*;
    use std::process::{Child, Command};

    struct World {
        dir: tempfile::TempDir,
        children: Vec<Child>,
    }

    impl World {
        fn new() -> World {
            let dir = tempfile::tempdir().unwrap();
            World {
                dir,
                children: Vec::new(),
            }
        }

        fn path(&self, name: &str) -> PathBuf {
            self.dir.path().canonicalize().unwrap().join(name)
        }

        /// A process of the program at `at`; `vars`: paths here.
        fn runs(&mut self, at: &str, vars: &[(&str, &str)]) -> Peer {
            let program = self.path(at);
            std::fs::create_dir_all(program.parent().unwrap()).unwrap();
            if !program.exists() {
                std::fs::copy("/bin/sleep", &program).unwrap();
            }
            let mut cmd = Command::new(&program);
            cmd.arg("60").env_remove("APPIMAGE").env_remove("APPDIR");
            for (name, value) in vars {
                cmd.env(name, self.path(value));
            }
            let child = started(&mut cmd);
            let pid = child.id();
            self.children.push(child);
            // The environment can be read a moment after the program.
            let started = || {
                process::exe(pid).as_ref() == Some(&program)
                    && process::environ(pid).is_some_and(|vars| !vars.is_empty())
            };
            for _ in 0..200 {
                if started() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Peer::of_own(pid)
        }
    }

    impl Drop for World {
        fn drop(&mut self) {
            for child in &mut self.children {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    const IMAGE: [(&str, &str); 2] = [("APPIMAGE", "Kodare.AppImage"), ("APPDIR", "m1")];

    #[test]
    fn an_appimages_window_is_known_in_whichever_mount_it_is() {
        let mut w = World::new();
        let kodare = Kodare::of(&w.path("data/kodare/service/26.4.1/kodare-service"));
        let first = w.runs("m1/usr/bin/kodare", &IMAGE);
        let moved = [("APPIMAGE", "moved.AppImage"), ("APPDIR", "m2")];
        let second = w.runs("m2/usr/bin/kodare", &moved);
        let image = kodare.check(&first).unwrap();
        assert_eq!(image, Some(w.path("Kodare.AppImage")));
        assert_eq!(kodare.check(&second), Ok(Some(w.path("moved.AppImage"))));
    }

    #[test]
    fn another_program_is_no_window() {
        let mut w = World::new();
        let kodare = Kodare::of(&w.path("copy/kodare-service"));
        for (what, at, vars) in [
            ("outside its mount", "bin/kodare", &IMAGE[..]),
            ("another name", "m1/usr/bin/other", &IMAGE),
            ("no AppImage", "m1/usr/bin/kodare", &IMAGE[1..]),
            ("no mount", "m1/usr/bin/kodare", &IMAGE[..1]),
        ] {
            let peer = w.runs(at, vars);
            assert!(kodare.check(&peer).is_err(), "{what}");
        }
    }

    #[test]
    fn a_copied_service_is_known_whatever_its_version_also_when_its_file_is_gone() {
        let mut w = World::new();
        let service = w.runs("data/kodare/service/26.4.1/kodare-service", &[]);
        let other = w.runs("elsewhere/kodare-service", &[]);
        let copies = Copies::new(&w.path("data"), &w.path("m1"), "26.4.2").unwrap();
        let programs = Programs::Copied(copies);
        assert_eq!(programs.check(&service), Ok(()));
        assert!(programs.check(&other).is_err());
        std::fs::remove_dir_all(w.path("data/kodare/service/26.4.1")).unwrap();
        assert_eq!(programs.check(&service), Ok(()));
    }
}
