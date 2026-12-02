// Links in terminal output (T-INV-58, UX-09, D-198): web addresses and project paths open on Ctrl+click only, through
// the same gate as links in documents. Terminal output is untrusted text: a web address goes through `classifyLink`
// (http, https and mailto only; the backend's `open_url` checks it again), and a path opens as a document only when it
// lies inside the project (the backend's path guard checks it again in `fs_stat`). A plain click never opens
// anything, so selecting text keeps working. OSC 8 hyperlinks (a program's own links, whose visible text may differ
// from their target) take the same way through `xterm`'s `linkHandler`; the hover shows the real target.
import type { IBufferLine, IBufferRange, ILink, ILinkHandler, Terminal } from "@xterm/xterm";
import { classifyLink } from "../ui/documents/markdown/links";

export type TerminalLinkTarget =
  /** A web address (http, https, mailto), opened by the desktop. */
  | { kind: "url"; url: string }
  /** A project file (a wire path relative to the root), opened in Documents at the line and column when given. */
  | { kind: "file"; path: string; line: number | null; column: number | null };

/** What the terminal's links need from the app. */
export interface TerminalLinkDeps {
  /** The project root (absolute). */
  root(): string | undefined;
  /** The shell's directory, relative to the root ("." for the root). */
  cwd(): string | null;
  /** Whether `path` (a wire path) is a file of the project; links are shown only for files that exist. */
  isFile(path: string): Promise<boolean>;
  open(target: TerminalLinkTarget): void;
  /** A link that is not followed: the user hears why. */
  refuse(reason: string): void;
  /** The hover text for a link (the pane's tooltip), or null when the pointer leaves it. */
  hint(text: string | null): void;
}

/** A link found in a line of text: `[start, end)` in UTF-16 units. */
export interface FoundLink {
  start: number;
  end: number;
  text: string;
}

export interface FoundPath extends FoundLink {
  /** The path as written (without its `:line:column`). */
  path: string;
  line: number | null;
  column: number | null;
}

