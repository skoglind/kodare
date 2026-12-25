//! Hooks on WKWebView.
//! - wry's view answers every drag itself as a file drop, so an HTML drag never reached the page
//!   and a dragged `<a href="file:///…">` would count as a file from outside. AppKit's
//!   `draggingSource` is set only for a drag that started in this application: the class's four
//!   drag methods are wrapped, and such a drag goes to WKWebView's own ones.
//! - The web process's end reaches the navigation delegate, which is wry's; Tauri passes it on.
//!   There is no reason, and no public signal for a hang.

use kodare_core::sync::lock;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{msg_send, sel};
use tauri::WebviewWindow;

type Dragging = Box<dyn Fn(bool) + Send>;

/// By the view's address.
static DRAGGING: Mutex<Vec<(usize, Dragging)>> = Mutex::new(Vec::new());

/// What a wrapped drag method chooses between.
#[derive(Clone, Copy)]
struct Pair {
    /// wry's: Tauri's file drops.
    own: Imp,
    /// WKWebView's: the page's HTML drag and drop.
    page: Imp,
}

/// Set once, by the first [`watch_drags`].
struct Wrapped {
    entered: Pair,
    updated: Pair,
    perform: Pair,
    exited: Pair,
}

static WRAPPED: OnceLock<Result<Wrapped, String>> = OnceLock::new();

/// `info`: an `NSDraggingInfo`.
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
    let callbacks = lock(&DRAGGING);
    if let Some((_, dragging)) = callbacks.iter().find(|(v, _)| *v == view as usize) {
        dragging(internal);
    }
}

/// The page's for a drag from this application, else wry's.
fn chosen(pick: fn(&Wrapped) -> Pair, internal: bool) -> Option<Imp> {
    let wrapped = WRAPPED.get()?.as_ref().ok()?;
    let pair = pick(wrapped);
    Some(if internal { pair.page } else { pair.own })
}

type OperationFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize;
type BoolFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool;
type VoidFn = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);
/// Safe to call: the wrappers check their arguments.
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
    // Only a method of wry's class itself: replacing WKWebView's would make the page's path call
    // the wrapper.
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

/// Wraps the four drag methods, once.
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

/// Reported before wry hands the event on, so the drop gate knows in time. Should wrapping wry's
/// class fail (another wry), `dragging(true)` is called once and stays: dropping files is off. The
/// error: the view cannot be reached.
pub fn watch_drags(
    window: &WebviewWindow,
    dragging: impl Fn(bool) + Clone + Send + 'static,
) -> tauri::Result<()> {
    window.with_webview(move |platform| {
        let view = platform.inner().cast::<AnyObject>();
        match WRAPPED.get_or_init(|| wrap_class(view)) {
            Ok(_) => lock(&DRAGGING)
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

/// By window label.
static TERMINATED: Mutex<Option<HashMap<String, Terminated>>> = Mutex::new(None);

/// `terminated` gets "terminated"; `responsive` and `unwatchable` are never called.
pub fn watch_web_process(
    window: &WebviewWindow,
    terminated: impl Fn(&str) + Send + 'static,
    _responsive: impl Fn(bool) + Send + 'static,
    _unwatchable: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    lock(&TERMINATED)
        .get_or_insert_with(HashMap::new)
        .insert(window.label().to_owned(), Box::new(terminated));
    Ok(())
}

/// Tauri's `on_web_content_process_terminate`, on the main thread.
pub fn web_process_terminated(label: &str) {
    let callbacks = lock(&TERMINATED);
    if let Some(terminated) = callbacks.as_ref().and_then(|c| c.get(label)) {
        terminated("terminated");
    }
}
