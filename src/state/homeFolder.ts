// The user's home folder for display (T-INV-57, UX-07): paths under it are shown with `~`, as shells do. The backend
// names it (`app_state_load`'s `homes`: `HOME` as given and its canonical path, e.g. Fedora Atomic's `/var/home/<name>`
// behind `/home/<name>`), so another user's `/home/<name>` stays as it is and `/root` or `/var/home/<name>` is
// shortened too.

let homes: readonly string[] = [];

/** Absolute, without a trailing slash, never `/` itself; the longest first so the most specific one wins. */
function clean(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const h of list) {
    const trimmed = h.replace(/\/+$/, "");
    if (trimmed.startsWith("/")) out.add(trimmed);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Records the home folder's spellings (once, when the app state is loaded). */
export function setHomeFolders(list: readonly string[]): void {
  homes = clean(list);
}

/** The home folder's spellings, longest first; none before the app state is loaded. */
export function homeFolders(): readonly string[] {
  return homes;
}

/** `path` with a leading home folder as `~` (`/home/u` → `~`, `/home/u/src` → `~/src`); other paths unchanged. */
export function tildePath(path: string, list: readonly string[] = homes): string {
  for (const home of clean(list)) {
    if (path === home) return "~";
    if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  }
  return path;
}
