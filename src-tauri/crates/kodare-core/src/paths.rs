//! Locations of Kodare's own files.

use std::path::PathBuf;

pub use crate::xdg::config_dir;
#[cfg(test)]
use crate::xdg::config_dir_from;

/// Returns the config directory, creating it if needed.
pub fn ensure_config_dir() -> crate::error::AppResult<PathBuf> {
    let dir = config_dir().ok_or_else(|| {
        crate::error::AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set".into())
    })?;
    std::fs::create_dir_all(&dir).map_err(|e| crate::error::AppError::io_at(&dir, e))?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_absolute_xdg_config_home() {
        let got = config_dir_from(Some("/x/cfg".into()), Some("/home/u".into()));
        assert_eq!(got, Some(PathBuf::from("/x/cfg/kodare")));
    }

    #[test]
    fn ignores_relative_xdg_and_falls_back_to_home() {
        let got = config_dir_from(Some("rel".into()), Some("/home/u".into()));
        assert_eq!(got, Some(PathBuf::from("/home/u/.config/kodare")));
    }

    #[test]
    fn none_without_usable_base() {
        assert_eq!(config_dir_from(None, None), None);
        assert_eq!(config_dir_from(None, Some("rel".into())), None);
    }
}
