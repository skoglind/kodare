//! The application id the desktop knows Kodare's windows by (TASK-000043): GLib's program name, which GTK 3 gives a
//! Wayland window as its xdg-shell `app_id` and an X11 window as its `WM_CLASS`. GNOME and KDE match it to the
//! desktop entry (its file name or its `StartupWMClass`) for the dock's icon, name and window grouping.
//!
//! Not Tauri's `enableGTKAppId`: that registers a unique `GtkApplication` under the id on the session bus, so a
//! development build or an E2E run (same identifier, own single-instance name) could not start beside an installed
//! Kodare. The single-instance hand-over stays Kodare's own ([`crate::platform::instance`]).

/// Sets the id; call before GTK starts (before Tauri, and before a native dialog).
pub fn set(id: &str) {
    gtk::glib::set_prgname(Some(id));
}
