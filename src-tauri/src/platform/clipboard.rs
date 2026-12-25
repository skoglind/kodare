//! The clipboard and the primary selection through GTK, as Tauri's clipboard plugin does not offer
//! the latter. On the GTK main thread only.

use crate::platform::Selection;

fn board(which: Selection) -> gtk::Clipboard {
    gtk::Clipboard::get(&match which {
        Selection::Clipboard => gtk::gdk::SELECTION_CLIPBOARD,
        Selection::Primary => gtk::gdk::SELECTION_PRIMARY,
    })
}

/// `done` gets None when there is no text.
pub fn request_text(which: Selection, done: impl FnOnce(Option<String>) + 'static) {
    board(which).request_text(move |_, text| done(text.map(str::to_string)));
}

/// `done` gets a PNG, or None when there is no picture.
pub fn request_picture(done: impl FnOnce(Option<Vec<u8>>) + 'static) {
    let png = gtk::gdk::Atom::intern("image/png");
    board(Selection::Clipboard).request_contents(&png, move |board, found| {
        let bytes = found.data();
        if !bytes.is_empty() {
            return done(Some(bytes));
        }
        board.request_image(move |_, picture| {
            done(picture.and_then(|p| p.save_to_bufferv("png", &[]).ok()));
        });
    });
}

/// Only claims ownership. No `store()`: it runs a nested main loop on every copy, and clipboard
/// managers keep the text after Kodare exits anyway.
pub fn set_text(which: Selection, text: &str) {
    board(which).set_text(text);
}
