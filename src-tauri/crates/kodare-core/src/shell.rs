//! Words of a shell's command line.

/// As a word for a shell: `'\''` for a quote works in POSIX shells, zsh and fish.
pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::quote;

    #[test]
    fn a_word_is_one_word_whatever_it_holds() {
        for (word, quoted) in [
            ("a b", "'a b'"),
            ("", "''"),
            ("it's $HOME", r"'it'\''s $HOME'"),
        ] {
            assert_eq!(quote(word), quoted);
        }
    }
}
