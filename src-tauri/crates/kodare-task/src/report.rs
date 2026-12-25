//! Output for a terminal: the shared rules and this binary's name.

pub use kodare_core::cli::report::{json_text, printable, problem_line, OK, PROBLEMS};

/// On stderr; answers [`PROBLEMS`].
pub fn refuse(why: &str) -> u8 {
    crate::PROGRAM.refuse(why)
}
