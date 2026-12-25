//! The private folders with copies of the user's text, drafts and backups, and each one's messages.

use std::io::ErrorKind;
use std::path::Path;

use kodare_core::files;

use crate::error::{AppError, AppResult};

/// The words of the messages: `noun` names an I/O error (`draft <path>: ...`), `folder` the refusal
/// (`the drafts folder <path> is not ...`), `consequence` ends it.
pub struct PrivateFolders {
    pub noun: &'static str,
    pub folder: &'static str,
    pub consequence: &'static str,
}

impl PrivateFolders {
    pub fn io(&self, what: &Path, e: std::io::Error) -> AppError {
        AppError::Io(format!("{} {}: {e}", self.noun, what.display()))
    }

    /// A real folder, not a link, of this user, closed to others.
    pub fn check(&self, dir: &Path) -> AppResult<()> {
        self.named(dir, files::check_private_dir(dir))
    }

    /// Creates it 0700 when missing, and checks it.
    pub fn create(&self, dir: &Path) -> AppResult<()> {
        self.named(dir, files::require_private_dir(dir))
    }

    fn named(&self, dir: &Path, done: std::io::Result<()>) -> AppResult<()> {
        done.map_err(|e| match e.kind() {
            ErrorKind::InvalidData => AppError::Io(format!(
                "{} {} is not a private folder of this user{}",
                self.folder,
                dir.display(),
                self.consequence
            )),
            _ => self.io(dir, e),
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    const KIND: PrivateFolders = PrivateFolders {
        noun: "x",
        folder: "the x folder",
        consequence: "; stop",
    };

    #[test]
    fn a_folder_open_to_others_is_refused_with_the_consequence() {
        let t = tempfile::tempdir().unwrap();
        let open = t.path().join("open");
        fs::create_dir(&open).unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o750)).unwrap();
        let err = KIND.create(&open).unwrap_err().to_string();
        assert!(
            err.contains("is not a private folder of this user; stop"),
            "{err}"
        );
        let err = KIND.check(&t.path().join("none")).unwrap_err().to_string();
        assert!(err.starts_with("x /"), "{err}");
    }
}
