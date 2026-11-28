//! The write gate of `decisions/` (T-M6-03, AC-M5-15): Kodare's gate (the AI workspace's own, plus an existing
//! `decisions/`) and the CLI's read-only gate, as a table — no record / own record / another project's record, lock
//! file missing / free / held by this project in another Kodare process / held by another project — and the folder
//! opened beneath the AI workspace with both resolvers. "Another Kodare process" is this test binary run again
//! ([`child_holder`]), taking the lock with Kodare's own code.

use std::ffi::OsStr;
use std::fs::{File, OpenOptions};
use std::os::fd::AsRawFd;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use kodare_core::aiws::lock::{self, lock_path, ExternalAccess, Locks, Refusal};
use kodare_core::aiws::marker::owner_path;
use kodare_core::aiws::{resolve_at, AiwsStatus};
use kodare_core::decisions::gate::{gate_external, gate_external_folder, gate_with, Writable};
use kodare_core::fs::beneath::{self, Resolver};

struct Fixture {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    root: PathBuf,
    aiws: PathBuf,
    config: PathBuf,
    home: PathBuf,
    id: uuid::Uuid,
}

impl Fixture {
    /// A project whose AI workspace is the default `workspace/` inside it, with `decisions/`.
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let root = base.join("proj");
        let aiws = root.join("workspace");
        let id = uuid::Uuid::new_v4();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare/project.json"),
            format!(r#"{{"version":1,"projectId":"{id}"}}"#),
        )
        .unwrap();
        std::fs::create_dir_all(aiws.join("decisions")).unwrap();
        let (config, home) = (base.join("config"), base.join("home"));
        std::fs::create_dir_all(&config).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        Fixture {
            _tmp: tmp,
            base,
            root,
            aiws,
            config,
            home,
            id,
        }
    }

    fn status(&self) -> AiwsStatus {
        resolve_at(&self.root, &self.id, Some(&self.config), Some(&self.home))
    }

    fn cli(&self) -> Result<Writable, Refusal> {
        gate_external(&self.status(), &self.id, &self.root)
    }

    fn write_owner(&self, id: &uuid::Uuid, root: &str) {
        std::fs::create_dir_all(self.aiws.join(".kodare")).unwrap();
        std::fs::write(
            owner_path(&self.aiws),
            format!(r#"{{"version":1,"projectId":"{id}","projectRoot":"{root}"}}"#),
        )
        .unwrap();
    }

    /// Every path below the base folder with its bytes (folders and links as markers): what "nothing changed" means.
    fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(dir: &Path, out: &mut Vec<(PathBuf, Vec<u8>)>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                let m = std::fs::symlink_metadata(&p).unwrap();
                if m.is_dir() {
                    out.push((p.clone(), b"<dir>".to_vec()));
                    walk(&p, out);
                } else if m.file_type().is_symlink() {
                    out.push((
                        p.clone(),
                        std::fs::read_link(&p)
                            .unwrap()
                            .into_os_string()
                            .into_encoded_bytes(),
                    ));
                } else {
                    out.push((p.clone(), std::fs::read(&p).unwrap()));
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.base, &mut out);
        out.sort();
        out
    }
}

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

fn message(r: Result<Writable, Refusal>) -> String {
    match r {
        Ok(w) => panic!("let through: {}", w.path().display()),
        Err(r) => r.message(),
    }
}

/// Tries Kodare's exclusive lock on the lock file through a new open file (another process's view).
fn exclusive_free(aiws: &Path) -> bool {
    let file = File::open(lock_path(aiws)).unwrap();
    // SAFETY: the descriptor is open and owned by `file` for the call; the lock goes with the file.
    unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) == 0 }
}

const CHILD_ENV: &str = "KODARE_TEST_LOCK_CHILD";

