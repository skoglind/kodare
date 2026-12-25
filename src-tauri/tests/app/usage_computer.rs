use kodare_lib::usage_computer::{divided, Running};

#[test]
fn two_projects_do_not_count_on_the_same_room() {
    let project = |name: &str, busy| Running {
        project: name.into(),
        agents: 0,
        busy,
    };
    let all = [
        project("a", true),
        project("b", true),
        project("idle", false),
    ];
    let of = |more, shown| {
        let shares = divided(more, &all, Some(shown));
        (shares["a"], shares["b"], shares["idle"])
    };
    assert_eq!(of(5, "b"), (2, 3, 2));
    assert_eq!(of(1, "a"), (1, 0, 0));
    assert_eq!(of(0, "a"), (0, 0, 0));
    // Alone at work: all of it.
    let alone = divided(4, &all[1..], None);
    assert_eq!((alone["b"], alone["idle"]), (4, 4));
    assert_eq!(divided(3, &all[2..], None)["idle"], 3);
}
