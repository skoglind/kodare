//! `search_start` and `search_cancel`. A project has at most one search: starting another cancels
//! it. Each runs on its own thread and streams [`SearchMessage`]s over its channel.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::ipc::Channel;
use tauri::State;

use super::{compile, run, scope_in, Query, SearchMessage, UnsavedText};
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;

/// Its id and cancel flag.
type Active = (String, Arc<AtomicBool>);

/// By project id.
#[derive(Default, Clone)]
pub struct Searches {
    active: Arc<Mutex<HashMap<String, Active>>>,
}

impl Searches {
    /// Cancels the project's previous one.
    pub fn begin(&self, project: &str) -> (String, Arc<AtomicBool>) {
        let search_id = uuid::Uuid::new_v4().to_string();
        let cancel = Arc::new(AtomicBool::new(false));
        let previous =
            lock(&self.active).insert(project.to_owned(), (search_id.clone(), cancel.clone()));
        if let Some((_, old)) = previous {
            old.store(true, Ordering::Relaxed);
        }
        (search_id, cancel)
    }

    /// For a refused new query or a closed project.
    pub fn cancel_project(&self, project: &str) {
        if let Some((_, flag)) = lock(&self.active).remove(project) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// An unknown id is ignored: it may have finished.
    pub fn cancel(&self, search_id: &str) {
        let active = lock(&self.active);
        if let Some((_, flag)) = active.values().find(|(id, _)| id == search_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Unless a newer one replaced it.
    pub fn finish(&self, project: &str, search_id: &str) {
        let mut active = lock(&self.active);
        if active.get(project).is_some_and(|(id, _)| id == search_id) {
            active.remove(project);
        }
    }
}

/// Returns the search id; hits and the final `done` arrive on `on_hits`. `scope`: the wire path of
/// the folder searched; absent or empty: the whole project.
#[tauri::command]
pub async fn search_start(
    registry: State<'_, Registry>,
    searches: State<'_, Searches>,
    id: String,
    query: Query,
    scope: Option<String>,
    unsaved: Vec<UnsavedText>,
    on_hits: Channel<SearchMessage>,
) -> AppResult<String> {
    // Also when the new query is refused below.
    searches.cancel_project(&id);
    let root = registry.root(&id)?;
    let pattern = compile(&query)?;
    let scope = scope_in(&root, scope.as_deref().unwrap_or(""))?;
    let searches = searches.inner().clone();
    let (search_id, cancel) = searches.begin(&id);
    let thread_search_id = search_id.clone();
    std::thread::Builder::new()
        .name("kodare-search".into())
        .spawn(move || {
            let exclude = crate::files::commands::exclude_for(&root);
            let mut send = |message| {
                let _ = on_hits.send(message);
            };
            run(
                &root, &scope, &pattern, &exclude, &unsaved, &cancel, &mut send,
            );
            searches.finish(&id, &thread_search_id);
        })
        .map_err(|e| AppError::Io(format!("could not start the search: {e}")))?;
    Ok(search_id)
}

/// Takes only the search id, no project.
#[tauri::command]
pub fn search_cancel(searches: State<'_, Searches>, search_id: String) {
    searches.cancel(&search_id);
}
