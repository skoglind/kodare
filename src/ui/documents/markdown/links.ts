// Links and images in a Markdown preview (AC-M3-21, REQ-SEC-05..07): what a target is, and where a relative one points
// inside the project. The backend guard checks every path again.
import { parentOf } from "../../../state/explorer";

export type LinkTarget =
  /** http(s) / mailto: opened by the system on click (REQ-SEC-06). */
  | { kind: "external"; url: string }
  /** `#heading` in the same document. */
  | { kind: "anchor"; id: string }
  /** A project file (relative to the document). Its anchor is not followed yet: the document opens at its top. */
  | { kind: "file"; path: string; anchor: string | null }
  /** Anything else (javascript:, file:, data:, a path leaving the project): not followed; `reason` says why. */
  | { kind: "blocked"; reason: string };

const blocked = (reason: string): LinkTarget => ({ kind: "blocked", reason });

// The same schemes the backend's `open_url` accepts (`https:x` without `//` is not a web address; F-T-M3-09-09).
const EXTERNAL = /^(https?:\/\/|mailto:)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Joins a relative reference to the folder of the document at `docPath` (wire paths, D-026; UTF-8 names only).
 * Returns null when it would leave the project root or is absolute.
 */
export function resolveRelative(docPath: string, ref: string): string | null {
  if (ref.startsWith("/")) return null;
  const parts = parentOf(docPath).split("/").filter(Boolean);
  for (const seg of ref.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** What clicking `href` in the preview of `docPath` should do. */
export function classifyLink(docPath: string | null, href: string): LinkTarget {
  const h = href.trim();
  if (h === "") return blocked("the link is empty");
  if (EXTERNAL.test(h)) return { kind: "external", url: h };
  if (SCHEME.test(h)) return blocked("only http, https and mailto links open outside Kodare");
  if (h.startsWith("#")) return { kind: "anchor", id: decode(h.slice(1)) };
  if (docPath === null) return blocked("save the document first to follow links to project files");
  const hash = h.indexOf("#");
  const ref = decode((hash < 0 ? h : h.slice(0, hash)).split("?")[0]!);
  const anchor = hash < 0 ? null : decode(h.slice(hash + 1));
  const path = ref === "" ? docPath : resolveRelative(docPath, ref);
  if (path === null || path === "") return blocked("it points outside the project");
  // `this.md#usage` is an anchor in this document.
  if (path === docPath && anchor !== null) return { kind: "anchor", id: anchor };
  return { kind: "file", path, anchor };
}

export type ImageSource =
  /** Shown from the project file through `fs_read_image` (a blob: URL). */
  | { kind: "file"; path: string }
  /** Remote: never fetched; a placeholder shows the URL (REQ-SEC-07). */
  | { kind: "remote"; url: string }
  /** data: images are embedded, not remote. */
  | { kind: "data"; url: string }
  | { kind: "blocked" };

export function classifyImage(docPath: string | null, src: string): ImageSource {
  const s = src.trim();
  // No source names no file (not the document's folder).
  if (s === "" || /^[?#]/.test(s)) return { kind: "blocked" };
  if (/^https?:/i.test(s) || s.startsWith("//")) return { kind: "remote", url: s };
  if (/^data:image\/(png|gif|jpe?g|webp);/i.test(s)) return { kind: "data", url: s };
  if (SCHEME.test(s) || docPath === null) return { kind: "blocked" };
  const path = resolveRelative(docPath, decode(s.split(/[?#]/)[0]!));
  return path === null || path === "" ? { kind: "blocked" } : { kind: "file", path };
}
