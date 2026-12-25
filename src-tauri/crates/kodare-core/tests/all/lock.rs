//! Who may write in an AI workspace: Kodare, and the command line tools. "Another Kodare process" is this test program
//! run again ([`child_holder`]).

use std::ffi::OsStr;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};

use kodare_core::aiws::lock::{self, lock_path, ExternalAccess, Locks, Refusal};
use kodare_core::aiws::marker::owner_path;
use kodare_core::aiws::{resolve_at, AiwsStatus, At};
use kodare_core::decisions::gate::{gate_external, gate_external_folder, gate_with, Writable};
use kodare_core::platform::os::{self, symlink};

use crate::common::both;

/// A project with the default AI workspace `workspace/` and its `decisions/`.
struct Fixture {
    _tmp: tempfile::TempDir,
    base: PathBuf,
    root: PathBuf,
    aiws: PathBuf,
    id: uuid::Uuid,
}

fn status(locks: &Locks, base: &Path, id: uuid::Uuid) -> AiwsStatus {
    resolve_at(&At {
        locks,
        root: base.join("proj"),
        project_id: id,
        config_dir: Some(base.join("config")),
        home: Some(base.join("home")),
    })
}

impl Fixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let base = os::canonicalize(tmp.path()).unwrap();
        let root = base.join("proj");
        let aiws = root.join("workspace");
        let id = uuid::Uuid::new_v4();
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::create_dir_all(aiws.join("decisions")).unwrap();
        let project = format!(r#"{{"version":1,"projectId":"{id}"}}"#);
        std::fs::write(root.join(".kodare/project.json"), project).unwrap();
        Fixture {
            _tmp: tmp,
            base,
            root,
            aiws,
            id,
        }
    }

    fn status(&self) -> AiwsStatus {
        status(Locks::global(), &self.base, self.id)
    }

    /// The gate of the command line tools.
    fn cli(&self) -> Result<Writable, Refusal> {
        gate_external(&self.status(), &self.id, &self.root)
    }

    fn kodare(&self, locks: &Locks) -> Result<Writable, Refusal> {
        gate_with(locks, &self.status(), &self.id, &self.root)
    }

    fn write_owner(&self, record: &str) {
        std::fs::create_dir_all(self.aiws.join(".kodare")).unwrap();
        std::fs::write(owner_path(&self.aiws), record).unwrap();
    }

    fn owner(&self, id: &uuid::Uuid, root: &Path) {
        let record = serde_json::json!({ "version": 1, "projectId": id, "projectRoot": root });
        self.write_owner(&record.to_string());
    }

    /// The files in the AI workspace, by their paths in it.
    fn files(&self) -> Vec<PathBuf> {
        fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else {
                    out.push(path);
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.aiws, &mut out);
        out.iter()
            .map(|p| p.strip_prefix(&self.aiws).unwrap().to_owned())
            .collect()
    }
}

fn message(r: Result<Writable, Refusal>) -> String {
    match r {
        Ok(w) => panic!("let through: {}", w.path().display()),
        Err(r) => r.message(),
    }
}

/// Through a new open file: another process's view.
fn exclusive_free(aiws: &Path) -> bool {
    os::try_lock(&File::open(lock_path(aiws)).unwrap(), true).unwrap()
}

const CHILD_ENV: &str = "KODARE_TEST_LOCK_CHILD";

/// Another Kodare process: takes the lock for the project it is told of, says so, and keeps it until its input ends.
#[test]
#[ignore = "run by the tests that need another Kodare process"]
fn child_holder() {
    let spec = std::env::var(CHILD_ENV).unwrap();
    let [base, id, claim_root, claim_id] = spec.split('\t').collect::<Vec<_>>()[..] else {
        panic!("{spec}")
    };
    let locks = Locks::default();
    let status = status(&locks, Path::new(base), id.parse().unwrap());
    let claim_id = claim_id.parse().unwrap();
    lock::claim_with(&locks, &status, &claim_id, Path::new(claim_root))
        .unwrap_or_else(|r| panic!("{}", r.message()));
    eprintln!("held");
    std::io::copy(&mut std::io::stdin(), &mut std::io::sink()).unwrap();
}

/// Ends the process when dropped.
struct Holder(Child);

