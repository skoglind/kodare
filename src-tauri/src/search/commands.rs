//! `search_start` / `search_cancel` (AC-M3-31). Each project has at most one active search: starting another cancels
//! the previous one. A search runs on its own thread and streams [`SearchMessage`]s over its channel.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::ipc::Channel;
use tauri::State;

use super::{compile, run_within, scope_in, SearchMessage};
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;

/// A running search: its id and cancel flag.
type Active = (String, Arc<AtomicBool>);

/// Active searches by project id.
#[derive(Default, Clone)]
pub struct Searches {
    active: Arc<Mutex<HashMap<String, Active>>>,
}

impl Searches {
    /// Registers a new search for `project`, cancelling the project's previous one.
    pub fn begin(&self, project: &str) -> (String, Arc<AtomicBool>) {
        let search_id = uuid::Uuid::new_v4().to_string();
        let cancel = Arc::new(AtomicBool::new(false));
        let previous = self
            .active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(project.to_owned(), (search_id.clone(), cancel.clone()));
        if let Some((_, old)) = previous {
            old.store(true, Ordering::Relaxed);
        }
        (search_id, cancel)
    }

    /// Cancels the project's running search, if any (a refused new query, a closed project) (F-T-M3-04-07/-08).
    pub fn cancel_project(&self, project: &str) {
        if let Some((_, flag)) = self
            .active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(project)
        {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Cancels search `search_id` (unknown ids are ignored: it may have finished).
    pub fn cancel(&self, search_id: &str) {
        let active = self
            .active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((_, flag)) = active.values().find(|(id, _)| id == search_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Forgets a finished search (unless a newer one replaced it).
    pub fn finish(&self, project: &str, search_id: &str) {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if active.get(project).is_some_and(|(id, _)| id == search_id) {
            active.remove(project);
        }
    }
}

/// Starts a content search over project `id`; returns its search id. Hits and the final `done` arrive on `on_hits`.
/// `scope`: the wire path of the project folder searched (absent or empty = the whole project, TASK-000102); one that
/// is not a folder inside the project is refused.
#[tauri::command]
pub async fn search_start(
    registry: State<'_, Registry>,
    searches: State<'_, Searches>,
    id: String,
    query: String,
    show_excluded: bool,
    scope: Option<String>,
    on_hits: Channel<SearchMessage>,
) -> AppResult<String> {
    // A new query always ends the previous one, also when it is refused below (REQ-SRCH-03).
    searches.cancel_project(&id);
    let root = registry.root(&id)?;
    let re = compile(&query)?;
    let scope = scope_in(&root, scope.as_deref().unwrap_or(""))?;
    let searches = searches.inner().clone();
    let (search_id, cancel) = searches.begin(&id);
    let thread_search_id = search_id.clone();
    std::thread::Builder::new()
        .name("kodare-search".into())
        .spawn(move || {
            let (exclude, include_ignored) = crate::fs::commands::search_filter_for(&root);
            run_within(
                &root,
                &scope,
                &re,
                crate::fs::walk::Filter {
                    exclude: &exclude,
                    show_excluded,
                    include_ignored,
                },
                &cancel,
                &mut |message| {
                    let _ = on_hits.send(message);
                },
            );
            searches.finish(&id, &thread_search_id);
        })
        .map_err(|e| AppError::Io(format!("could not start the search: {e}")))?;
    Ok(search_id)
}

/// Stops a running search (AC-M3-31); takes only the search id (AC-M3-09 exception).
#[tauri::command]
pub fn search_cancel(searches: State<'_, Searches>, search_id: String) {
    searches.cancel(&search_id);
}
