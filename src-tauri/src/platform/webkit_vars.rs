//! The names of WebKit's environment switches Kodare sets in its own process (TASK-000063): the sandbox
//! (`platform::web_sandbox`, T-INV-29) and the rendering workaround (`platform::rendering`, T-INV-72). `child_env`
//! keeps both from the programs Kodare starts when Kodare set them.
//!
//! In a file of their own, constants only: `kodare-statusline` includes it by path for the same `child_env`, so its
//! stubs name the very same variables instead of copies.

/// WebKit's sandbox switch: "1" turns the sandbox on.
pub const FORCE_SANDBOX: &str = "WEBKIT_FORCE_SANDBOX";
/// WebKit's rendering switch: set (to anything but "0"), its web views hand frames over in shared memory, not as GPU
/// buffers.
pub const DISABLE_DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