const URL_RE = /\b(?:https?:\/\/|mailto:)[^\s<>"'`]+/gi;

/** Removes punctuation that ends a sentence rather than the address; a closing bracket stays when it is balanced. */
function trimTrailing(text: string): string {
  let t = text;
  for (;;) {
    const last = t.at(-1);
    if (last === undefined) return t;
    if (".,;:!?'\"".includes(last)) {
      t = t.slice(0, -1);
      continue;
    }
    const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
    const open = pairs[last];
    if (open && t.split(open).length - 1 < t.split(last).length - 1) {
      t = t.slice(0, -1);
      continue;
    }
    return t;
  }
}

/** Web addresses (http, https, mailto) in `text`. */
export function findUrls(text: string): FoundLink[] {
  const out: FoundLink[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = trimTrailing(m[0]);
    if (/^(https?:\/\/|mailto:)$/i.test(url)) continue;
    out.push({ start: m.index, end: m.index + url.length, text: url });
  }
  return out;
}

/** Words that may be paths: no blanks, quotes or brackets; a compiler's `(12,3)` stays attached. */
const TOKEN_RE = /[^\s"'`<>|;,=()[\]{}]+(?:\(\d+,\d+\))?/g;
/** `path:line`, `path:line:column` or `path(line,column)` (TypeScript's format). */
const POSITION_RE = /^(.+?)(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))$/;

const positive = (s: string | undefined): number | null => {
  if (s === undefined) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * Words in `text` that look like file paths: with a `/`, or a name with an extension (`main.rs`), optionally followed
 * by `:line[:column]`. Whether the file exists is checked later; web addresses are left to `findUrls`.
 */
export function findPaths(text: string): FoundPath[] {
  const out: FoundPath[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    let word = m[0];
    // Leading punctuation such as a quote's remains or a list marker is not part of the path.
    const lead = /^[:.,!?*]+(?=[^./])/.exec(word)?.[0].length ?? 0;
    word = trimTrailing(word.slice(lead));
    const start = m.index + lead;
    if (word === "") continue;
    // file:// addresses name a path; other schemes are web addresses (`findUrls`) or nothing.
    if (/^([a-z][a-z0-9+.-]*:\/\/|mailto:)/i.test(word) && !/^file:\/\//i.test(word)) continue;
    const pos = POSITION_RE.exec(word);
    let path = word;
    let line: number | null = null;
    let column: number | null = null;
    if (pos) {
      path = pos[1]!;
      line = positive(pos[2] ?? pos[4]);
      column = positive(pos[3] ?? pos[5]);
      if (line === null) continue;
    }
    path = path.replace(/:+$/, "");
    const name = path.split("/").at(-1) ?? "";
    const looksLikePath =
      /^file:\/\//i.test(path) ||
      (path.includes("/") && /[\w-]/.test(path) && !path.startsWith("//")) ||
      /^[\w@+-][\w.@+-]*\.[a-z][a-z0-9_-]*$/i.test(name);
    if (!looksLikePath) continue;
    out.push({ start, end: start + word.length, text: word, path, line, column });
  }
  return out;
}

/** Joins `ref` to the folder `base` (both relative to the root); null when it would leave the root. */
function join(base: string, ref: string): string | null {
  const parts = base.split("/").filter((s) => s !== "" && s !== ".");
  for (const seg of ref.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length === 0 ? null : parts.join("/");
}

/**
 * The wire path of `written` (a path printed in the terminal) inside the project, or null when it lies outside: an
 * absolute path under `root`, a `file://` address of one, or a path relative to the shell's directory `cwd`.
 */
export function resolveTerminalPath(
  root: string | undefined,
  cwd: string | null,
  written: string,
): string | null {
  if (!root) return null;
  let path = written;
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname !== "" && url.hostname !== "localhost") return null;
      path = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
  }
  if (path.startsWith("~")) return null; // the home folder is not known here
  const base = root.replace(/\/+$/, "");
  if (path.startsWith("/")) {
    if (path !== base && !path.startsWith(`${base}/`)) return null;
    return join("", path.slice(base.length));
  }
  return join(cwd ?? ".", path);
}

/** What a Ctrl+click on an OSC 8 hyperlink `uri` opens, or why it is refused. */
export function classifyUri(
  root: string | undefined,
  uri: string,
): TerminalLinkTarget | { kind: "blocked"; reason: string } {
  if (/^file:\/\//i.test(uri)) {
    const path = resolveTerminalPath(root, null, uri);
    return path === null
      ? { kind: "blocked", reason: "it points outside the project" }
      : { kind: "file", path, line: null, column: null };
  }
  const gate = classifyLink(null, uri);
  if (gate.kind === "external") return { kind: "url", url: gate.url };
  return {
    kind: "blocked",
    reason: gate.kind === "blocked" ? gate.reason : "it is not a web address or a project file",
  };
}

/** The text of a terminal line and where each of its UTF-16 units is drawn (1-based cells). */
export interface LineText {
  text: string;
  /** Per UTF-16 unit: its first cell (`x`, `y`) and how many cells it covers. */
  cells: { x: number; y: number; width: number }[];
}

/** Rows read at most for one logical line (a wrapped line of more is cut there). */
const MAX_ROWS = 16;

type BufferLike = {
  getLine(y: number): IBufferLine | undefined;
  getNullCell?: () => unknown;
};

/**
 * The logical line through buffer row `y` (0-based): the row with its wrapped neighbours, so a long address that
 * wrapped is one link.
 */
export function logicalLine(buffer: BufferLike, y: number): LineText & { first: number } {
  let first = y;
  while (first > 0 && y - first < MAX_ROWS && buffer.getLine(first)?.isWrapped) first--;
  const text: string[] = [];
  const cells: LineText["cells"] = [];
  for (let row = first; row < first + MAX_ROWS; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    if (row > first && !line.isWrapped) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell) break;
      const width = cell.getWidth();
      if (width === 0) continue; // the right half of a wide character
      const chars = cell.getChars() || " ";
      for (let i = 0; i < chars.length; i++) {
        text.push(chars[i]!);
        cells.push({ x: x + 1, y: row + 1, width });
      }
    }
  }
  return { text: text.join(""), cells, first };
}

/** The buffer range of `[start, end)` in `line` (end inclusive, as xterm wants it). */
export function rangeOf(line: LineText, start: number, end: number): IBufferRange {
  const a = line.cells[start]!;
  const b = line.cells[end - 1]!;
  return { start: { x: a.x, y: a.y }, end: { x: b.x + b.width - 1, y: b.y } };
}