/// Another Kodare process: resolves the fixture project's AI workspace and takes its lock with Kodare's code
/// (`claim_with`) for the project named by `claim_root` / `claim_id`, writes "held" (or why not) to the file `ready`, and keeps the lock until its input ends.
#[test]
fn child_holder() {
    let Some(spec) = std::env::var_os(CHILD_ENV) else {
        return;
    };
    let spec = spec.into_string().unwrap();
    let p: Vec<&str> = spec.split('\t').collect();
    let (root, id, config, home) = (
        Path::new(p[0]),
        p[1].parse().unwrap(),
        Path::new(p[2]),
        Path::new(p[3]),
    );
    let (claim_root, claim_id): (&Path, uuid::Uuid) = (Path::new(p[4]), p[5].parse().unwrap());
    let ready = Path::new(p[6]);
    let status = resolve_at(root, &id, Some(config), Some(home));
    let locks = Locks::default();
    match lock::claim_with(&locks, &status, &claim_id, claim_root) {
        Ok(()) => std::fs::write(ready, "held").unwrap(),
        Err(r) => {
            std::fs::write(ready, format!("refused {}", r.message())).unwrap();
            std::process::exit(1);
        }
    }
    let mut line = String::new();
    while std::io::stdin().read_line(&mut line).unwrap_or(0) > 0 {}
    std::process::exit(0);
}

/// A running [`child_holder`]; it ends when this is dropped.
struct Holder(Child);

impl Holder {
    fn start(f: &Fixture, claim_root: &Path, claim_id: &uuid::Uuid) -> Holder {
        let ready = f
            .base
            .join(format!("ready-{}", uuid::Uuid::new_v4().simple()));
        let spec = [
            f.root.display().to_string(),
            f.id.to_string(),
            f.config.display().to_string(),
            f.home.display().to_string(),
            claim_root.display().to_string(),
            claim_id.to_string(),
            ready.display().to_string(),
        ]
        .join("\t");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child_holder", "--nocapture", "--test-threads=1"])
            .env(CHILD_ENV, spec)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let start = Instant::now();
        loop {
            match std::fs::read_to_string(&ready) {
                Ok(text) if text == "held" => break,
                Ok(text) if !text.is_empty() => panic!("{text}"),
                _ => {}
            }
            if let Some(status) = child.try_wait().unwrap() {
                panic!("the holder process ended without the lock: {status}");
            }
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "the holder never took the lock"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        std::fs::remove_file(&ready).unwrap();
        Holder(child)
    }

    fn pid(&self) -> u32 {
        self.0.id()
    }
}

impl Drop for Holder {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let _ = self.0.wait();
    }
}

// --- The CLI's gate -------------------------------------------------------------------------------------------------

#[test]
fn kodare_not_running_no_record_no_lock_file_passes_and_creates_nothing_but_the_file() {
    let f = Fixture::new();
    let w = f.cli().unwrap();
    assert_eq!(w.access(), Some(ExternalAccess::NoLockFile));
    assert_eq!(w.path(), f.aiws.join("decisions"));
    let before = f.snapshot();
    w.create(OsStr::new("DEC-000001.decision.yaml"), b"x")
        .unwrap();
    drop(w);
    let after = f.snapshot();
    let added: Vec<_> = after.iter().filter(|e| !before.contains(e)).collect();
    assert_eq!(added.len(), 1, "{added:?}");
    assert_eq!(
        added[0].0,
        f.aiws.join("decisions/DEC-000001.decision.yaml")
    );
    // Not `.kodare/`, no lock file, no owner record (J7).
    assert!(!f.aiws.join(".kodare").exists());
}

#[test]
fn kodare_not_running_own_record_free_lock_is_taken_shared_for_the_write() {
    let f = Fixture::new();
    // Kodare wrote the record and the lock file once, then closed the project.
    {
        let locks = Locks::default();
        gate_with(&locks, &f.status(), &f.id, &f.root).unwrap();
    }
    assert!(owner_path(&f.aiws).is_file());
    let before = f.snapshot();
    let w = f.cli().unwrap();
    assert_eq!(w.access(), Some(ExternalAccess::Taken));
    // Kodare (any project) cannot take the lock meanwhile; a second CLI run can.
    assert!(!exclusive_free(&f.aiws));
    let second = f.cli().unwrap();
    assert_eq!(second.access(), Some(ExternalAccess::Taken));
    drop((w, second));
    assert!(exclusive_free(&f.aiws));
    // The gate itself wrote nothing (the lock file's holder record included).
    assert_eq!(f.snapshot(), before);
}

