/// It outlives the window and is started again and again: no GTK, no WebKit.
#[test]
fn the_terminals_service_links_no_gui_library() {
    kodare_testkit::assert_binary_links_no_gui(
        "kodare-service",
        env!("CARGO_BIN_EXE_kodare-service"),
    );
}
