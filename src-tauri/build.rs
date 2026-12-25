fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands())),
    )
    .expect("failed to run tauri-build");
}

/// The application's own commands are gated like plugin commands: each one needs an `allow-<command>` permission in a
/// capability, and a command missing here is not callable from the page at all. So anything but plain paths in
/// `generate_handler!` stops the build.
fn commands() -> &'static [&'static str] {
    const LIB: &str = "src/lib.rs";
    println!("cargo:rerun-if-changed={LIB}");
    let source = std::fs::read_to_string(LIB)
        .unwrap_or_else(|e| panic!("the command list: cannot read {LIB}: {e}"))
        .leak();
    let [_, rest] = source.split("generate_handler![").collect::<Vec<_>>()[..] else {
        panic!("the command list: {LIB} must have exactly one `generate_handler![`");
    };
    let (list, _) = rest
        .split_once(']')
        .unwrap_or_else(|| panic!("the command list: `generate_handler![` in {LIB} has no `]`"));
    let list = list.trim().trim_end_matches(',');
    assert!(
        !list.is_empty(),
        "the command list: `generate_handler![]` in {LIB} is empty"
    );
    let names = list.split(',').map(|entry| {
        let path = entry.trim();
        assert!(
            path.split("::").all(is_identifier),
            "the command list: {path:?} in {LIB} is not a plain path such as `git::git_status` (no comments or \
             attributes in `generate_handler!`)"
        );
        path.rsplit("::").next().unwrap_or(path)
    });
    names.collect::<Vec<_>>().leak()
}

fn is_identifier(name: &str) -> bool {
    !name.starts_with(|c: char| c.is_ascii_digit())
        && !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}
