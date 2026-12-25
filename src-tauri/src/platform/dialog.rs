//! Native message dialogs for a start before Tauri and its dialog plugin exist.

/// True when the user chose `accept`.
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

pub fn inform(title: &str, description: &str) {
    let _ = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Info)
        .set_title(title)
        .set_description(description)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}
