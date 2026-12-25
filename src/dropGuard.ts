// WebKit's default for a dropped link (for example one dragged out of the rendered HTML view) is to
// load it in the main frame: whatever no part of Kodare handled is cancelled here, last.
export function installDropGuard(target: Pick<Window, "addEventListener" | "removeEventListener">) {
  const cancel = (e: Event) => {
    if (!e.defaultPrevented) e.preventDefault();
  };
  // A drop event only arrives where dragover was cancelled.
  target.addEventListener("dragover", cancel);
  target.addEventListener("drop", cancel);
  return () => {
    target.removeEventListener("dragover", cancel);
    target.removeEventListener("drop", cancel);
  };
}

/**
 * WebKit's own context menu (Reload, Back, Inspect, …) shows only where there is text to copy or
 * paste.
 */
export function installContextMenuGuard(
  target: Pick<Window, "addEventListener" | "removeEventListener" | "getSelection">,
) {
  const guard = (e: Event) => {
    if (e.defaultPrevented) return;
    const el = e.target instanceof Element ? e.target : null;
    const editable = el?.closest('input, textarea, [contenteditable="true"], [contenteditable=""]');
    const selection = target.getSelection();
    const selected =
      selection !== null &&
      selection.rangeCount > 0 &&
      selection.toString() !== "" &&
      el !== null &&
      selection.getRangeAt(0).intersectsNode(el);
    if (!editable && !selected) e.preventDefault();
  };
  target.addEventListener("contextmenu", guard);
  return () => target.removeEventListener("contextmenu", guard);
}
