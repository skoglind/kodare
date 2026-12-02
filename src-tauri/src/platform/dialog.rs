//! Native message dialogs before Tauri runs (STAB-13, STAB-22; moved here in T-INV-84): GTK through `rfd` (its `gtk3`
//! feature, a Linux-only dependency), shown by a second start before Tauri and its dialog plugin exist.

/// A warning with the buttons `accept` and `reject`; true when the user chose `accept`.
pub fn ask(title: &str, description: &str, accept: &str, reject: &str) -> bool {
    let answer = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Warning)
        .set_title(title)
        .set_description(description)
        .set_buttons(rfd::MessageButtons::OkCancelCustom(
            accept.into(),
            reject.into(),
        ))
        .show();
    match answer {
        rfd::MessageDialogResult::Custom(label) if label == accept => true,
        rfd::MessageDialogResult::Ok | rfd::MessageDialogResult::Yes => true,
        _ => false,
    }
}

/// A notice with an OK button.
pub fn inform(title: &str, description: &str) {
    let _ = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Info)
        .set_title(title)
        .set_description(description)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}