/** Whether a mouse event asks to follow a link: Ctrl (or Cmd) held, the primary button. */
export const followsLink = (e: Pick<MouseEvent, "ctrlKey" | "metaKey" | "button">): boolean =>
  (e.ctrlKey || e.metaKey) && e.button === 0;

const HINT = "Ctrl+click to open";

/** Paths whose existence was checked recently (hovering a line asks again and again). */
const CHECK_TTL_MS = 5000;

/**
 * Registers the terminal's link provider and returns its removal; also sets `linkHandler` for OSC 8 hyperlinks.
 */
export function attachLinks(t: Terminal, deps: TerminalLinkDeps): () => void {
  const checked = new Map<string, { ok: Promise<boolean>; at: number }>();
  const isFile = (path: string) => {
    const now = Date.now();
    const hit = checked.get(path);
    if (hit && now - hit.at < CHECK_TTL_MS) return hit.ok;
    const ok = deps.isFile(path).catch(() => false);
    if (checked.size > 200) checked.clear();
    checked.set(path, { ok, at: now });
    return ok;
  };
  const link = (range: IBufferRange, text: string, target: TerminalLinkTarget): ILink => ({
    range,
    text,
    activate: (e) => {
      if (followsLink(e)) deps.open(target);
    },
    hover: () => deps.hint(`${HINT}: ${text}`),
    leave: () => deps.hint(null),
  });

  const provider = t.registerLinkProvider({
    provideLinks(y, callback) {
      let line: ReturnType<typeof logicalLine>;
      try {
        line = logicalLine(t.buffer.active, y - 1);
      } catch {
        callback(undefined);
        return;
      }
      const onRow = (r: IBufferRange) => r.start.y <= y && r.end.y >= y;
      const urls = findUrls(line.text);
      const links: ILink[] = [];
      for (const u of urls) {
        const range = rangeOf(line, u.start, u.end);
        const gate = classifyLink(null, u.text);
        if (gate.kind === "external" && onRow(range))
          links.push(link(range, u.text, { kind: "url", url: gate.url }));
      }
      const inUrl = (p: FoundLink) => urls.some((u) => p.start < u.end && p.end > u.start);
      const root = deps.root();
      const cwd = deps.cwd();
      const paths = findPaths(line.text)
        .filter((p) => !inUrl(p))
        .map((p) => ({ p, range: rangeOf(line, p.start, p.end) }))
        .filter(({ range }) => onRow(range))
        .map(({ p, range }) => {
          const tries = [resolveTerminalPath(root, cwd, p.path)];
          // Git's diff headers: `a/src/x.ts`, `b/src/x.ts`.
          if (/^[ab]\//.test(p.path)) tries.push(resolveTerminalPath(root, cwd, p.path.slice(2)));
          return { p, range, tries: tries.filter((x): x is string => x !== null) };
        })
        .filter(({ tries }) => tries.length > 0);
      if (paths.length === 0) {
        callback(links.length ? links : undefined);
        return;
      }
      void Promise.all(
        paths.map(async ({ p, range, tries }) => {
          for (const path of tries)
            if (await isFile(path))
              return link(range, p.text, {
                kind: "file",
                path,
                line: p.line,
                column: p.column,
              });
          return null;
        }),
      ).then((found) => {
        const all = [...links, ...found.filter((l): l is ILink => l !== null)];
        callback(all.length ? all : undefined);
      });
    },
  });

  const handler: ILinkHandler = {
    // file:// links reach the handler too; everything else is refused there.
    allowNonHttpProtocols: true,
    activate: (e, uri) => {
      if (!followsLink(e)) return;
      const target = classifyUri(deps.root(), uri);
      if (target.kind === "blocked") deps.refuse(target.reason);
      else if (target.kind === "url") deps.open(target);
      else
        void isFile(target.path).then((ok) =>
          ok ? deps.open(target) : deps.refuse("it is not a file of the project"),
        );
    },
    hover: (_e, uri) => deps.hint(`${HINT}: ${uri}`),
    leave: () => deps.hint(null),
  };
  t.options.linkHandler = handler;

  return () => {
    provider.dispose();
    deps.hint(null);
  };
}
