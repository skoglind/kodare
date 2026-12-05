//! Hooks on the web view on macOS (TASK-000023, TASK-000122, PLAT-13): WKWebView has neither of the GTK signals the
//! Linux module uses, so each hook takes macOS's own way.
//!
//! - Drags that start in Kodare's own page ([`watch_drags`]). wry's `WryWebView` (a WKWebView subclass) answers every
//!   drag itself as a file drop for Tauri — so an HTML drag inside the page never reached the page, and a dragged
//!   `<a href="file:///…">` would count as a file from outside (F-T-M3-03-01). AppKit says where a drag comes from:
//!   `draggingSource` is set only when the drag started in this application. The class's four drag methods
//!   (`draggingEntered:`, `draggingUpdated:`, `performDragOperation:`, `draggingExited:`) are wrapped once: a drag
//!   from this application goes to WKWebView's own methods (the page's HTML drag and drop), and `dragging(true)` is
//!   reported; any other goes to wry's (Tauri's drop events), with `dragging(false)` — at each `draggingEntered:`
//!   and drop, before wry hands the event on, so the drop gate (`fs::drop`) knows before the event arrives.
//! - The web process's end ([`watch_web_process`]): WKWebView tells its navigation delegate
//!   (`webViewWebContentProcessDidTerminate:`), which is wry's; Tauri passes it on to the builder's
//!   `on_web_content_process_terminate` hook, which `lib.rs` points at [`web_process_terminated`]. WebKit gives no
//!   reason ("terminated" is reported). Responsiveness has no public signal on WKWebView: `responsive` is never
//!   called.
//!
//! Not run on a Mac yet (built and checked without one).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock, PoisonError};

use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{msg_send, sel};
use tauri::{Runtime, WebviewWindow};

type Dragging = Box<dyn Fn(bool) + Send>;

/// The callbacks of the watched views, by the view's address.
static DRAGGING: Mutex<Vec<(usize, Dragging)>> = Mutex::new(Vec::new());

/// The implementations a wrapped drag method chooses between.
#[derive(Clone, Copy)]
struct Pair {
    /// wry's (Tauri's file drops).
    own: Imp,
    /// WKWebView's (the page's HTML drag and drop).
    page: Imp,
}

/// The four wrapped drag methods (set once, by the first [`watch_drags`]).
struct Wrapped {
    entered: Pair,
    updated: Pair,
    perform: Pair,
    exited: Pair,
}

static WRAPPED: OnceLock<Result<Wrapped, String>> = OnceLock::new();

/// Whether the drag `info` (an `NSDraggingInfo`) started in this application.
fn from_this_app(info: *mut AnyObject) -> bool {
    if info.is_null() {
        return false;
    }
    // SAFETY: `info` is the NSDraggingInfo AppKit passed to the drag method; `draggingSource` returns an object or
    // nil ("nil if the source is not in the same application as the destination").
    let source: *mut AnyObject = unsafe { msg_send![info, draggingSource] };
    !source.is_null()
}

/// Tells the view's callback, if it has one.
fn report(view: *mut AnyObject, internal: bool) {
    let callbacks = DRAGGING.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((_, dragging)) = callbacks.iter().find(|(v, _)| *v == view as usize) {
        dragging(internal);
    }
}

/// The implementation for this drag: the page's for one from this application, else wry's.
fn chosen(pick: fn(&Wrapped) -> Pair, internal: bool) -> Option<Imp> {
    let wrapped = WRAPPED.get()?.as_ref().ok()?;
    let pair = pick(wrapped);
    Some(if internal { pair.page } else { pair.own })
}

type OperationFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize;
type BoolFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool;
type VoidFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);
/// The wrappers' own types (safe to call: they check their arguments).
type OperationWrapper = extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize;
type BoolWrapper = extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool;
type VoidWrapper = extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);

/// `- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)info`, wrapped.
extern "C-unwind" fn entered(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) -> usize {
    let internal = from_this_app(info);
    report(this, internal);
    match chosen(|w| w.entered, internal) {
        // SAFETY: the method's own implementation (wry's or WKWebView's), called with its own arguments.
        Some(imp) => unsafe { std::mem::transmute::<Imp, OperationFn>(imp)(this, cmd, info) },
        None => 0,
    }
}

/// `- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)info`, wrapped.
extern "C-unwind" fn updated(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) -> usize {
    match chosen(|w| w.updated, from_this_app(info)) {
        // SAFETY: as in `entered`.
        Some(imp) => unsafe { std::mem::transmute::<Imp, OperationFn>(imp)(this, cmd, info) },
        None => 0,
    }
}

/// `- (BOOL)performDragOperation:(id<NSDraggingInfo>)info`, wrapped.
extern "C-unwind" fn perform(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) -> Bool {
    let internal = from_this_app(info);
    report(this, internal);
    match chosen(|w| w.perform, internal) {
        // SAFETY: as in `entered`.
        Some(imp) => unsafe { std::mem::transmute::<Imp, BoolFn>(imp)(this, cmd, info) },
        None => Bool::NO,
    }
}

