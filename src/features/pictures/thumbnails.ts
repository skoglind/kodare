// Small versions of the pictures, made when their place comes into view: a few at a time, never of a picture that
// takes much memory to decode, and the latest ones are remembered. Nothing in a picture runs: it is only ever decoded
// as an image or, an SVG, shown in an <img>, where the engine runs no script and loads nothing.
import type { Picture } from "../../ipc/types";
import { isSvg } from "../../state/documents";
import { pictureSize } from "./pictureSize";

/** Both sides, in pixels: twice a tile's. */
const THUMB_SIDE = 320;
export const MAX_FILE = 16 * 1024 * 1024;
const MAX_PIXELS = 25_000_000;
export const MAX_SVG = 256 * 1024;
const AT_ONCE = 2;
const REMEMBERED = 300;

export type Thumbnail =
  { kind: "shown"; url: string } | { kind: "svg" } | { kind: "large" } | { kind: "broken" };

export interface ThumbnailServices {
  read(projectId: string, path: string): Promise<ArrayBuffer>;
  /** Decodes and draws it no larger than THUMB_SIDE; rejects for a broken one. */
  shrink(picture: Blob): Promise<Blob>;
}

/**
 * Drawn only when its cost grows with its length: nested <use>, filters, patterns and the like can keep the window
 * busy for minutes from a few lines, and an animation never ends.
 */
export function isPlainSvg(text: string): boolean {
  return (
    /<svg[\s>]/i.test(text) &&
    !/<(?:[\w-]+:)?(?:use|filter|pattern|mask|image|foreignObject|script|set|animate\w*)\b|<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|@import|@keyframes|\b(?:filter|animation|transition)\s*:/i.test(
      text,
    )
  );
}

/** Halved until less than twice the size asked for: in one step the engine skips most of a large picture's pixels. */
function stepsTo(from: number, to: number): number[] {
  const steps: number[] = [];
  for (let side = from / 2; side > to; side /= 2) steps.push(Math.round(side));
  return [...steps, Math.min(from, to)];
}

function drawn(source: ImageBitmap | HTMLCanvasElement, side: number): HTMLCanvasElement {
  const scale = side / Math.max(source.width, source.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function shrinkInBrowser(picture: Blob): Promise<Blob> {
  // Turned as its EXIF data say.
  const bitmap = await createImageBitmap(picture);
  try {
    let small: ImageBitmap | HTMLCanvasElement = bitmap;
    for (const side of stepsTo(Math.max(bitmap.width, bitmap.height), THUMB_SIDE))
      small = drawn(small, side);
    const canvas = small as HTMLCanvasElement;
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("not drawn"))), "image/png"),
    );
  } finally {
    bitmap.close();
  }
}

export interface Thumbnails {
  /** Null when the place went out of view before its turn. A file that cannot be read rejects. */
  load(projectId: string, picture: Picture, signal: AbortSignal): Promise<Thumbnail | null>;
}

export function createThumbnails(services: ThumbnailServices): Thumbnails {
  /** The one used last is the last. */
  const made = new Map<string, Thumbnail>();
  const waiting: (() => void)[] = [];
  let running = 0;

  const remember = (key: string, thumbnail: Thumbnail) => {
    made.set(key, thumbnail);
    for (const [old, t] of made) {
      if (made.size <= REMEMBERED) break;
      made.delete(old);
      // An <img> that shows it keeps what it has decoded.
      if (t.kind === "shown") URL.revokeObjectURL(t.url);
    }
  };

  const make = async (projectId: string, p: Picture): Promise<Thumbnail> => {
    if (p.size > (isSvg(p.path) ? MAX_SVG : MAX_FILE))
      return isSvg(p.path) ? { kind: "svg" } : { kind: "large" };
    const bytes = await services.read(projectId, p.path);
    if (isSvg(p.path)) {
      if (!isPlainSvg(new TextDecoder().decode(bytes))) return { kind: "svg" };
      const picture = new Blob([bytes], { type: "image/svg+xml" });
      return { kind: "shown", url: URL.createObjectURL(picture) };
    }
    const size = pictureSize(new Uint8Array(bytes));
    if (!size) return { kind: "broken" };
    if (size.width * size.height > MAX_PIXELS) return { kind: "large" };
    try {
      const small = await services.shrink(new Blob([bytes]));
      return { kind: "shown", url: URL.createObjectURL(small) };
    } catch {
      return { kind: "broken" };
    }
  };

  const turn = async (): Promise<void> => {
    if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
    running += 1;
  };
  const done = () => {
    running -= 1;
    waiting.shift()?.();
  };

  return {
    async load(projectId, picture, signal) {
      const key = `${projectId}\n${picture.path}\n${picture.savedAt}\n${picture.size}`;
      const ready = () => {
        const t = made.get(key);
        if (t) {
          made.delete(key);
          made.set(key, t);
        }
        return t;
      };
      const before = ready();
      if (before) return before;
      await turn();
      try {
        const meanwhile = ready();
        if (meanwhile || signal.aborted) return meanwhile ?? null;
        const thumbnail = await make(projectId, picture);
        remember(key, thumbnail);
        return thumbnail;
      } finally {
        done();
      }
    },
  };
}
