/** Of `--name` on :root; undefined when unset or without a document (tests). */
export function themeToken(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined;
}
