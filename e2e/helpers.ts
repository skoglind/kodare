// Helpers shared by the E2E specs. Not a spec itself: wdio.conf.ts only runs specs/*.e2e.ts.

/**
 * A run on a locked host screen (`E2E_DISPLAY=host E2E_ALLOW_LOCKED=1`, D-048): WebDriver pointer actions and
 * screenshots hang there, so a double click is dispatched as a DOM event instead, and checks that need a pointer drag
 * or a screenshot are skipped. Never set on the default virtual display (D-156), which has no lock screen.
 */
export const LOCKED = process.env.E2E_DISPLAY === "host" && !!process.env.E2E_ALLOW_LOCKED;

/** Double-clicks `el`: a real pointer double click, or the DOM event on a locked screen. */
export async function doubleClick(el: ChainablePromiseElement) {
  const node = await el;
  if (!LOCKED) {
    await node.doubleClick();
    return;
  }
  await browser.execute(
    (target: HTMLElement) => {
      target.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }),
      );
    },
    node as unknown as HTMLElement,
  );
}

/**
 * Drags the element's centre by (dx, dy) CSS pixels with an explicit pointer sequence moved in steps
 * (`dragAndDrop` is unreliable with WebKitWebDriver).
 */
export async function drag(selector: string, dx: number, dy = 0) {
  const el = await $(selector);
  const at = await el.getLocation();
  const size = await el.getSize();
  const x = Math.round(at.x + size.width / 2);
  const y = Math.round(at.y + size.height / 2);
  const steps = [0.25, 0.5, 0.75, 1].map((f) => ({
    type: "pointerMove",
    origin: "viewport" as const,
    x: x + Math.round(dx * f),
    y: y + Math.round(dy * f),
    duration: 50,
  }));
  await browser.performActions([
    {
      type: "pointer",
      id: "mouse",
      parameters: { pointerType: "mouse" },
      actions: [
        { type: "pointerMove", origin: "viewport", x, y },
        { type: "pointerDown", button: 0 },
        ...steps,
        { type: "pointerUp", button: 0 },
      ],
    },
  ]);
  await browser.releaseActions();
}

/**
 * The RGB colour at (x, y) of a PNG screenshot (base64, as WebDriver returns it): 8-bit RGB or RGBA, not interlaced.
 * Enough to tell what a frame paints, which no script can read.
 */
export async function pngPixel(
  base64: string,
  x: number,
  y: number,
): Promise<[number, number, number]> {
  const { inflateSync } = await import("node:zlib");
  const png = Buffer.from(base64, "base64");
  let width = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("ascii", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      const [depth, colour, , , interlace] = [data[8], data[9], data[10], data[11], data[12]];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0)
        throw new Error(
          `unsupported PNG (depth ${depth}, colour ${colour}, interlace ${interlace})`,
        );
      channels = colour === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  let prev = Buffer.alloc(stride);
  let line = prev;
  for (let row = 0; row <= y; row++) {
    const start = row * (stride + 1);
    const filter = raw[start]!;
    line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const add = [0, a, b, (a + b) >> 1, paeth][filter];
      if (add === undefined) throw new Error(`bad PNG filter ${filter}`);
      line[i] = (line[i]! + add) & 0xff;
    }
    prev = line;
  }
  const i = x * channels;
  return [line[i]!, line[i + 1]!, line[i + 2]!];
}

/** Lists the Files tree of the project region `scope` again (F5 in the tree; there is no toolbar button, F14-10). */
export async function refreshFiles(scope: string) {
  const tree = await $(`${scope} [role='tree'][aria-label='Files']`);
  await browser.execute((el) => (el as unknown as HTMLElement).focus(), tree);
  await browser.keys("F5");
}
