import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Picture } from "../../ipc/types";
import { createThumbnails, isPlainSvg, MAX_FILE, MAX_SVG } from "./thumbnails";

const picture = (path: string, over: Partial<Picture> = {}): Picture => ({
  ...{ path, size: 100, savedAt: 1, kept: false, review: null },
  ...over,
});
const png = (width: number, height: number): ArrayBuffer => {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b.buffer;
};
const text = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const signal = new AbortController().signal;

const revoked: string[] = [];
beforeEach(() => {
  let n = 0;
  revoked.length = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: () => `blob:${(n += 1)}`,
      revokeObjectURL: (url: string) => void revoked.push(url),
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function setup(answer: (path: string) => ArrayBuffer | Promise<ArrayBuffer> = () => png(10, 10)) {
  const read = vi.fn(async (_id: string, path: string) => answer(path));
  const shrink = vi.fn(async () => new Blob(["small"]));
  return { read, shrink, thumbnails: createThumbnails({ read, shrink }) };
}

it("a large file is not read, and one that would take much memory is not decoded", async () => {
  const t = setup(() => png(60_000, 60_000));
  const big = picture("a.png", { size: MAX_FILE + 1 });
  expect(await t.thumbnails.load("p", big, signal)).toEqual({ kind: "large" });
  const svg = picture("a.svg", { size: MAX_SVG + 1 });
  expect(await t.thumbnails.load("p", svg, signal)).toEqual({ kind: "svg" });
  expect(t.read).not.toHaveBeenCalled();
  expect(await t.thumbnails.load("p", picture("b.png"), signal)).toEqual({ kind: "large" });
  expect(t.shrink).not.toHaveBeenCalled();
});

it("makes two at a time, and none whose place has gone out of view before its turn", async () => {
  const waiting: (() => void)[] = [];
  const t = setup(() => new Promise((go) => waiting.push(() => go(png(10, 10)))));
  const left = new AbortController();
  const all = ["a", "b", "c", "d"].map((n) =>
    t.thumbnails.load("p", picture(`${n}.png`), n === "c" ? left.signal : signal),
  );
  await vi.waitFor(() => expect(t.read).toHaveBeenCalledTimes(2));
  left.abort();
  waiting.splice(0).forEach((go) => go());
  await vi.waitFor(() => expect(t.read).toHaveBeenCalledTimes(3));
  waiting.splice(0).forEach((go) => go());
  expect((await Promise.all(all)).map((x) => x?.kind)).toEqual([
    "shown",
    "shown",
    undefined,
    "shown",
  ]);
  expect(t.read.mock.calls.map((c) => c[1])).toEqual(["a.png", "b.png", "d.png"]);
});

it("a failed read leaves the others their turn", async () => {
  const t = setup((path) => {
    if (path.startsWith("x")) throw new Error("gone");
    return png(10, 10);
  });
  const failed = ["x1.png", "x2.png", "x3.png"].map((p) =>
    t.thumbnails.load("p", picture(p), signal),
  );
  expect((await Promise.allSettled(failed)).map((r) => r.status)).toEqual(
    Array(3).fill("rejected"),
  );
  expect(await t.thumbnails.load("p", picture("a.png"), signal)).toMatchObject({ kind: "shown" });
});

it("an SVG is drawn only when it is plain", async () => {
  const t = setup((path) =>
    text(path === "plain.svg" ? '<svg xmlns="x"><path d="M0 0"/></svg>' : "<svg><use/></svg>"),
  );
  expect(await t.thumbnails.load("p", picture("plain.svg"), signal)).toMatchObject({
    kind: "shown",
  });
  expect(await t.thumbnails.load("p", picture("heavy.svg"), signal)).toEqual({ kind: "svg" });
  expect(t.shrink).not.toHaveBeenCalled();
});

it.each([
  "<svg><script>alert(1)</script></svg>",
  '<svg><use href="#a"/></svg>',
  '<svg xmlns:s="x"><s:use href="#a"/></svg>',
  "<svg><filter id='f'/></svg>",
  "<svg><foreignObject/></svg>",
  "<svg><animateTransform/></svg>",
  '<svg style="filter: blur(9px)"/>',
  "<svg><style>@keyframes a {}</style></svg>",
  '<!DOCTYPE svg [<!ENTITY a "b">]><svg/>',
  "<html></html>",
])("not plain: %s", (svg) => expect(isPlainSvg(svg)).toBe(false));
