//! T-M6-08, F-M6-03 (D-180, D-184) — Kodare's own file commands never change, replace, remove or create a decision
//! protocol file in the AI workspace's `decisions/`, nor rename, move or trash the folder: editor save / Save As /
//! untitled save (`fs_write_file`), new file / folder, rename, move, copy, drop and trash, each under both roots (an
//! AI workspace that is a folder of the project, and one outside it). `README.md`, `schema/` and other files stay
//! editable; a protocol file reads as read-only with its decision ID.

use std::ffi::OsStr;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use kodare_core::decisions::protect::{Protected, REFUSED};
use kodare_lib::aiws::{confirm_at, resolve_at, AiwsStatus};
use kodare_lib::error::AppError;
use kodare_lib::fs::drop::import_protected;
use kodare_lib::fs::guard::{select_root, Access, RootKind};
use kodare_lib::fs::ops;
use kodare_lib::fs::read::{mark_protocol, read_file, FileContent};
use kodare_lib::fs::write::write_file;

const PROTOCOL: [&str; 5] = [
    "DEC-000001.decision.yaml",
    "DEC-000001.answer.yaml",
    "DEC-000001.answer.2.yaml",
    "DEC-000001.closed.yaml",
    "DEC-000001.proposed.yaml",
];

/// A project `proj` whose AI workspace is `proj/workspace` (inside, the built-in value) or `ai` next to it (outside,
/// confirmed); its `decisions/` holds every kind of protocol file, the README, a schema, a note and a look-alike.
struct Fixture {
    _dir: tempfile::TempDir,
    base: PathBuf,
    project: PathBuf,
    id: uuid::Uuid,
    config: PathBuf,
    home: PathBuf,
    kind: RootKind,
    /// The guard root the commands use for the AI workspace's files.
    root: PathBuf,
    /// `decisions/` relative to `root`.
    rel: PathBuf,
}

impl Fixture {
    fn new(kind: RootKind) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let project = base.join("proj");
        fs::create_dir_all(project.join(".kodare")).unwrap();
        fs::create_dir_all(project.join("src")).unwrap();
        let config = base.join("config");
        let home = base.join("home");
        fs::create_dir_all(&config).unwrap();
        fs::create_dir_all(&home).unwrap();
        let id = uuid::Uuid::new_v4();
        let aiws = match kind {
            RootKind::Project => project.join("workspace"),
            RootKind::AiWorkspace => {
                fs::write(
                    project.join(".kodare/settings.json"),
                    r#"{ "aiWorkspace": { "directory": "../ai" } }"#,
                )
                .unwrap();
                base.join("ai")
            }
        };
        let decisions = aiws.join("decisions");
        fs::create_dir_all(decisions.join("schema")).unwrap();
        fs::create_dir_all(aiws.join("notes")).unwrap();
        for name in PROTOCOL {
            fs::write(decisions.join(name), format!("{name}\n")).unwrap();
        }
        for name in [
            "README.md",
            "schema/decision.schema.json",
            "notes.md",
            "DEC-1.decision.yaml",
        ] {
            fs::write(decisions.join(name), "editable\n").unwrap();
        }
        let mut f = Self {
            _dir: dir,
            base,
            project: project.clone(),
            id,
            config,
            home,
            kind,
            root: PathBuf::new(),
            rel: PathBuf::new(),
        };
        if kind == RootKind::AiWorkspace {
            confirm_at(
                &project,
                &id,
                &f.status().path,
                Some(&f.config),
                Some(&f.home),
            )
            .unwrap();
        }
        f.root = select_root(&project, kind, Access::Write, || f.status()).unwrap();
        f.rel = decisions.strip_prefix(&f.root).unwrap().to_owned();
        f
    }

    fn status(&self) -> AiwsStatus {
        resolve_at(
            &self.project,
            &self.id,
            Some(&self.config),
            Some(&self.home),
        )
    }

    fn protected(&self) -> Protected {
        Protected::of(&self.project, self.kind, &self.status())
    }

    /// `decisions/<name>` relative to the guard root.
    fn d(&self, name: &str) -> PathBuf {
        self.rel.join(name)
    }

    fn abs(&self, rel: &Path) -> PathBuf {
        self.root.join(rel)
    }

    /// Every protocol file is still there with its bytes.
    fn intact(&self) {
        for name in PROTOCOL {
            assert_eq!(
                fs::read_to_string(self.abs(&self.d(name))).unwrap(),
                format!("{name}\n"),
                "{name} under {:?}",
                self.kind
            );
        }
    }
}

