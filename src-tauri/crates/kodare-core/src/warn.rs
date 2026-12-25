//! A problem that was handled but a bug report needs: to stderr, and to the program's own log when it has one.

use std::sync::OnceLock;

type Sink = fn(source: &str, message: &str);

static SINK: OnceLock<Sink> = OnceLock::new();

/// Where the warnings go besides stderr; the first one given stays. Without it, as in a test or a command line tool, they
/// go nowhere else.
pub fn log_to(sink: Sink) {
    let _ = SINK.set(sink);
}

/// Never fails or panics. Use it through [`crate::diag_warn!`].
pub fn warn(source: &str, message: &str) {
    eprintln!("{message}");
    if let Some(sink) = SINK.get() {
        sink(source, message);
    }
}

#[macro_export]
macro_rules! diag_warn {
    ($source:expr, $($arg:tt)*) => {
        $crate::warn::warn($source, &format!($($arg)*))
    };
}
