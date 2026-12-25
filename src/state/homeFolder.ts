// The backend names the home folder (`HOME` as given and its canonical path, e.g.
// `/var/home/<name>` behind `/home/<name>`), so another user's home stays as it is.

let homes: readonly string[] = [];

/** Never `/` itself; the longest first so the most specific one wins. */
function clean(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const h of list) {
    const trimmed = h.replace(/\/+$/, "");
    if (trimmed.startsWith("/")) out.add(trimmed);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

export function setHomeFolders(list: readonly string[]): void {
  homes = clean(list);
}

export function homeFolders(): readonly string[] {
  return homes;
}

export function tildePath(path: string, list: readonly string[] = homes): string {
  for (const home of clean(list)) {
    if (path === home) return "~";
    if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  }
  return path;
}
