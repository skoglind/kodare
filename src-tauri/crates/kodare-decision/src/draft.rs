//! Reading Claude's input files (a file or stdin); the draft itself is [`kodare_core::decisions::draft`].

use std::io::Read;

pub use kodare_core::decisions::draft::*;
use kodare_core::decisions::yaml::MAX_BYTES;

use crate::args::Input;

/// Reads `input` (a file or stdin), at most [`MAX_BYTES`]; `Err` is the sentence why not.
pub fn read(input: &Input) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let (shown, got) = match input {
        Input::Stdin => (
            "standard input".to_owned(),
            std::io::stdin()
                .lock()
                .take(MAX_BYTES as u64 + 1)
                .read_to_end(&mut bytes),
        ),
        Input::File(path) => {
            let shown = path.display().to_string();
            let got = std::fs::File::open(path).and_then(|f| {
                if !f.metadata()?.is_file() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "not a regular file",
                    ));
                }
                f.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)
            });
            (shown, got)
        }
    };
    got.map_err(|e| format!("{shown} cannot be read: {e}"))?;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "{shown} is larger than {} KiB; nothing was written",
            MAX_BYTES / 1024
        ));
    }
    Ok(bytes)
}