#[test]
fn a_record_naming_this_projects_folder_with_another_id_passes() {
    let f = Fixture::new();
    f.write_owner(&uuid::Uuid::new_v4(), f.root.to_str().unwrap());
    assert!(f.cli().is_ok());
}

#[test]
fn another_projects_record_refuses_and_nothing_is_written() {
    let f = Fixture::new();
    f.write_owner(&uuid::Uuid::new_v4(), "/elsewhere/other");
    let before = f.snapshot();
    let m = message(f.cli());
    assert!(m.contains("the project other (/elsewhere/other)"), "{m}");
    assert!(m.contains("kodare-decision writes nothing"), "{m}");
    assert_eq!(f.snapshot(), before);
}

#[test]
fn an_unreadable_record_refuses() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.aiws.join(".kodare")).unwrap();
    std::fs::write(owner_path(&f.aiws), "not json").unwrap();
    let m = message(f.cli());
    assert!(
        m.contains("cannot be used") && m.contains("take ownership"),
        "{m}"
    );
}

#[test]
fn kodare_running_with_this_project_open_passes() {
    let f = Fixture::new();
    let holder = Holder::start(&f, &f.root, &f.id);
    let w = f.cli().unwrap();
    assert_eq!(
        w.access(),
        Some(ExternalAccess::HeldByThisProject { pid: holder.pid() })
    );
    w.create(OsStr::new("DEC-000001.decision.yaml"), b"x")
        .unwrap();
    drop(holder);
    // Closed: the lock is free and the CLI takes it.
    assert_eq!(f.cli().unwrap().access(), Some(ExternalAccess::Taken));
}

#[test]
fn kodare_running_with_another_project_holding_the_lock_refuses() {
    let f = Fixture::new();
    let other = f.base.join("other");
    let holder = Holder::start(&f, &other, &uuid::Uuid::new_v4());
    let before = f.snapshot();
    let m = message(f.cli());
    assert!(
        m.contains(&format!(
            "in use by the project other ({}), open in Kodare (process {})",
            other.display(),
            holder.pid()
        )),
        "{m}"
    );
    assert!(m.contains("kodare-decision writes nothing"), "{m}");
    assert_eq!(f.snapshot(), before);
}

#[test]
fn a_lock_held_without_a_readable_holder_record_refuses() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.aiws.join(".kodare")).unwrap();
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(true)
        .open(lock_path(&f.aiws))
        .unwrap();
    // SAFETY: the descriptor is open and owned by `file`; the lock goes with it.
    assert_eq!(
        unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
        0
    );
    let m = message(f.cli());
    assert!(
        m.contains("in use by another project open in Kodare"),
        "{m}"
    );
}

#[test]
fn an_ai_workspace_that_is_not_ok_refuses() {
    let f = Fixture::new();
    std::fs::remove_dir_all(&f.aiws).unwrap();
    let before = f.snapshot();
    let m = message(f.cli());
    assert!(m.contains("cannot be used"), "{m}");
    assert!(
        message(gate_with(&Locks::default(), &f.status(), &f.id, &f.root))
            .contains("cannot be used")
    );
    assert_eq!(f.snapshot(), before);
}

#[test]
fn a_missing_decisions_folder_refuses_and_is_not_created() {
    let f = Fixture::new();
    std::fs::remove_dir(f.aiws.join("decisions")).unwrap();
    let m = message(f.cli());
    assert!(m.contains("Initialize structure"), "{m}");
    assert!(!f.aiws.join("decisions").exists());
    let m = message(gate_with(&Locks::default(), &f.status(), &f.id, &f.root));
    assert!(m.contains("Initialize structure"), "{m}");
    assert!(!f.aiws.join("decisions").exists());
    let m = message(gate_external_folder(&f.aiws.join("decisions")));
    assert!(m.contains("Initialize structure"), "{m}");
    assert!(!f.aiws.join("decisions").exists());
}

