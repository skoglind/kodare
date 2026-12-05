//! The system clipboard on macOS (TASK-000023, PLAT-13): the general pasteboard (`NSPasteboard`, plain text as
//! `NSPasteboardTypeString`). macOS has no primary selection: reading it gives no text and writing it does nothing,
//! which is what select-to-copy and middle-click paste amount to there. Both run on the main thread (AppKit's rule;
//! `clipboard.rs` posts them there).

use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
use objc2_foundation::NSString;

use crate::clipboard::Selection;

/// The text of `which` to `done` (None: no text, or the primary selection). On the main thread.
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

/// Puts `text` into the clipboard (the primary selection: nothing, see the module). On the main thread.
pub fn set_text(which: Selection, text: &str) {
    if let Selection::Clipboard = which {
        let board = NSPasteboard::generalPasteboard();
        // SAFETY: as above.
        let kind = unsafe { NSPasteboardTypeString };
        board.clearContents();
        board.setString_forType(&NSString::from_str(text), kind);
    }
}
