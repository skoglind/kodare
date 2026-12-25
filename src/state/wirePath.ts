import { visible } from "../text/visible";

// A component that is not valid UTF-8 arrives as NUL + lower-case hex of its bytes. Exact text is
// for "Copy path"; shown text, for every label, makes invisible and direction-changing characters
// visible, so `x<U+202E>gnp.sh` cannot pass for a `.png`.

/** A name is one line: a tab or a line feed in it is shown too. */
export const displayName = (name: string): string => visible(name).replace(/[\t\n]/g, "\uFFFD");

function exactName(component: string): string {
  if (!component.startsWith("\0")) return component;
  const hex = component.slice(1);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export const shownName = (component: string): string => displayName(exactName(component));

export const exactPath = (path: string): string =>
  path.split("/").filter(Boolean).map(exactName).join("/");

export const shownPath = (path: string): string =>
  path.split("/").filter(Boolean).map(shownName).join("/");

export const shownBaseName = (path: string): string =>
  shownName(path.slice(path.lastIndexOf("/") + 1));

/** `path` may be `dir` itself. */
export function isWithin(path: string, dir: string): boolean {
  return dir === "" || path === dir || path.startsWith(`${dir}/`);
}

export const movedPath = (path: string, from: string, to: string): string =>
  from !== "" && isWithin(path, from) ? to + path.slice(from.length) : path;