const KINDS: [RootKind; 2] = [RootKind::Project, RootKind::AiWorkspace];

fn refused<T: std::fmt::Debug>(r: Result<T, AppError>) {
    match r {
        Err(AppError::NotWritable(m)) => assert!(m.contains(REFUSED), "{m}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

fn write_with(f: &Fixture, rel: &Path, text: &str) -> Result<(), AppError> {
    let p = f.protected();
    p.check_write(&f.root, rel)?;
    write_file(&f.root, rel, text, None, true).map(drop)
}

#[test]
fn the_folder_is_found_under_its_own_root_only() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        let folder = f.abs(&f.rel).canonicalize().unwrap();
        assert_eq!(f.protected().folder(), Some(folder.as_path()));
        let other = match kind {
            RootKind::Project => RootKind::AiWorkspace,
            RootKind::AiWorkspace => RootKind::Project,
        };
        assert_eq!(Protected::of(&f.project, other, &f.status()).folder(), None);
    }
}

#[test]
fn saving_over_a_protocol_file_is_refused_and_other_files_save() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        // Editor save and Save As over an existing protocol file (forced, as after "Replace").
        for name in PROTOCOL {
            refused(write_with(&f, &f.d(name), "changed\n"));
        }
        // Save As / the untitled save to a new protocol name in the folder.
        refused(write_with(&f, &f.d("DEC-000002.decision.yaml"), "new\n"));
        refused(write_with(&f, &f.d("DEC-000001.answer.3.yaml"), "new\n"));
        // Through a link to the file or to the folder.
        symlink(f.abs(&f.d(PROTOCOL[0])), f.root.join("link.yaml")).unwrap();
        refused(write_with(&f, Path::new("link.yaml"), "changed\n"));
        symlink(f.abs(&f.rel), f.root.join("dlink")).unwrap();
        refused(write_with(
            &f,
            Path::new("dlink/DEC-000001.answer.yaml"),
            "changed\n",
        ));
        f.intact();
        // README, schemas, notes, a look-alike and new other files stay editable.
        for name in [
            "README.md",
            "schema/decision.schema.json",
            "notes.md",
            "DEC-1.decision.yaml",
            "new-note.md",
        ] {
            write_with(&f, &f.d(name), "edited\n").unwrap();
            assert_eq!(fs::read_to_string(f.abs(&f.d(name))).unwrap(), "edited\n");
        }
    }
}

#[test]
fn rename_move_and_trash_of_protocol_files_and_the_folder_are_refused() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        let p = f.protected();
        let aiws_rel = f.rel.parent().unwrap().to_owned();
        for name in PROTOCOL {
            refused(ops::rename_protected(&f.root, &f.d(name), "x.yaml", &p));
            refused(ops::move_protected(
                &f.root,
                &f.d(name),
                &aiws_rel.join("notes"),
                &p,
            ));
            // Trash checks the entry the same way before it touches anything.
            refused(p.check_entry(&f.root, &f.d(name)));
        }
        // The folder itself: rename, move, trash.
        refused(ops::rename_protected(&f.root, &f.rel, "old-decisions", &p));
        refused(ops::move_protected(
            &f.root,
            &f.rel,
            &aiws_rel.join("notes"),
            &p,
        ));
        refused(p.check_entry(&f.root, &f.rel));
        // A file renamed or moved into a protocol name.
        refused(ops::rename_protected(
            &f.root,
            &f.d("notes.md"),
            "DEC-000005.decision.yaml",
            &p,
        ));
        fs::write(f.abs(&aiws_rel.join("notes/DEC-000006.answer.yaml")), "x\n").unwrap();
        refused(ops::move_protected(
            &f.root,
            &aiws_rel.join("notes/DEC-000006.answer.yaml"),
            &f.rel,
            &p,
        ));
        f.intact();
        assert!(f.abs(&f.d("notes.md")).exists());
        // Other files are renamed, moved and trashed as before.
        let renamed = ops::rename_protected(&f.root, &f.d("notes.md"), "notes2.md", &p).unwrap();
        ops::move_protected(&f.root, Path::new(&renamed), &aiws_rel.join("notes"), &p).unwrap();
        p.check_entry(&f.root, &f.d("README.md")).unwrap();
        p.check_entry(&f.root, &f.d("schema")).unwrap();
        p.check_entry(&f.root, &f.d("DEC-1.decision.yaml")).unwrap();
    }
}

