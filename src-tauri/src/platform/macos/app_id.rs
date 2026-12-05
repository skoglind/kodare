//! The application id on macOS (TASK-000023, PLAT-13): the bundle's `CFBundleIdentifier` (Tauri's `identifier`, which
//! the bundler writes into `Info.plist`) names the app for the Dock, notifications and window grouping. There is no
//! program name to set at run time, so [`set`] has nothing to do; a binary run outside a bundle (`cargo run`) shows as
//! its executable.

/// Nothing on macOS (see the module).
pub fn set(_id: &str) {}
