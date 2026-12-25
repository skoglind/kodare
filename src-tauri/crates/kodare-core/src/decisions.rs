//! The decision protocol: the typed files and their one validator, and answers and their writing
//! ([`submit`]). Shared by the app and the `kodare-decision` binary. Every file
//! created in `decisions/` passes its write gate ([`gate`]) and the exclusive create ([`crate::records::create`]).

pub mod answer;
pub mod archive;
pub mod draft;
pub mod emit;
pub mod gate;
pub mod model;
pub mod new;
pub mod protect;
pub mod seen;
pub mod status;
pub mod submit;
pub mod validate;
