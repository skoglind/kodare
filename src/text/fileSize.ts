/** "17 GB", "1.2 MB", "340 KB", "12 bytes": of files and of memory. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  let size = bytes / 1024;
  let unit = 0;
  while (Math.round(size) >= 1024 && unit < 2) {
    size /= 1024;
    unit += 1;
  }
  return `${size < 9.95 ? size.toFixed(1) : Math.round(size)} ${["KB", "MB", "GB"][unit]}`;
}
