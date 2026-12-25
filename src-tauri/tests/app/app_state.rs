//! `app.json`.

use std::fs;

use kodare_lib::app_state::{AppSession, AppState, AppStateStore};
use kodare_lib::error::AppError;

use crate::support;

fn session(state: AppState) -> AppSession {
    AppSession {
        projects: state.projects,
        active: state.active,
        recent: state.recent,
    }
}

#[test]
fn a_file_that_could_not_be_preserved_is_never_overwritten_later() {
    // The rename fails while the directory is read-only; a save after the
    // directory becomes writable again must still be refused.
    if !support::need_not_root() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.json");
    fs::write(&path, "{ corrupt").unwrap();
    let store = AppStateStore::default();
    kodare_core::platform::os::set_mode(dir.path(), 0o555).unwrap();
    let loaded = store.load(Some(dir.path()));
    kodare_core::platform::os::set_mode(dir.path(), 0o755).unwrap();
    assert!(loaded.notices[0].contains("will not be overwritten"));
    assert!(matches!(
        store.save_session(dir.path(), session(AppState::default())),
        Err(AppError::NotWritable(_))
    ));
    assert!(matches!(
        store.save(dir.path()),
        Err(AppError::NotWritable(_))
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ corrupt");
    // A session saved before any load still respects it: the store checks the file on demand, so a save can
    // never skip the protection.
    kodare_core::platform::os::set_mode(dir.path(), 0o555).unwrap();
    let fresh = AppStateStore::default();
    let result = fresh.save_session(dir.path(), session(AppState::default()));
    kodare_core::platform::os::set_mode(dir.path(), 0o755).unwrap();
    assert!(matches!(result, Err(AppError::NotWritable(_))));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ corrupt");
}
