//! Every few seconds the usage rules are put to the account's figures (`kodare_terminals::usage_tick`), and each Claude
//! terminal's hook is told what is in force.

use std::collections::BTreeSet;

use kodare_core::every::every;
use kodare_core::time::now_ms;
use tauri::{AppHandle, Manager, State};

use crate::app_state::AppStateStore;
use crate::computer::Computer;
use crate::error::AppResult;
use crate::project::registry::Registry;
use crate::terminals::Terminals;

pub use kodare_terminals::usage_control::*;
use kodare_terminals::usage_tick::{Keeper, Open, TICK};

pub(crate) fn open_projects(registry: &Registry) -> BTreeSet<String> {
    registry
        .roots()
        .into_iter()
        .filter_map(|(id, _)| Some(registry.project_id(&id).ok()?.to_string()))
        .collect()
}

pub(crate) fn project(registry: &Registry, id: &str) -> AppResult<Open> {
    Ok(Open {
        id: id.to_owned(),
        uuid: registry.project_id(id)?,
        root: registry.root(id)?,
    })
}

fn keeper<'a>(
    terminals: &'a State<Terminals>,
    control: &'a State<UsageControl>,
    computer: &'a State<Computer>,
) -> Keeper<'a> {
    Keeper {
        terminals,
        control,
        computer,
        now: now_ms(),
    }
}

pub(crate) fn look(app: &AppHandle, id: &str) -> AppResult<UsageControlView> {
    let registry = app.state::<Registry>();
    let (terminals, control, computer) = (app.state(), app.state(), app.state());
    keeper(&terminals, &control, &computer).look(
        &project(&registry, id)?,
        &open_projects(&registry),
        || registry.root(id).map(|_| ()),
    )
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(TICK);
        every(
            "the usage rules",
            TICK,
            || true,
            || {
                let registry = app.state::<Registry>();
                let shown = app.state::<AppStateStore>().active_root();
                let shown = registry
                    .roots()
                    .into_iter()
                    .find(|(_, root)| Some(root) == shown.as_ref())
                    .map(|(id, _)| id);
                let (terminals, control, computer) = (app.state(), app.state(), app.state());
                keeper(&terminals, &control, &computer).tick(
                    &open_projects(&registry),
                    shown.as_deref(),
                    |id| project(&registry, id).ok(),
                );
            },
        );
    });
}
