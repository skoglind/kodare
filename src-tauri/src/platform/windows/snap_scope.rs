//! A terminal's own scope when Kodare runs in a snap's (TASK-000128; the Linux module is `platform/snap_scope.rs`):
//! nothing on Windows (TASK-000132). There are no snaps and no cgroups: snapd's refresh awareness, which the Linux
//! module keeps terminals out of, does not exist there, so a terminal's launch needs no change.

use super::host::Launch;

/// A terminal's `launch`, unchanged: no snap on Windows (see the module).
pub fn terminal(launch: Launch) -> Launch {
    launch
}
