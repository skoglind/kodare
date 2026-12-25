//! Confined file access. [`beneath`] is the crate's platform seam, re-exported at the path every
//! caller uses.

pub use crate::platform::beneath;
pub mod exclude;
pub mod guard;
pub mod network;
pub mod relpath;
