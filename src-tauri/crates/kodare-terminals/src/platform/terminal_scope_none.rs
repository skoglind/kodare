//! `terminal_scope.rs` where there is no systemd (macOS, Windows): no terminal has a scope, and nothing is limited or
//! reported. On Windows a job object per terminal could carry a memory limit and what it uses; there the system refuses
//! memory to a program instead of killing one. macOS has no limit for a group of programs; it ends them itself
//! (jetsam) or asks the user to.

pub struct Group;

impl Group {
    pub fn kodare() -> Group {
        Group
    }

    pub fn let_go(&self) {}
}

#[derive(Debug, Clone)]
pub struct Scope;

impl Scope {
    pub fn watch_kills(&self, _told: impl FnMut(Vec<String>)) {}
}
