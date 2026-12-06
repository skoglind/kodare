//! A project's `.kodare/` folder: its names and creation ([`registry`]), the `project.json` schema ([`state`]), its
//! `.gitignore` ([`gitignore`]), the Kodare layout ([`layout`], TASK-000078) and a read-only lookup of the project's
//! identity ([`lookup`]).

pub mod gitignore;
pub mod layout;
pub mod registry;
pub mod state;

use std::path::Path;

use crate::persist::{read_json_file, Source};

/// A project's identity: the UUID in its `.kodare/project.json` (REQ-PER-02).
pub type ProjectId = uuid::Uuid;

/// The UUID the project at `root` (canonical) has in `.kodare/project.json`, read without creating, moving or writing
/// anything (AC-M6-09 amendment, T-DEC-01): `None` when `.kodare/` is not a real folder (missing, a link, a file),
/// when `project.json` is missing, a link, too large or not JSON, or when it names no usable `projectId`. A file the
/// app would set aside (a newer version) still names the identity the app keeps, so it is returned as well.
pub fn lookup(root: &Path) -> Option<ProjectId> {
    let dir = root.join(registry::KODARE_DIR);
    if !std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return None;
    }
    let bytes = read_json_file(&dir.join(registry::PROJECT_FILE), Source::Project).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    uuid::Uuid::parse_str(value.get("projectId")?.as_str()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_id(dir: &Path, version: u32, id: &uuid::Uuid) {
        std::fs::write(
            dir.join(".kodare/project.json"),
            format!(r#"{{"version":{version},"projectId":"{id}"}}"#),
        )
        .unwrap();
    }

    #[test]
    fn lookup_reads_the_identity_and_creates_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(lookup(root), None);
        assert!(!root.join(".kodare").exists(), "lookup created .kodare/");

        std::fs::create_dir(root.join(".kodare")).unwrap();
        assert_eq!(lookup(root), None);
        assert_eq!(std::fs::read_dir(root.join(".kodare")).unwrap().count(), 0);

        let id = uuid::Uuid::from_u128(7);
        write_id(root, 1, &id);
        assert_eq!(lookup(root), Some(id));
        // A newer version keeps its identity (the app salvages it too).
        write_id(root, 99, &id);
        assert_eq!(lookup(root), Some(id));
        std::fs::write(root.join(".kodare/project.json"), "{ not json").unwrap();
        assert_eq!(lookup(root), None);
        assert_eq!(std::fs::read_dir(root.join(".kodare")).unwrap().count(), 1);
    }

    #[test]
    fn lookup_refuses_links() {
        use crate::platform::os::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let other = tmp.path().join("other");
        std::fs::create_dir_all(other.join(".kodare")).unwrap();
        let id = uuid::Uuid::from_u128(9);
        write_id(&other, 1, &id);
        assert_eq!(lookup(&other), Some(id));

        let linked_dir = tmp.path().join("a");
        std::fs::create_dir(&linked_dir).unwrap();
        symlink(other.join(".kodare"), linked_dir.join(".kodare")).unwrap();
        assert_eq!(lookup(&linked_dir), None);

        let linked_file = tmp.path().join("b");
        std::fs::create_dir_all(linked_file.join(".kodare")).unwrap();
        symlink(
            other.join(".kodare/project.json"),
            linked_file.join(".kodare/project.json"),
        )
        .unwrap();
        assert_eq!(lookup(&linked_file), None);
    }
}