#[test]
fn a_decisions_link_is_followed_only_inside_the_ai_workspace() {
    both(|| {
        let f = Fixture::new();
        let outside = f.base.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::remove_dir(f.aiws.join("decisions")).unwrap();
        symlink(&outside, f.aiws.join("decisions")).unwrap();
        let m = message(f.cli());
        assert!(m.contains("leads outside its AI workspace"), "{m}");
        let m = message(gate_with(&Locks::default(), &f.status(), &f.id, &f.root));
        assert!(m.contains("leads outside its AI workspace"), "{m}");
        assert!(std::fs::read_dir(&outside).unwrap().next().is_none());
        // A link to a folder inside the AI workspace is the folder.
        std::fs::remove_file(f.aiws.join("decisions")).unwrap();
        std::fs::create_dir(f.aiws.join("real")).unwrap();
        symlink("real", f.aiws.join("decisions")).unwrap();
        f.cli()
            .unwrap()
            .create(OsStr::new("DEC-000001.decision.yaml"), b"x")
            .unwrap();
        assert!(f.aiws.join("real/DEC-000001.decision.yaml").is_file());
    });
}

// --- The CLI's gate without a project (`--dir`, `$KODARE_AIWS`) ----------------------------------------------------

#[test]
fn folder_gate_follows_the_owner_record() {
    let f = Fixture::new();
    let decisions = f.aiws.join("decisions");
    // No record, no lock file.
    let w = gate_external_folder(&decisions).unwrap();
    assert_eq!(w.access(), Some(ExternalAccess::NoLockFile));
    drop(w);
    assert!(!f.aiws.join(".kodare").exists());
    // Kodare has this project open: the record and the holder name the same project.
    {
        let holder = Holder::start(&f, &f.root, &f.id);
        f.write_owner(&f.id, f.root.to_str().unwrap());
        let w = gate_external_folder(&decisions).unwrap();
        assert_eq!(
            w.access(),
            Some(ExternalAccess::HeldByThisProject { pid: holder.pid() })
        );
    }
    // Closed: free, taken.
    assert_eq!(
        gate_external_folder(&decisions).unwrap().access(),
        Some(ExternalAccess::Taken)
    );
    // Another project holds it while the record names this one.
    {
        let _holder = Holder::start(&f, &f.base.join("other"), &uuid::Uuid::new_v4());
        let m = message(gate_external_folder(&decisions));
        assert!(m.contains("in use by the project other"), "{m}");
    }
    // An unreadable record.
    std::fs::write(owner_path(&f.aiws), "{").unwrap();
    let m = message(gate_external_folder(&decisions));
    assert!(m.contains("cannot be used"), "{m}");
}

#[test]
fn folder_gate_without_a_record_refuses_a_held_lock() {
    let f = Fixture::new();
    let _holder = Holder::start(&f, &f.root, &f.id);
    // The holder's claim wrote no owner record (claim_with takes only the lock).
    assert!(!owner_path(&f.aiws).exists());
    let m = message(gate_external_folder(&f.aiws.join("decisions")));
    assert!(
        m.contains(&format!(
            "in use by the project proj ({})",
            f.root.display()
        )),
        "{m}"
    );
}

// --- Kodare's gate ---------------------------------------------------------------------------------------------------

#[test]
fn kodares_gate_is_the_ai_workspace_gate_plus_the_folder() {
    both(|| {
        let f = Fixture::new();
        let locks = Locks::default();
        let w = gate_with(&locks, &f.status(), &f.id, &f.root).unwrap();
        assert_eq!(w.access(), None);
        w.create(OsStr::new("DEC-000001.answer.yaml"), b"x")
            .unwrap();
        assert!(f.aiws.join("decisions/DEC-000001.answer.yaml").is_file());
        // It holds the lock (and wrote the owner record): another Kodare process, another project, is refused.
        assert!(owner_path(&f.aiws).is_file());
        assert!(!exclusive_free(&f.aiws));
        let other = Locks::default();
        let m = message(gate_with(&other, &f.status(), &f.id, &f.root));
        assert!(
            m.contains("in use by this project, open in another Kodare"),
            "{m}"
        );
        // The CLI passes meanwhile: Kodare has this project open.
        assert!(matches!(
            f.cli().unwrap().access(),
            Some(ExternalAccess::HeldByThisProject { .. })
        ));
    });
}
