//! Text of others' (a task's title, a branch, an agent's description) in a line Kodare gives Claude Code.

/// The most characters such a text keeps.
pub const MAX_LINE_TITLE: usize = 80;

/// Punctuation it keeps, besides letters, digits and spaces.
const PUNCTUATION: &str = ".,:;-_()/+#&%!?=@";

/// `text` as such a line may carry it: it is untrusted (a task file can come with a cloned repository), and a line may
/// be single-quoted into the shell command that starts Claude Code, where fish reads `\` inside quotes. So only
/// letters, digits, spaces and [`PUNCTUATION`] are kept — no quote, backtick, backslash, `$`, bracket or
/// control/format character; anything else becomes a space — runs of white space are collapsed, and the result is cut to
/// [`MAX_LINE_TITLE`] characters (`...` marks the cut).
pub fn line_title(text: &str) -> String {
    let kept: String = text
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' || PUNCTUATION.contains(c) {
                c
            } else {
                ' '
            }
        })
        .collect();
    let words = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= MAX_LINE_TITLE {
        return words;
    }
    let cut: String = words.chars().take(MAX_LINE_TITLE - 3).collect();
    format!("{}...", cut.trim_end())
}
