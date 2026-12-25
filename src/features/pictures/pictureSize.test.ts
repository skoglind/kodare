import { expect, it } from "vitest";
import { pictureSize } from "./pictureSize";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );
const zeros = (n: number): number[] => Array<number>(n).fill(0);

const PNG = bytes([0x89], "PNG\r\n", [0x1a, 0x0a], zeros(4), "IHDR", [0, 0, 2, 0], [0, 0, 1, 0]);

it.each([
  ["PNG", PNG, 512, 256],
  ["GIF", bytes("GIF89a", [0x40, 1, 0xf0, 0]), 320, 240],
  // Its height is negative when the rows go from the top.
  ["BMP", bytes("BM", zeros(16), [10, 0, 0, 0], [0xf6, 0xff, 0xff, 0xff]), 10, 10],
  [
    "WebP, extended",
    bytes("RIFF", zeros(4), "WEBPVP8X", zeros(8), [99, 0, 0], [49, 0, 0]),
    100,
    50,
  ],
  [
    "WebP, lossless",
    bytes("RIFF", zeros(4), "WEBPVP8L", zeros(4), [0x2f], [99, 0x40, 0x0c, 0]),
    100,
    50,
  ],
  ["WebP", bytes("RIFF", zeros(4), "WEBPVP8 ", zeros(10), [100, 0, 50, 0]), 100, 50],
  [
    "JPEG, after another segment",
    bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1], [0xff, 0xff, 0xc2, 0, 11, 8, 0, 50, 0, 100]),
    100,
    50,
  ],
])("%s", (_name, picture, width, height) => {
  expect(pictureSize(picture)).toEqual({ width, height });
  // Cut anywhere before its size, it is no picture, and nothing throws.
  for (let n = 0; n < 10; n++) expect(pictureSize(picture.slice(0, n))).toBeNull();
});

it("is null for something else, a picture without a surface and a JPEG that leads nowhere", () => {
  expect(pictureSize(bytes("<html><script>alert(1)</script>"))).toBeNull();
  expect(pictureSize(PNG.map((b, i) => (i >= 16 ? 0 : b)))).toBeNull();
  expect(pictureSize(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0], zeros(100)))).toBeNull();
  expect(pictureSize(bytes([0xff, 0xd8], Array<number>(1000).fill(0xff)))).toBeNull();
});
