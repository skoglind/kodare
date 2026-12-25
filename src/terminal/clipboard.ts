// The terminal's clipboard: copy, paste, the primary selection and the middle click.
import type { Terminal } from "@xterm/xterm";
import type { Ipc } from "../ipc/commands";
import { CTRL_V, ctrlVOutcome, isPictureData, type PromptKeys, sanitizePaste } from "./keys";

interface TerminalClipboardDeps {
  ipc: Pick<Ipc, "clipboardRead" | "clipboardWrite">;
  /** Null: none but a plain terminal's. */
  promptKeys(): PromptKeys | null;
  send(data: string): void;
  /** Whether the find bar is open: the matches it selects do not become the primary selection. */
  finding(): boolean;
  report(what: string, e: unknown): void;
  inform(text: string): void;
}

interface TerminalClipboard {
  copy(): void;
  paste(which: "clipboard" | "primary"): void;
  /** Plain Ctrl+V: see `ctrlVOutcome`. */
  contextPaste(): void;
  dispose(): void;
}

export function attachClipboard(
  t: Terminal,
  el: HTMLElement,
  { ipc, promptKeys, send, finding, report, inform }: TerminalClipboardDeps,
): TerminalClipboard {
  let disposed = false;
  const copy = () => {
    const text = t.getSelection();
    if (text) ipc.clipboardWrite("clipboard", text).catch((e) => report("Could not copy", e));
  };
  /** A clipboard without text: an agent that can attach the picture itself is told to. */
  const paste = (which: "clipboard" | "primary") => {
    ipc
      .clipboardRead(which)
      .then((text) => {
        // Control characters could end bracketed paste early and run the rest as typed input.
        const clean = text && !isPictureData(text) ? sanitizePaste(text) : "";
        if (disposed) return;
        const picture = promptKeys()?.picture;
        if (clean) t.paste(clean);
        else if (which === "primary") return;
        else if (picture) send(picture);
        else inform("The clipboard has no text to paste.");
      })
      .catch((e) => report("Could not paste", e));
  };

  // A program that receives mouse events itself (vim) keeps the middle click.
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  const onSelection = t.onSelectionChange(() => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      if (finding()) return; // a match the find bar selected
      const text = t.getSelection();
      if (text) void ipc.clipboardWrite("primary", text).catch(() => undefined);
    }, 100);
  });
  const mouseTracked = () => t.modes.mouseTrackingMode !== "none";
  const onMouseDown = (e: MouseEvent) => {
    // Stops WebKit's own middle-click paste into xterm's hidden input field (it would paste twice).
    if (e.button === 1 && !mouseTracked()) e.preventDefault();
  };
  const onMouseUp = (e: MouseEvent) => {
    if (e.button === 1 && !mouseTracked()) {
      e.preventDefault();
      paste("primary");
    }
  };
  // Native paste events (Shift+Insert, WebKit's own) would reach xterm unsanitised.
  const onPasteEvent = (e: ClipboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    const clean = isPictureData(text) ? "" : sanitizePaste(text);
    if (disposed) return;
    if (clean) t.paste(clean);
    else paste("clipboard");
  };
  el.addEventListener("mousedown", onMouseDown, true);
  el.addEventListener("mouseup", onMouseUp, true);
  el.addEventListener("paste", onPasteEvent, true);

  return {
    copy,
    paste,
    contextPaste() {
      const outcome = ctrlVOutcome(promptKeys(), t.buffer.active.type === "alternate");
      if (outcome === "send") send(CTRL_V);
      else paste("clipboard");
    },
    dispose() {
      disposed = true;
      onSelection.dispose();
      clearTimeout(selectionTimer);
      el.removeEventListener("mousedown", onMouseDown, true);
      el.removeEventListener("mouseup", onMouseUp, true);
      el.removeEventListener("paste", onPasteEvent, true);
    },
  };
}
