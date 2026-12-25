// What a picture's first bytes say of it, before anything decodes it: a small file can hold a picture that takes
// gigabytes of memory. By content, not by the file's name.

export interface PictureSize {
  width: number;
  height: number;
}

const ascii = (b: Uint8Array, at: number, text: string): boolean =>
  b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Null for what is no PNG, JPEG, GIF, WebP or BMP, or ends before its size. */
export function pictureSize(bytes: Uint8Array): PictureSize | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (ascii(bytes, 1, "PNG\r\n") && ascii(bytes, 12, "IHDR"))
      return size(v.getUint32(16), v.getUint32(20));
    if (ascii(bytes, 0, "GIF8")) return size(v.getUint16(6, true), v.getUint16(8, true));
    if (ascii(bytes, 0, "BM"))
      return size(Math.abs(v.getInt32(18, true)), Math.abs(v.getInt32(22, true)));
    if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) return webp(bytes, v);
    if (v.getUint16(0) === 0xffd8) return jpeg(v);
  } catch (e) {
    // Past the end.
    if (!(e instanceof RangeError)) throw e;
  }
  return null;
}

const size = (width: number, height: number): PictureSize | null =>
  width > 0 && height > 0 ? { width, height } : null;

function webp(bytes: Uint8Array, v: DataView): PictureSize | null {
  if (ascii(bytes, 12, "VP8X"))
    return size(
      1 + v.getUint16(24, true) + (v.getUint8(26) << 16),
      1 + v.getUint16(27, true) + (v.getUint8(29) << 16),
    );
  if (ascii(bytes, 12, "VP8L")) {
    const bits = v.getUint32(21, true);
    return size(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
  }
  if (ascii(bytes, 12, "VP8 "))
    return size(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
  return null;
}

function jpeg(v: DataView): PictureSize | null {
  let at = 2;
  for (;;) {
    if (v.getUint8(at) !== 0xff) return null;
    const marker = v.getUint8(at + 1);
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // A frame's header; C4, C8 and CC are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return size(v.getUint16(at + 7), v.getUint16(at + 5));
    const length = v.getUint16(at + 2);
    if (length < 2 || marker === 0xda || marker === 0xd9) return null;
    at += 2 + length;
  }
}
