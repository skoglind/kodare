//! Files dropped from the system's file manager are copied into the project without the page ever
//! handling an outside path: it gets a single-use token, the names and the position, and answers
//! with a relative, guarded target folder.
//!
//! Only drags from other applications count. wry reports any drag carrying `text/uri-list`, also
//! one started in our own page (a dragged `<a href="file:///…">`), which would let a page script
//! get a token for a path the user never dropped.

use kodare_core::sync::lock;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kodare_core::platform::sys::{self, AsFd};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{DragDropEvent, Manager, Window};

use super::change::Writable;
use crate::error::{AppError, AppResult};
use crate::fs::backup::Store;
use crate::fs::beneath;
use crate::fs::guard::{beneath_error, refuse_kodare_target, resolve_in_root, shown, RootKind};
use crate::fs::ops::{copy_tree_with, count_tree, Budget, CopyError, MAX_COPY_ENTRIES};
use crate::fs::relpath;
use kodare_core::decisions::protect::Protected;
use kodare_core::platform::os::Canonical;

pub const TOKEN_TTL: Duration = Duration::from_secs(60);
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

/// In CSS (logical) pixels of the web view.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// On Linux wry passes GTK widget coordinates, which are logical already and only labelled
/// `PhysicalPosition` by Tauri: dividing by the scale factor would point at the wrong folder at 200
/// %. Windows' are physical: drops are not turned on there.
fn css_point(x: f64, y: f64) -> Point {
    Point { x, y }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DropMessage {
    /// Without names: the drag may be on its way to another application.
    Enter {
        position: Point,
    },
    Over {
        position: Point,
    },
    Leave,
    /// `token` imports them.
    Drop {
        token: String,
        names: Vec<String>,
        position: Point,
    },
    Progress {
        token: String,
        copied: u64,
        total: u64,
    },
}

/// One at a time.
#[derive(Default)]
pub struct DropTokens {
    pending: Option<(String, Vec<PathBuf>, Instant)>,
}

impl DropTokens {
    /// Replaces an unused older drop; returns the new token.
    pub fn record(&mut self, paths: Vec<PathBuf>, now: Instant) -> String {
        let token = uuid::Uuid::new_v4().simple().to_string();
        self.pending = Some((token.clone(), paths, now));
        token
    }

    /// Once: an unknown, used, replaced or expired token is refused.
    pub fn take(&mut self, token: &str, now: Instant) -> AppResult<Vec<PathBuf>> {
        let refused = || {
            AppError::Invalid("the dropped files are no longer available; drop them again".into())
        };
        match self.pending.take() {
            Some((t, paths, at)) if t == token => {
                if now.duration_since(at) > TOKEN_TTL {
                    Err(refused())
                } else {
                    Ok(paths)
                }
            }
            other => {
                self.pending = other;
                Err(refused())
            }
        }
    }

    /// The drop missed the tree.
    pub fn discard(&mut self, token: &str) {
        if self.pending.as_ref().is_some_and(|(t, _, _)| t == token) {
            self.pending = None;
        }
    }
}

#[derive(Default)]
pub struct Drops {
    tokens: Mutex<DropTokens>,
    listener: Mutex<Option<Channel<DropMessage>>>,
    /// A drag that started in our own page: its drop is not one from the file manager.
    internal_drag: AtomicBool,
}

impl Drops {
    pub fn listen(&self, channel: Channel<DropMessage>) {
        *lock(&self.listener) = Some(channel);
    }

    /// Until the page calls `drop_listen` again.
    pub fn page_loading(&self) {
        *lock(&self.listener) = None;
        lock(&self.tokens).pending = None;
    }

    fn send(&self, message: DropMessage) {
        if let Some(channel) = lock(&self.listener).as_ref() {
            let _ = channel.send(message);
        }
    }

    pub fn take(&self, token: &str) -> AppResult<Vec<PathBuf>> {
        lock(&self.tokens).take(token, Instant::now())
    }

    pub fn discard(&self, token: &str) {
        lock(&self.tokens).discard(token);
    }

    pub fn set_internal_drag(&self, active: bool) {
        self.internal_drag.store(active, Ordering::SeqCst);
    }

    pub fn on_event(&self, event: &DragDropEvent) {
        if self.internal_drag.load(Ordering::SeqCst) {
            return; // from our own page, not the file manager
        }
        match event {
            DragDropEvent::Enter { position, .. } => self.send(DropMessage::Enter {
                position: css_point(position.x, position.y),
            }),
            DragDropEvent::Over { position } => self.send(DropMessage::Over {
                position: css_point(position.x, position.y),
            }),
            DragDropEvent::Leave => self.send(DropMessage::Leave),
            DragDropEvent::Drop { paths, position } => {
                if paths.is_empty() {
                    return;
                }
                let token = lock(&self.tokens).record(paths.clone(), Instant::now());
                self.send(DropMessage::Drop {
                    token,
                    names: names(paths),
                    position: css_point(position.x, position.y),
                });
            }
            _ => {}
        }
    }
}

/// Watches the drags that start in the main web view, so `on_drag_drop` can ignore them. Where that
/// is impossible, drops from outside are off.
pub fn watch_internal_drags(window: &tauri::WebviewWindow) {
    let app = window.app_handle().clone();
    let result = crate::platform::webview::watch_drags(window, move |active| {
        app.state::<Drops>().set_internal_drag(active)
    });
    if let Err(e) = result {
        crate::diag_warn!(
            "drop",
            "kodare: cannot watch drags in the window; dropping files is disabled: {e}"
        );
        window.state::<Drops>().set_internal_drag(true);
    }
}

fn names(paths: &[PathBuf]) -> Vec<String> {
    paths
        .iter()
        .map(|p| {
            p.file_name()
                .map_or_else(|| p.to_string_lossy(), |n| n.to_string_lossy())
                .into_owned()
        })
        .collect()
}

pub fn on_drag_drop(window: &Window, event: &DragDropEvent) {
    window.state::<Drops>().on_event(event);
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub copied: Vec<String>,
    /// One message per item that was not copied.
    pub failed: Vec<String>,
    /// The links in what was copied that could not be made there, as in [`crate::fs::ops::Copied`].
    pub left_out: Vec<String>,
}

/// `sources`: absolute, recorded by the backend. Never overwrites; links are copied as links,
/// folders recursively; refused over the limits of a copy.
///
/// An item with a protocol file's name is not copied into the decisions folder `protected` names:
/// it is listed as failed.
pub fn import_protected(
    root: &Path,
    to_dir: &Path,
    sources: &[PathBuf],
    protected: &Protected,
    progress: &mut dyn FnMut(u64, u64),
) -> AppResult<ImportResult> {
    let dest = resolve_in_root(root, to_dir)?;
    if !dest.is_dir() {
        return Err(AppError::NotADirectory(shown(to_dir)));
    }
    // A drop is a copy: not directly into `.kodare/` or its `prompts/`.
    refuse_kodare_target(root, &dest)?;
    let to = beneath::open_dir(root, &dest).map_err(|e| beneath_error(to_dir, e))?;
    let Some((total, _)) = count_tree(sources, MAX_COPY_ENTRIES) else {
        return Err(AppError::TooLarge(format!(
            "the dropped items have more than {MAX_COPY_ENTRIES} entries or 1 GiB; nothing was copied"
        )));
    };
    // The limits also hold while copying: sources that grow, or reach the target by another path,
    // stop there.
    let mut budget = Budget::default();
    let mut copied = Vec::new();
    let mut failed = Vec::new();
    let mut done = 0u64;
    let mut last = Instant::now();
    for src in sources {
        let name = match src.file_name() {
            Some(name) if src.is_absolute() => name.to_owned(),
            _ => {
                failed.push(format!("{}: not a file or folder", src.display()));
                continue;
            }
        };
        let label = name.to_string_lossy().into_owned();
        if protected.is_protocol_in(&dest, &name) {
            failed.push(format!(
                "{label}: {}",
                kodare_core::decisions::protect::REFUSED
            ));
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(src) else {
            failed.push(format!("{label}: no longer exists"));
            continue;
        };
        let t = meta.file_type();
        if !(t.is_dir() || t.is_file() || t.is_symlink()) {
            failed.push(format!("{label}: a special file cannot be copied"));
            continue;
        }
        if meta.is_dir() && src.canonical().is_ok_and(|c| dest.starts_with(c)) {
            failed.push(format!("{label}: cannot be copied into itself"));
            continue;
        }
        // The source's folder is as dropped, outside the root; the target is opened beneath the
        // root.
        let source_dir = src.parent().unwrap_or(Path::new("/"));
        let Ok(from) = beneath::open_path(source_dir, beneath::O_PATH | sys::O_DIRECTORY) else {
            failed.push(format!("{label}: no longer exists"));
            continue;
        };
        let result = copy_tree_with(
            from.as_fd(),
            &name,
            to.as_fd(),
            &name,
            &mut budget,
            &mut || {
                done += 1;
                if last.elapsed() >= PROGRESS_EVERY {
                    last = Instant::now();
                    progress(done, total);
                }
            },
        );
        match result {
            Ok(()) => copied.push(relpath::encode(&to_dir.join(&name))),
            Err(CopyError::TargetExists) => failed.push(format!("{label}: already exists")),
            Err(CopyError::Partial(e)) => failed.push(format!(
                "{label}: {e}; an incomplete copy was left in the folder"
            )),
            Err(CopyError::Io(e)) => failed.push(format!("{label}: {e}")),
        }
    }
    progress(done, total);
    Ok(ImportResult {
        copied,
        failed,
        left_out: budget.left_out(),
    })
}

#[tauri::command]
pub fn drop_listen(drops: tauri::State<'_, Drops>, on_drop: Channel<DropMessage>) {
    drops.listen(on_drop);
}

#[tauri::command]
pub fn drop_discard(drops: tauri::State<'_, Drops>, token: String) {
    drops.discard(&token);
}

/// The sources are the ones the backend recorded; the page never names one.
#[tauri::command]
pub async fn fs_import_drop(
    app: tauri::AppHandle,
    registry: tauri::State<'_, crate::project::registry::Registry>,
    id: String,
    token: String,
    to_dir: String,
    root: Option<RootKind>,
) -> AppResult<ImportResult> {
    let kind = root.unwrap_or_default();
    let root = registry.root(&id)?;
    let to_dir = relpath::decode(&to_dir)?;
    let project_id = registry.project_id(&id)?;
    let sources = app.state::<Drops>().take(&token)?;
    crate::proc::blocking(move || {
        let drops = app.state::<Drops>();
        let status = crate::aiws::resolve_for(&root, &project_id);
        let target = Writable::of(&root, kind, &status, Store::system())?;
        target.import(&to_dir, &sources, &mut |copied, total| {
            drops.send(DropMessage::Progress {
                token: token.clone(),
                copied,
                total,
            });
        })
    })
    .await?
}
