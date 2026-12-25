//! A project's `.kodare/` folder: its creation, `project.json`, `.gitignore`, the Kodare layout and
//! the read-only [`lookup`].

pub mod gitignore;
pub mod held;
pub mod layout;
pub mod registry;
pub mod state;

use std::path::Path;

use crate::persist::{read_json_file, Source};

/// The UUID in its `.kodare/project.json`.
pub type ProjectId = uuid::Uuid;

/// Read without creating, moving or writing anything. None: no usable id, or `.kodare/` or the file
/// is a link. A newer version still names the identity the app keeps.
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
    use crate::platform::os::symlink;

    /// The project's ID is what trust is given to.
    #[test]
    fn a_project_is_known_by_its_own_file_and_not_through_a_link() {
        let tmp = tempfile::tempdir().unwrap();
        let [real, folder, file] = ["real", "folder", "file"].map(|n| tmp.path().join(n));
        std::fs::create_dir_all(real.join(".kodare")).unwrap();
        std::fs::create_dir_all(file.join(".kodare")).unwrap();
        std::fs::create_dir(&folder).unwrap();
        let id = uuid::Uuid::from_u128(9);
        let project = real.join(".kodare/project.json");
        std::fs::write(&project, format!(r#"{{"version":1,"projectId":"{id}"}}"#)).unwrap();
        symlink(real.join(".kodare"), folder.join(".kodare")).unwrap();
        symlink(&project, file.join(".kodare/project.json")).unwrap();
        assert_eq!(lookup(&real), Some(id));
        assert_eq!((lookup(&folder), lookup(&file)), (None, None));
    }
}
