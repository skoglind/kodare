// What a target is; the backend's guard checks every path again.
import { parentOf } from "./explorer";
import { joinRelative } from "./paths";
import { visible } from "../text/visible";

type LinkTarget =
  | { kind: "external"; url: string }
  | { kind: "anchor"; id: string }
  | { kind: "file"; path: string; anchor: string | null }
  | { kind: "blocked"; reason: string };

const blocked = (reason: string): LinkTarget => ({ kind: "blocked", reason });

// The same schemes the backend's `open_url` accepts: `https:x` without `//` is not a web address.
const EXTERNAL = /^(https?:\/\/|mailto:)/i;
export const isExternalUrl = (url: string): boolean => EXTERNAL.test(url);
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Null when it would leave the project root or is absolute. UTF-8 names only. */
function resolveRelative(docPath: string, ref: string): string | null {
  if (ref.startsWith("/")) return null;
  return joinRelative(parentOf(docPath), ref);
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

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

/** An address as text: with its scheme, `www.`, or a known ending and a path; `asp.net` or `setup.sh` is only a name. */
const ADDRESS =
  /^(?:https?:\/\/|(?=www\.)|(?=[a-z0-9.-]+\.(?:com|org|net|io|dev)\/))([^/?#:@\s]+)/i;

const hostOf = (address: string): string | null => {
  try {
    return new URL(address).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

/** Whether a link's text is itself the address of another site than `url`; one below it is the same. */
export function namesOtherSite(text: string, url: string): boolean {
  const named = ADDRESS.exec(visible(text).trim())?.[1];
  if (named === undefined) return false;
  const said = hostOf(`https://${named}`);
  const real = hostOf(url);
  return said === null || real === null || (real !== said && !real.endsWith(`.${said}`));
}

type ImageSource =
  | { kind: "file"; path: string }
  /** Never fetched; a placeholder shows the URL. */
  | { kind: "remote"; url: string }
  | { kind: "data"; url: string }
  | { kind: "blocked" };

/** The pictures a document may hold in itself; SVG is not one. */
export const DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp);/i;

export function classifyImage(docPath: string | null, src: string): ImageSource {
  const s = src.trim();
  // No source names no file (not the document's folder).
  if (s === "" || /^[?#]/.test(s)) return { kind: "blocked" };
  if (/^https?:/i.test(s) || s.startsWith("//")) return { kind: "remote", url: s };
  if (DATA_IMAGE.test(s)) return { kind: "data", url: s };
  if (SCHEME.test(s) || docPath === null) return { kind: "blocked" };
  const path = resolveRelative(docPath, decode(s.split(/[?#]/)[0]!));
  return path === null || path === "" ? { kind: "blocked" } : { kind: "file", path };
}
