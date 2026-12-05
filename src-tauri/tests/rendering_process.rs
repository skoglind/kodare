//! The rendering workaround in a process (T-INV-72, STAB-11, D-279): `rendering.safe` in the global settings sets
//! `WEBKIT_DISABLE_DMABUF_RENDERER=1` in Kodare's own environment, and the programs it starts do not inherit it. One
//! test only: it changes this test binary's own environment.

use std::ffi::OsStr;

use kodare_lib::platform::rendering::{self, Asked, State, DMABUF};

#[test]
fn the_setting_sets_the_variable_for_kodare_and_not_for_its_children() {
    let config = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(config.path().join("kodare")).unwrap();
    std::fs::write(
        config.path().join("kodare/settings.json"),
        r#"{ "rendering": { "safe": true } }"#,
    )
    .unwrap();
    std::env::set_var("XDG_CONFIG_HOME", config.path());
    std::env::remove_var(DMABUF);

    assert_eq!(rendering::state(), None);
    assert_eq!(rendering::enable(), &State::Safe(Asked::Setting));
    assert_eq!(std::env::var_os(DMABUF).as_deref(), Some(OsStr::new("1")));
    assert!(rendering::set_by_kodare());
    // macOS reports WKWebView, which reads none of WebKitGTK's switches (TASK-000122); the variable is still set.
    if cfg!(target_os = "macos") {
        assert!(rendering::report_line().starts_with("the system's WKWebView"));
    } else {
        assert!(rendering::report_line().starts_with(
            "safe (WEBKIT_DISABLE_DMABUF_RENDERER=1, from the setting rendering.safe)"
        ));
    }
    // Decided once: a later change of the file does not matter until the next start.
    std::fs::write(config.path().join("kodare/settings.json"), "{}").unwrap();
    assert_eq!(rendering::enable(), &State::Safe(Asked::Setting));

    assert!(kodare_lib::child_env::current()
        .iter()
        .any(|(k, v)| k == DMABUF && v.is_none()));
    // A child, through `/bin/sh` (Unix; the scrubbed environment above is what Windows' children get too).
    #[cfg(unix)]
    {
        use kodare_lib::proc::{self, Spec};
        let out = proc::run(&Spec {
            program: OsStr::new("/bin/sh"),
            args: vec![
                OsStr::new("-c"),
                OsStr::new("printf '[%s]' \"${WEBKIT_DISABLE_DMABUF_RENDERER-unset}\""),
            ],
            cwd: std::path::Path::new("/"),
            env: vec![],
            env_remove: vec![],
            timeout: std::time::Duration::from_secs(10),
            max_stdout: 4096,
        })
        .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "[unset]");
    }
}
