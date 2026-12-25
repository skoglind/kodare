//! Terminals: PTY sessions (`session`; `conpty`: the Windows back end's pure part) owned per project (`manager`), whose output goes
//! to the page and to a model of the screen (`output`, `screen`). The only module that starts processes for the user.

use std::path::Path;

#[cfg(test)]
mod cases;
pub mod claude_input;
pub mod conpty;
pub mod followers;
pub mod hooks;
pub mod interrupted;
pub mod manager;
pub mod output;
pub mod screen;
pub mod session;
pub mod shell;
pub mod start;

/// `dir` relative to `root` (`"."` for the root), or `None` when it is outside.
pub fn relative_to(root: &Path, dir: &Path) -> Option<String> {
    let rel = dir.strip_prefix(root).ok()?;
    Some(if rel.as_os_str().is_empty() {
        ".".into()
    } else {
        rel.to_string_lossy().into_owned()
    })
}
