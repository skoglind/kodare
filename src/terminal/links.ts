// Links in terminal output, opened by Ctrl+click only. The output is untrusted text: an address goes through
// `classifyLink`, and a path opens only inside the project; the backend checks both again. OSC 8 links, whose text
// may differ from their target, take the same way, the hover shows the real target, and one whose text is another
// site's address asks first.
import { joinRelative } from "../state/paths";
import { keyText } from "../state/shortcuts";
import type { IBufferLine, IBufferRange, ILink, ILinkHandler, Terminal } from "@xterm/xterm";
import { classifyLink, namesOtherSite } from "../state/links";
import { visible } from "../text/visible";
import { monotonic } from "../text/when";

export type TerminalLinkTarget =
  | { kind: "url"; url: string }
  /** A wire path relative to the root. */
  | { kind: "file"; path: string; line: number | null; column: number | null };

interface TerminalLinkDeps {
  root(): string | undefined;
  /** Relative to the root ("." for the root). */
  cwd(): string | null;
  /** Links are shown only for files that exist. */
  isFile(path: string): Promise<boolean>;
  open(target: TerminalLinkTarget): void;
  /** Opens the address once the user agrees. */
  ask(url: string): void;
  refuse(reason: string): void;
  /** Null when the pointer leaves the link. */
  hint(text: string | null): void;
}

/** `[start, end)` in UTF-16 units. */
interface FoundLink {
  start: number;
  end: number;
  text: string;
}

interface FoundPath extends FoundLink {
  /** Without its `:line:column`. */
  path: string;
  line: number | null;
  column: number | null;
}

const URL_RE = /\b(?:https?:\/\/|mailto:)[^\s<>"'`]+/gi;

/** Removes punctuation that ends a sentence rather than the address; a balanced closing bracket stays. */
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

function findUrls(text: string): FoundLink[] {
  const out: FoundLink[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = trimTrailing(m[0]);
    if (/^(https?:\/\/|mailto:)$/i.test(url)) continue;
    out.push({ start: m.index, end: m.index + url.length, text: url });
  }
  return out;
}

/** No blanks, quotes or brackets; a compiler's `(12,3)` stays attached. */
const TOKEN_RE = /[^\s"'`<>|;,=()[\]{}]+(?:\(\d+,\d+\))?/g;
/** `path:line`, `path:line:column` or `path(line,column)` (TypeScript's format). */
const POSITION_RE = /^(.+?)(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))$/;

const positive = (s: string | undefined): number | null => {
  if (s === undefined) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Words that look like file paths; whether the file exists is checked later. */
function findPaths(text: string): FoundPath[] {
  const out: FoundPath[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    let word = m[0];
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

/** The wire path of a path printed in the terminal, or null when it lies outside the project. */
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
  if (path.startsWith("~")) return null;
  const base = root.replace(/\/+$/, "");
  if (path.startsWith("/")) {
    if (path !== base && !path.startsWith(`${base}/`)) return null;
    return joinRelative("", path.slice(base.length)) || null;
  }
  return joinRelative(cwd ?? "", path) || null;
}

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

/** The text of a line and where each of its UTF-16 units is drawn (1-based cells). */
interface LineText {
  text: string;
  cells: { x: number; y: number; width: number }[];
}

/** Rows read at most for one wrapped line. */
const MAX_ROWS = 16;

type BufferLike = {
  getLine(y: number): IBufferLine | undefined;
  getNullCell?: () => unknown;
};

/** Row `y` (0-based) with its wrapped neighbours, so a long address that wrapped is one link. */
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

/** The end is inclusive, as xterm wants it. */
export function rangeOf(line: LineText, start: number, end: number): IBufferRange {
  const a = line.cells[start]!;
  const b = line.cells[end - 1]!;
  return { start: { x: a.x, y: a.y }, end: { x: b.x + b.width - 1, y: b.y } };
}

/** What a link of a program's own shows. xterm gives one row of it: a row that began further up is read from there. */
export function textIn(buffer: BufferLike, range: IBufferRange): string {
  const line = logicalLine(buffer, range.start.y - 1);
  const at = (x: number, y: number) => line.cells.findIndex((c) => c.y === y && c.x >= x);
  let start = at(range.start.x, range.start.y);
  if (start < 0) return "";
  if (range.start.x === 1) while (start > 0 && !/\s/.test(line.text[start - 1]!)) start--;
  const after = line.cells.findIndex(
    (c) => c.y > range.end.y || (c.y === range.end.y && c.x > range.end.x),
  );
  return line.text.slice(start, after < 0 ? undefined : after);
}

const followsLink = (e: Pick<MouseEvent, "ctrlKey" | "metaKey" | "button">): boolean =>
  (e.ctrlKey || e.metaKey) && e.button === 0;

const HINT = keyText("Mod+click to open");

/** Hovering a line asks for the same paths again and again. */
const CHECK_TTL_MS = 5000;

/** Returns the removal; also sets `linkHandler` for OSC 8 links. */
export function attachLinks(t: Terminal, deps: TerminalLinkDeps): () => void {
  const checked = new Map<string, { ok: Promise<boolean>; at: number }>();
  const isFile = (path: string) => {
    const now = monotonic();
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
    hover: () => deps.hint(`${HINT}: ${visible(text)}`),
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
    activate: (e, uri, range) => {
      if (!followsLink(e)) return;
      const target = classifyUri(deps.root(), uri);
      if (target.kind === "blocked") deps.refuse(target.reason);
      else if (target.kind === "url") {
        if (namesOtherSite(textIn(t.buffer.active, range), target.url)) deps.ask(target.url);
        else deps.open(target);
      } else
        void isFile(target.path).then((ok) =>
          ok ? deps.open(target) : deps.refuse("it is not a file of the project"),
        );
    },
    hover: (_e, uri) => deps.hint(`${HINT}: ${visible(uri)}`),
    leave: () => deps.hint(null),
  };
  t.options.linkHandler = handler;

  return () => {
    provider.dispose();
    deps.hint(null);
  };
}
