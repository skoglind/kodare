//! The system clipboard and the primary selection through GTK (REQ-TERM-05, REQ-TERM-06, D-021; moved here in
//! T-INV-84). GTK is already part of the Tauri stack, and the clipboard plugin does not offer the primary selection.
//! Both functions must run on the GTK main thread; `clipboard.rs` posts them there and waits with a timeout. A macOS
//! port has no primary selection.

use crate::clipboard::Selection;

fn board(which: Selection) -> gtk::Clipboard {
    gtk::Clipboard::get(&match which {
        Selection::Clipboard => gtk::gdk::SELECTION_CLIPBOARD,
        Selection::Primary => gtk::gdk::SELECTION_PRIMARY,
    })
}

/// Asks the owner for the text of `which`; `done` gets it (None: no text). On the main thread.
pub fn request_text(which: Selection, done: impl FnOnce(Option<String>) + 'static) {
    board(which).request_text(move |_, text| done(text.map(str::to_string)));
}

/// Puts `text` into `which`. Only claims ownership (no round trip). Not calling `store()` here: it runs a nested main
/// loop on every copy; clipboard managers keep the text after Kodare exits anyway (F-T-M2-05-02). On the main thread.
pub fn set_text(which: Selection, text: &str) {
    board(which).set_text(text);
}
