// Wire paths (D-026) as text, in one place (F-M3-Q-02, F-M3-A-05). A wire path is root-relative with `/` between
// components; a component that is not valid UTF-8 arrives as NUL + lower-case hex of its bytes. Two forms of text:
// - exact: decoded (invalid bytes become U+FFFD) — for "Copy path" and anything the user may paste elsewhere;
// - shown: exact, with invisible and direction-changing characters made visible (F-T-M3-05-16), so `x‮gnp.sh`
//   cannot pass for a `.png` — for every label, title, tooltip and notice.

/** A name with control, invisible and direction-changing characters replaced by U+FFFD. */
export function displayName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, "�");
}

/** One wire component as exact text. */
export function exactName(component: string): string {
  if (!component.startsWith("\0")) return component;
  const hex = component.slice(1);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/** One wire component as shown text. */
export const shownName = (component: string): string => displayName(exactName(component));

/** A wire path as exact text. */
export const exactPath = (path: string): string =>
  path.split("/").filter(Boolean).map(exactName).join("/");

/** A wire path as shown text. */
export const shownPath = (path: string): string =>
  path.split("/").filter(Boolean).map(shownName).join("/");

/** The last component of a wire path, as shown text. */
export const shownBaseName = (path: string): string =>
  shownName(path.slice(path.lastIndexOf("/") + 1));

/** Whether `path` is `dir` or lies beneath it. */
export function isWithin(path: string, dir: string): boolean {
  return dir === "" || path === dir || path.startsWith(`${dir}/`);
}

/** `path` after `from` was renamed or moved to `to` (unchanged when it is not at or below `from`). */
export const movedPath = (path: string, from: string, to: string): string =>
  from !== "" && isWithin(path, from) ? to + path.slice(from.length) : path;
