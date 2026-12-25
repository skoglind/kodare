export const segments = (path: string): string[] => path.split("/").filter((s) => s !== "");

export const hasPlainParts = (path: string): boolean =>
  path.split("/").every((c) => c !== "" && c !== "." && c !== "..");

/** `/` stays `/`. */
export const folderName = (path: string): string => segments(path).at(-1) ?? "/";

/** Null when it would leave `base`. */
export function joinRelative(base: string, ref: string): string | null {
  const parts: string[] = [];
  for (const seg of [...base.split("/"), ...ref.split("/")]) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

/** No control characters except a non-UTF-8 component's leading NUL followed by lower-case hex. */
export function plausiblePath(path: string): boolean {
  if (path === "" || path.length > 4096) return false;
  if (!hasPlainParts(path)) return false;
  return path.split("/").every((c) => {
    if (c.startsWith("\0")) return /^\0(?:[0-9a-f]{2})+$/.test(c);
    // eslint-disable-next-line no-control-regex
    return !/[\u0000-\u001f\u007f]/.test(c);
  });
}

/** Where Claude Code saves pictures for the user; `PICTURES_DIR` in src-tauri/src/pictures.rs. */
export const PICTURES_DIR = ".kodare/pictures";
