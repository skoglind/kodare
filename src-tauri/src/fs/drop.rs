//! External drops (AC-M3-30, REQ-EXP-12, ADR-0015, D-033): files dropped from the system file manager are copied
//! into the project without the webview ever handling an outside path.
//!
//! The backend handles the main window's native drag-and-drop events. Enter / over / leave are forwarded as logical
//! positions (so the frontend can highlight the folder under the pointer); a drop stores the absolute paths under a
//! random, single-use token valid for 60 s and hands the frontend only the token, display names and position. The
//! frontend then calls `fs_import_drop(id, token, toDir)` with a relative, guarded target folder — or `drop_discard`
//! when the drop missed the tree. A new drop replaces an unused older one.
//!
//! Only drags from other applications count: wry reports any drag carrying `text/uri-list`, also one started inside
//! our own webview (a dragged `<a href="file:///…">`), which would let a page script obtain a token for a path the
//! user never dropped. Drags that begin in the webview are therefore ignored (F-T-M3-03-01).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kodare_core::platform::sys::{self, AsFd};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{DragDropEvent, Manager, Runtime, Window};

use super::beneath;
use super::guard::{
    beneath_error, refuse_kodare_target, resolve_in_root, select_root, shown, Access, RootKind,
};
use super::ops::{copy_tree_with, count_tree, Budget, CopyError, MAX_COPY_ENTRIES};
use super::relpath;
use crate::error::{AppError, AppResult};
use kodare_core::decisions::protect::Protected;
use kodare_core::platform::os::Canonical;

/// How long a drop's token can be used.
pub const TOKEN_TTL: Duration = Duration::from_secs(60);
/// Progress messages are sent at most this often.
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

/// A position in CSS (logical) pixels of the webview.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// The event's position as CSS pixels. On Linux wry passes GTK widget coordinates, which are already logical (unscaled)
/// and only labelled `PhysicalPosition` by Tauri — dividing by the scale factor would point at the wrong folder at
/// 200 % (F-T-M3-03-02).
pub fn css_point(x: f64, y: f64) -> Point {
    Point { x, y }
}

/// What the drop channel carries.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DropMessage {
    /// Files are dragged over the window (no names: the drag may be on its way to another application,
    /// F-T-M3-03-06).
    Enter {
        position: Point,
    },
    Over {
        position: Point,
    },
    Leave,
    /// Files were dropped; `token` imports them.
    Drop {
        token: String,
        names: Vec<String>,
        position: Point,
    },
    /// An import in progress: `copied` of `total` entries.
    Progress {
        token: String,
        copied: u64,
        total: u64,
    },
}

/// The pending drop: one at a time.
#[derive(Default)]
pub struct DropTokens {
    pending: Option<(String, Vec<PathBuf>, Instant)>,
}

impl DropTokens {
    /// Stores `paths` under a new token (replacing an unused older drop) and returns it.
    pub fn record(&mut self, paths: Vec<PathBuf>, now: Instant) -> String {
        let token = uuid::Uuid::new_v4().simple().to_string();
        self.pending = Some((token.clone(), paths, now));
        token
    }

    /// The paths of `token`, once: unknown, used, replaced and expired tokens are refused.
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

    /// Forgets `token` (the drop missed the tree).
    pub fn discard(&mut self, token: &str) {
        if self.pending.as_ref().is_some_and(|(t, _, _)| t == token) {
            self.pending = None;
        }
    }
}

/// Backend state: the pending drop and the frontend's channel.
#[derive(Default)]
pub struct Drops {
    tokens: Mutex<DropTokens>,
    listener: Mutex<Option<Channel<DropMessage>>>,
    /// A drag started inside our webview is in progress: its "drop" is not a drop from the file manager.
    internal_drag: AtomicBool,
}

impl Drops {
    pub fn listen(&self, channel: Channel<DropMessage>) {
        *self
            .listener
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(channel);
    }

    /// A (re)loading page has no listener until it calls `drop_listen` again.
    pub fn page_loading(&self) {
        *self
            .listener
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        self.tokens
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pending = None;
    }

    fn send(&self, message: DropMessage) {
        if let Some(channel) = self
            .listener
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
        {
            let _ = channel.send(message);
        }
    }

    pub fn take(&self, token: &str) -> AppResult<Vec<PathBuf>> {
        self.tokens
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take(token, Instant::now())
    }

    pub fn discard(&self, token: &str) {
        self.tokens
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .discard(token);
    }
}

impl Drops {
    /// A drag began (`true`) or ended (`false`) in our own webview.
    pub fn set_internal_drag(&self, active: bool) {
        self.internal_drag.store(active, Ordering::SeqCst);
    }

    pub fn internal_drag(&self) -> bool {
        self.internal_drag.load(Ordering::SeqCst)
    }
}