#[test]
fn creating_copying_or_dropping_a_protocol_name_into_the_folder_is_refused() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        let p = f.protected();
        let aiws_rel = f.rel.parent().unwrap().to_owned();
        // New file / folder.
        refused(p.check_new(&f.root, &f.rel, OsStr::new("DEC-000002.decision.yaml")));
        p.check_new(&f.root, &f.rel, OsStr::new("ideas.md"))
            .unwrap();
        p.check_new(
            &f.root,
            &aiws_rel.join("notes"),
            OsStr::new("DEC-000002.decision.yaml"),
        )
        .unwrap();
        // Copy into the folder under a protocol name; a copy next to the original gets a duplicate name.
        fs::write(
            f.abs(&aiws_rel.join("notes/DEC-000007.decision.yaml")),
            "x\n",
        )
        .unwrap();
        refused(ops::copy_protected(
            &f.root,
            &aiws_rel.join("notes/DEC-000007.decision.yaml"),
            &f.rel,
            &p,
        ));
        assert!(!f.abs(&f.d("DEC-000007.decision.yaml")).exists());
        let copy = ops::copy_protected(&f.root, &f.d(PROTOCOL[0]), &f.rel, &p).unwrap();
        // `DEC-000001.decision copy.yaml`: a look-alike (`bad_file_name`), not a protocol file.
        assert!(copy.ends_with("DEC-000001.decision copy.yaml"), "{copy}");
        ops::copy_protected(&f.root, &f.d(PROTOCOL[0]), &aiws_rel.join("notes"), &p).unwrap();
        // Drop: the protocol name fails with the reason, the rest is copied.
        let outside = f.base.join("dropped");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("DEC-000001.answer.2.yaml"), "replacement\n").unwrap();
        fs::write(outside.join("DEC-000008.decision.yaml"), "new\n").unwrap();
        fs::write(outside.join("plan.md"), "plan\n").unwrap();
        let sources = [
            outside.join("DEC-000001.answer.2.yaml"),
            outside.join("DEC-000008.decision.yaml"),
            outside.join("plan.md"),
        ];
        let result = import_protected(&f.root, &f.rel, &sources, &p, &mut |_, _| {}).unwrap();
        assert_eq!(result.copied.len(), 1, "{result:?}");
        assert!(result.copied[0].ends_with("plan.md"));
        assert_eq!(result.failed.len(), 2);
        assert!(result.failed.iter().all(|m| m.contains(REFUSED)));
        assert!(!f.abs(&f.d("DEC-000008.decision.yaml")).exists());
        f.intact();
    }
}

#[test]
fn a_protocol_file_reads_read_only_with_its_decision() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        let p = f.protected();
        let read = |rel: &Path| mark_protocol(read_file(&f.root, rel).unwrap(), &f.root, rel, &p);
        for name in PROTOCOL {
            match read(&f.d(name)) {
                FileContent::Text {
                    editable, decision, ..
                } => {
                    assert!(!editable);
                    assert_eq!(decision.as_deref(), Some("DEC-000001"));
                }
                other => panic!("{other:?}"),
            }
        }
        for name in ["README.md", "notes.md", "DEC-1.decision.yaml"] {
            match read(&f.d(name)) {
                FileContent::Text {
                    editable, decision, ..
                } => {
                    assert!(editable);
                    assert_eq!(decision, None);
                }
                other => panic!("{other:?}"),
            }
        }
        // Nothing is protected for a root that does not hold the folder.
        match mark_protocol(
            read_file(&f.root, &f.d(PROTOCOL[0])).unwrap(),
            &f.root,
            &f.d(PROTOCOL[0]),
            &Protected::none(),
        ) {
            FileContent::Text { editable, .. } => assert!(editable),
            other => panic!("{other:?}"),
        }
    }
}
