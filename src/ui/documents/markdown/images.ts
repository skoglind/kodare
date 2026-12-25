// Per preview: different files, bytes in all, reads at a time.

export const IMAGE_MAX_COUNT = 50;
export const IMAGE_MAX_BYTES = 64 * 1024 * 1024;
export const IMAGE_READS = 4;

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

export const mimeOf = (path: string) =>
  MIME[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "";
