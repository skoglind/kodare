//! Reveal in file manager (AC-M3-37): the URI handed to FileManager1.ShowItems and what is revealed.

use kodare_core::platform::os::symlink;
use std::path::Path;

use kodare_core::platform::os::Canonical;
use kodare_lib::fs::reveal::{file_uri, locate};
#[cfg(target_os = "linux")]
use kodare_lib::platform::desktop::show_items_body;

#[test]
fn uris_are_percent_encoded() {
    #[cfg(unix)]
    {
        assert_eq!(
            file_uri(Path::new("/home/u/my dir/a#b%c.md")),
            "file:///home/u/my%20dir/a%23b%25c.md"
        );
        assert_eq!(file_uri(Path::new("/x/å")), "file:///x/%C3%A5");
    }
    // Windows: a drive path keeps its colon after `file:///`; a UNC path's server is the URI's host.
    #[cfg(windows)]
    {
        assert_eq!(
            file_uri(Path::new(r"C:\Users\u\my dir\a#b%c.md")),
            "file:///C:/Users/u/my%20dir/a%23b%25c.md"
        );
        assert_eq!(file_uri(Path::new(r"C:\x\å")), "file:///C:/x/%C3%A5");
        assert_eq!(
            file_uri(Path::new(r"\\srv\share\a b")),
            "file://srv/share/a%20b"
        );
    }
}

#[test]
fn reveals_the_entry_itself_inside_the_root() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonical().unwrap();
    let root = base.join("proj");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/a.rs"), "").unwrap();
    std::fs::create_dir(base.join("outside")).unwrap();
    symlink(base.join("outside"), root.join("out")).unwrap();
    assert_eq!(
        locate(&root, "src/a.rs").unwrap(),
        (root.join("src/a.rs"), root.join("src"))
    );
    // A link is shown as the link, not its target outside.
    assert_eq!(
        locate(&root, "out").unwrap(),
        (root.join("out"), root.clone())
    );
    assert_eq!(locate(&root, "").unwrap(), (root.clone(), base.clone()));
    assert_eq!(
        locate(&root, "../outside").unwrap_err().kind(),
        "OutsideRoot"
    );
    assert_eq!(locate(&root, "missing").unwrap_err().kind(), "NotFound");
}

#[cfg(target_os = "linux")] // FileManager1 (macOS: `open -R`, TASK-000023)
#[test]
fn show_items_gets_one_uri_and_no_startup_id() {
    assert_eq!(
        show_items_body("file:///a%20b"),
        (vec!["file:///a%20b"], "")
    );
}
