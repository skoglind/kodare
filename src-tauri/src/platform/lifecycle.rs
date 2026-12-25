//! What the OS adds to the app's start. On Linux the name that later starts hand over to, taken before any window or
//! other plugin.

use tauri::{AppHandle, Builder, RunEvent, Wry};

use super::{instance, instance_name, Callbacks};

/// Before any other plugin.
pub fn configure(builder: Builder<Wry>, app: &Callbacks) -> Builder<Wry> {
    let (dbus_id, second_instance) = (app.dbus_id.clone(), app.second_instance);
    let plugin = tauri::plugin::Builder::<Wry>::new("instance")
        .setup(move |app, _| {
            if let Err(e) = instance::listen(app, &dbus_id, second_instance) {
                crate::diag_warn!(
                    "startup",
                    "kodare: a second start cannot hand over to this Kodare: {e}"
                );
            }
            Ok(())
        })
        .on_event(|_, event| {
            if let RunEvent::Exit = event {
                instance_name::release();
            }
        })
        .build();
    builder.plugin(plugin)
}

/// Once `setup` has built the windows, on the main thread. Nothing on Linux.
pub fn after_setup(_app: &AppHandle, _callbacks: &Callbacks) {}
