//! The general pasteboard, on the main thread only (AppKit's rule). macOS has no primary selection:
//! reading it gives no text, writing it does nothing.

use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeString};
use objc2_foundation::NSString;

use crate::platform::Selection;

/// `done` gets None when there is no text.
pub fn request_text(which: Selection, done: impl FnOnce(Option<String>) + 'static) {
    let text = match which {
        Selection::Clipboard => {
            let board = NSPasteboard::generalPasteboard();
            // SAFETY: an AppKit constant, valid for the process's life.
            let kind = unsafe { NSPasteboardTypeString };
            board.stringForType(kind).map(|s| s.to_string())
        }
        Selection::Primary => None,
    };
    done(text);
}

/// `done` gets a PNG, or None when there is none.
pub fn request_picture(done: impl FnOnce(Option<Vec<u8>>) + 'static) {
    // SAFETY: as above.
    let kind = unsafe { NSPasteboardTypePNG };
    let found = NSPasteboard::generalPasteboard().dataForType(kind);
    done(found.map(|data| data.to_vec()));
}

pub fn set_text(which: Selection, text: &str) {
    if let Selection::Clipboard = which {
        let board = NSPasteboard::generalPasteboard();
        // SAFETY: as above.
        let kind = unsafe { NSPasteboardTypeString };
        board.clearContents();
        board.setString_forType(&NSString::from_str(text), kind);
    }
}
