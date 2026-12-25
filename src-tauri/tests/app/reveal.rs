//! Reveal in the file manager: the URI, and what is revealed.

use kodare_core::platform::os::symlink;

use kodare_core::platform::os::Canonical;
use kodare_lib::files::reveal::locate;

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
