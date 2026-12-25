//! The core crate's platform seam: every call into the system that differs between platforms.
//! [`sys`] is the vocabulary they share, named as Unix names it, so callers read the same
//! everywhere.

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
compile_error!(
    "kodare-core builds for Linux, macOS and Windows only: its confined file access \
     (crates/kodare-core/src/platform/beneath.rs) has no implementation for this target"
);

pub mod beneath;
/// 100 ns ticks between 1601-01-01 (FILETIME) and 1970-01-01.
#[cfg(windows)]
pub(crate) const EPOCH_TICKS: i64 = 116_444_736_000_000_000;
#[cfg(target_os = "macos")]
mod beneath_macos;
#[cfg(unix)]
mod beneath_unix;
#[cfg(windows)]
mod beneath_windows;
#[cfg(windows)]
#[path = "windows/handle.rs"]
pub mod handle;
#[cfg_attr(target_os = "macos", path = "macos/load.rs")]
#[cfg_attr(windows, path = "windows/load.rs")]
pub mod load;
pub mod os;
#[cfg_attr(target_os = "macos", path = "macos/pipe.rs")]
#[cfg_attr(windows, path = "windows/pipe.rs")]
pub mod pipe;
#[cfg_attr(target_os = "macos", path = "macos/process.rs")]
#[cfg_attr(windows, path = "windows/process.rs")]
pub mod process;
pub mod process_tree;
#[cfg_attr(target_os = "macos", path = "macos/runtime.rs")]
#[cfg_attr(windows, path = "windows/runtime.rs")]
mod runtime;
pub mod sys;

pub use runtime::runtime_dir;
