// Every window says when the user touches a key or the mouse in it: what Kodare does by itself while they are away
// waits for them (`src-tauri/src/keep_going.rs`).
const AT_MOST_EVERY_MS = 15_000;

export function followUser(
  target: Pick<Window, "addEventListener">,
  tell: () => Promise<void>,
  now: () => number = Date.now,
): void {
  let last = -Infinity;
  const here = () => {
    if (now() - last < AT_MOST_EVERY_MS) return;
    last = now();
    void tell().catch(() => undefined);
  };
  for (const act of ["keydown", "pointerdown", "wheel"] as const)
    target.addEventListener(act, here, { capture: true, passive: true });
}
