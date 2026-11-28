// Nothing dropped on Kodare's window navigates it (F-T-M4-12-01): WebKit's default for a dropped link — for example
// one dragged out of the rendered HTML view's frame — is to load it in the main frame. Drops that a part of Kodare
// handles (the editor, the Explorer) are theirs; whatever is left unhandled is cancelled here, last.
export function installDropGuard(target: Pick<Window, "addEventListener" | "removeEventListener">) {
  const cancel = (e: Event) => {
    if (!e.defaultPrevented) e.preventDefault();
  };
  // A drop event only arrives where dragover was cancelled; then its default (navigation) is cancelled too.
  target.addEventListener("dragover", cancel);
  target.addEventListener("drop", cancel);
  return () => {
    target.removeEventListener("dragover", cancel);
    target.removeEventListener("drop", cancel);
  };
}

/** WebKit's own context menu (Reload, Back, Inspect, …) never shows (source 14, F14-01): a right click keeps it only
 * where there is text to copy or paste — an input, an editor, or selected text. Kodare's own menus prevent the
 * default themselves. */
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
