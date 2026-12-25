// Repository text is untrusted: direction controls and characters that show as nothing could make it read as something
// else on screen, or say to Claude Code what the user cannot see. Rust has the same list (`kodare-core/src/text.rs`);
// `hidden.cases.json` holds the two together.

const ALWAYS = String.raw`[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]`;
/**
 * The zero-width (non-)joiners belong to Persian and Indic writing and to emoji: they hide only before an ASCII character
 * or at the end. A look-ahead only: older WebKitGTK builds have no look-behind, and a pattern they cannot compile would
 * stop the program.
 */
const JOINERS = String.raw`[\u200c\u200d](?![^\u0000-\u007f])`;

/** For an expression with the flag `u`. */
export const HIDDEN = `${ALWAYS}|${JOINERS}`;
const EACH = new RegExp(HIDDEN, "gu");

export const visible = (s: string): string => s.replace(EACH, "\uFFFD");