impl Holder {
    fn start(f: &Fixture, claim_root: &Path, claim_id: &uuid::Uuid) -> Holder {
        let (base, root) = (f.base.display(), claim_root.display());
        let mut child = kodare_testkit::part("lock::child_holder")
            .env(CHILD_ENV, format!("{base}\t{}\t{root}\t{claim_id}", f.id))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut said = String::new();
        BufReader::new(child.stderr.take().unwrap())
            .read_line(&mut said)
            .unwrap();
        assert_eq!(said, "held\n");
        Holder(child)
    }
}

impl Drop for Holder {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let _ = self.0.wait();
    }
}

#[test]
fn with_kodare_closed_a_command_writes_its_file_and_nothing_else() {
    let f = Fixture::new();
    let w = f.cli().unwrap();
    assert_eq!(w.access(), Some(ExternalAccess::NoLockFile));
    let name = "DEC-000001.decision.yaml";
    w.create(OsStr::new(name), b"x").unwrap();
    assert_eq!(f.files(), [Path::new("decisions").join(name)]);

    // Kodare had the project open once: the free lock is shared by the commands, and Kodare waits for them.
    f.kodare(&Locks::default()).unwrap();
    let (one, two) = (f.cli().unwrap(), f.cli().unwrap());
    assert_eq!(one.access(), Some(ExternalAccess::Taken));
    assert_eq!(two.access(), Some(ExternalAccess::Taken));
    assert!(!exclusive_free(&f.aiws));
    drop((one, two));
    assert!(exclusive_free(&f.aiws));
}

#[test]
fn an_ai_workspace_of_another_project_is_not_written_in() {
    let f = Fixture::new();
    let (other, other_id) = (f.base.join("other"), uuid::Uuid::new_v4());
    let decisions = f.aiws.join("decisions");
    let both_refuse = |why: &str| {
        let before = f.files();
        for gate in [f.cli(), gate_external_folder(&decisions)] {
            let said = message(gate);
            assert!(said.contains(why), "{said}");
        }
        assert_eq!(f.files(), before);
    };
    // By its record, whether or not Kodare runs.
    f.owner(&other_id, &other);
    let said = message(f.cli());
    assert!(said.contains(other.to_str().unwrap()), "{said}");
    f.write_owner("not json");
    both_refuse("cannot be read which project");
    // By its lock, whatever the record says.
    f.owner(&f.id, &f.root);
    let holder = Holder::start(&f, &other, &other_id);
    both_refuse(&format!("open in Kodare (process {})", holder.0.id()));
    drop(holder);
    f.cli().unwrap();
    // Held, and by whom cannot be read.
    let file = File::create(lock_path(&f.aiws)).unwrap();
    assert!(os::try_lock(&file, true).unwrap());
    both_refuse("in use by another project open in Kodare");
}

#[test]
fn kodare_with_this_project_open_lets_the_commands_in_and_no_second_kodare() {
    let f = Fixture::new();
    let holder = Holder::start(&f, &f.root, &f.id);
    let held = Some(ExternalAccess::HeldByThisProject { pid: holder.0.id() });
    assert_eq!(f.cli().unwrap().access(), held);
    // The folder alone does not say whose it is, until there is a record.
    let decisions = f.aiws.join("decisions");
    message(gate_external_folder(&decisions));
    f.owner(&f.id, &f.root);
    assert_eq!(gate_external_folder(&decisions).unwrap().access(), held);
    let said = message(f.kodare(&Locks::default()));
    assert!(said.contains("open in another Kodare"), "{said}");
}

#[test]
fn a_decisions_link_is_followed_only_inside_the_ai_workspace() {
    both(|| {
        let f = Fixture::new();
        let decisions = f.aiws.join("decisions");
        let outside = f.base.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::remove_dir(&decisions).unwrap();
        symlink(&outside, &decisions).unwrap();
        for gate in [f.cli(), f.kodare(&Locks::default())] {
            let said = message(gate);
            assert!(said.contains("leads outside its AI workspace"), "{said}");
        }
        os::remove_symlink(&decisions).unwrap();
        std::fs::create_dir(f.aiws.join("real")).unwrap();
        symlink("real", &decisions).unwrap();
        let name = "DEC-000001.decision.yaml";
        let w = f.cli().unwrap();
        w.create(OsStr::new(name), b"x").unwrap();
        assert!(f.aiws.join("real").join(name).is_file());
    });
}
