//! The application id the desktop matches to the desktop entry: GLib's program name, which GTK 3
//! gives a window as its Wayland `app_id` or X11 `WM_CLASS`. Not Tauri's `enableGTKAppId`: that
//! registers a unique `GtkApplication` under the id, so a development build could not start beside
//! an installed Kodare.

/// Call before GTK starts: before Tauri, and before a native dialog.
pub fn set(id: &str) {
    gtk::glib::set_prgname(Some(id));
}