/// Watches drags that start in the main webview (GTK `drag-begin` / `drag-end` / `drag-failed` on the WebKitWebView),
/// so `on_drag_drop` can ignore them (F-T-M3-03-01). If that is impossible, external drops are disabled.
pub fn watch_internal_drags<R: Runtime>(window: &tauri::WebviewWindow<R>) {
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

/// The main window's native drag-and-drop events (wired in `window::on_window_event`).
pub fn on_drag_drop<R: Runtime>(window: &Window<R>, event: &DragDropEvent) {
    let drops = window.state::<Drops>();
    if drops.internal_drag() {
        return; // a drag from our own page, not from the file manager
    }
    match event {
        DragDropEvent::Enter { position, .. } => drops.send(DropMessage::Enter {
            position: css_point(position.x, position.y),
        }),
        DragDropEvent::Over { position } => drops.send(DropMessage::Over {
            position: css_point(position.x, position.y),
        }),
        DragDropEvent::Leave => drops.send(DropMessage::Leave),
        DragDropEvent::Drop { paths, position } => {
            if paths.is_empty() {
                return;
            }
            let token = drops
                .tokens
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .record(paths.clone(), Instant::now());
            drops.send(DropMessage::Drop {
                token,
                names: names(paths),
                position: css_point(position.x, position.y),
            });
        }
        _ => {}
    }
}

/// What an import did.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Wire paths of the copies.
    pub copied: Vec<String>,
    /// One message per item that was not copied (e.g. the name exists).
    pub failed: Vec<String>,
}

/// Copies the dropped `sources` (absolute, recorded by the backend) into directory `to_dir` of `root`: never
/// overwriting, links copied as links, folders recursively; refused above 10 000 entries / 1 GiB in total.
pub fn import(
    root: &Path,
    to_dir: &Path,
    sources: &[PathBuf],
    progress: &mut dyn FnMut(u64, u64),
) -> AppResult<ImportResult> {
    import_protected(root, to_dir, sources, &Protected::none(), progress)
}

/// [`import`] that copies no item with a protocol file's name into the decisions folder `protected` names (T-M6-08,
/// F-M6-03): such an item is listed as failed with the reason.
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
    // A drop is a copy: not directly into `.kodare/` or its `prompts/` (TASK-000084).
    refuse_kodare_target(root, &dest)?;
    let to = beneath::open_dir(root, &dest).map_err(|e| beneath_error(to_dir, e))?;
    let Some((total, _)) = count_tree(sources) else {
        return Err(AppError::TooLarge(format!(
            "the dropped items have more than {MAX_COPY_ENTRIES} entries or 1 GiB; nothing was copied"
        )));
    };
    // The caps also hold while copying: sources that grow, or reach the target by another path, stop there
    // (F-T-M3-03-03).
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
        // A folder dropped into itself (or below itself) would copy forever.
        if meta.is_dir() && src.canonical().is_ok_and(|c| dest.starts_with(c)) {
            failed.push(format!("{label}: cannot be copied into itself"));
            continue;
        }
        // The source's folder as dropped (outside the root, recorded by the backend); the target opened beneath the
        // root (J16).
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
    Ok(ImportResult { copied, failed })
}

/// Registers the frontend's receiver for drag positions and drops.
#[tauri::command]
pub fn drop_listen(drops: tauri::State<'_, Drops>, on_drop: Channel<DropMessage>) {
    drops.listen(on_drop);
}

/// Forgets a drop the frontend will not import (it missed the tree).
#[tauri::command]
pub fn drop_discard(drops: tauri::State<'_, Drops>, token: String) {
    drops.discard(&token);
}

/// Copies the files of drop `token` into directory `toDir` of project `id` (relative, guarded) under `root` (absent:
/// the project; `aiWorkspace`: the AI workspace outside it, which must be `ok`, T-M5-07). The sources are the ones the
/// backend recorded; the frontend never names one (AC-M3-09 exception, REQ-SEC-03).
#[tauri::command]
pub async fn fs_import_drop<R: Runtime>(
    app: tauri::AppHandle<R>,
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
    tauri::async_runtime::spawn_blocking(move || {
        let drops = app.state::<Drops>();
        // The AI workspace outside the project is resolved now and must be `ok` (T-M5-07, D-114).
        let status = crate::aiws::resolve_for(&root, &project_id);
        let base = select_root(&root, kind, Access::Write, || status.clone())?;
        let protected = Protected::of(&root, kind, &status);
        import_protected(
            &base,
            &to_dir,
            &sources,
            &protected,
            &mut |copied, total| {
                drops.send(DropMessage::Progress {
                    token: token.clone(),
                    copied,
                    total,
                });
            },
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("the copy failed: {e}")))?
}
