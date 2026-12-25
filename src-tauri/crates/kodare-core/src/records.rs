//! What the files of `decisions/` and `tasks/` have in common: the safe YAML ([`yaml`]), the reading of
//! their fields ([`check`]), the exclusive create ([`create`]) and the folders ([`folder`]). It knows
//! neither of the two.

pub mod check;
pub mod create;
pub mod folder;
pub mod yaml;

/// Of every file of both.
pub const SCHEMA_VERSION: u32 = 1;
