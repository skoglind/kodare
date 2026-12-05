//! The decision protocol (M6, REQ-DEC-*, `.kodare/workspace/project/decision-protocol.md`): the safe YAML parser
//! (T-DEC-03), the typed files and their one validator (T-M6-01), answers and their writing ([`submit`], T-M6-04), the
//! project's auto level ([`auto`], D-165) and paused proposals ([`pause`], F-M6-02). Shared by the app and the
//! `kodare-decision` binary (J7, C6); status derivation, writing answers and the CLI build on it (T-M6-02..05).
//! Every file created in `decisions/` passes its write gate ([`gate`]) and the exclusive create ([`create`], T-M6-03).

pub mod answer;
pub mod archive;
pub mod auto;
pub mod create;
pub mod draft;
pub mod gate;
pub mod model;
pub mod new;
pub mod pause;
pub mod protect;
pub mod seen;
pub mod status;
pub mod submit;
pub mod validate;
pub mod yaml;