/// `- (void)draggingExited:(id<NSDraggingInfo>)info`, wrapped.
extern "C-unwind" fn exited(this: *mut AnyObject, cmd: Sel, info: *mut AnyObject) {
    if let Some(imp) = chosen(|w| w.exited, from_this_app(info)) {
        // SAFETY: as in `entered`.
        unsafe { std::mem::transmute::<Imp, VoidFn>(imp)(this, cmd, info) }
    }
}

/// Wraps `sel` of `class` (wry's view class) with `wrapper`; the pair of what it chooses between.
///
/// # Safety
///
/// `wrapper` must have the method's signature.
unsafe fn wrap(class: &AnyClass, sel: Sel, wrapper: Imp) -> Result<Pair, String> {
    let name = sel.name().to_string_lossy();
    let page = class
        .superclass()
        .and_then(|s| s.instance_method(sel))
        .ok_or_else(|| format!("WKWebView has no {name}"))?
        .implementation();
    let method = class
        .instance_method(sel)
        .ok_or_else(|| format!("{} has no {name}", class.name().to_string_lossy()))?;
    // Only a method of wry's class itself: replacing WKWebView's would make the page's path call the wrapper.
    if method.implementation() as usize == page as usize {
        return Err(format!(
            "{} does not override {name}",
            class.name().to_string_lossy()
        ));
    }
    // SAFETY: the caller's.
    let own = unsafe { method.set_implementation(wrapper) };
    Ok(Pair { own, page })
}

/// Wraps the four drag methods of `view`'s class, once (see the module).
fn wrap_class(view: *mut AnyObject) -> Result<Wrapped, String> {
    if view.is_null() {
        return Err("no web view".into());
    }
    // SAFETY: `view` is the window's live WKWebView (Tauri's `inner()`), used on the main thread.
    let class: &AnyClass = unsafe { &*view }.class();
    let entered: OperationWrapper = entered;
    let updated: OperationWrapper = updated;
    let perform: BoolWrapper = perform;
    let exited: VoidWrapper = exited;
    // SAFETY: each wrapper has its method's signature (NSDraggingDestination); a function pointer has an IMP's size.
    unsafe {
        Ok(Wrapped {
            entered: wrap(
                class,
                sel!(draggingEntered:),
                std::mem::transmute::<OperationWrapper, Imp>(entered),
            )?,
            updated: wrap(
                class,
                sel!(draggingUpdated:),
                std::mem::transmute::<OperationWrapper, Imp>(updated),
            )?,
            perform: wrap(
                class,
                sel!(performDragOperation:),
                std::mem::transmute::<BoolWrapper, Imp>(perform),
            )?,
            exited: wrap(
                class,
                sel!(draggingExited:),
                std::mem::transmute::<VoidWrapper, Imp>(exited),
            )?,
        })
    }
}

/// Calls `dragging(true)` when a drag from this application enters `window`'s web view or is dropped there, and
/// `dragging(false)` for any other drag; drags from this application go to the page (see the module). The error: the
/// view cannot be reached. Should wrapping wry's class fail (another wry), `dragging(true)` is called once and stays:
/// dropping files is off, as before, and the log says why.
pub fn watch_drags<R: Runtime>(
    window: &WebviewWindow<R>,
    dragging: impl Fn(bool) + Clone + Send + 'static,
) -> tauri::Result<()> {
    window.with_webview(move |platform| {
        let view = platform.inner().cast::<AnyObject>();
        match WRAPPED.get_or_init(|| wrap_class(view)) {
            Ok(_) => DRAGGING
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push((view as usize, Box::new(dragging))),
            Err(e) => {
                crate::diag_warn!(
                    "drop",
                    "kodare: cannot wrap the web view's drag methods; dropping files is disabled: {e}"
                );
                dragging(true);
            }
        }
    })
}

type Terminated = Box<dyn Fn(&str) + Send>;

/// The watched windows' callbacks, by label.
static TERMINATED: Mutex<Option<HashMap<String, Terminated>>> = Mutex::new(None);

/// Watches `window`'s web content process: `terminated` gets "terminated" each time it ends (see the module).
/// `responsive` is never called (no signal), `unwatchable` neither.
pub fn watch_web_process<R: Runtime>(
    window: &WebviewWindow<R>,
    terminated: impl Fn(&str) + Send + 'static,
    _responsive: impl Fn(bool) + Send + 'static,
    _unwatchable: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    TERMINATED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get_or_insert_with(HashMap::new)
        .insert(window.label().to_owned(), Box::new(terminated));
    Ok(())
}

/// The web content process of the web view `label` ended (Tauri's `on_web_content_process_terminate`, main thread).
pub fn web_process_terminated(label: &str) {
    let callbacks = TERMINATED.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(terminated) = callbacks.as_ref().and_then(|c| c.get(label)) {
        terminated("terminated");
    }
}
