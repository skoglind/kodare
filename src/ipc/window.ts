// Native window and dialog access (Tauri). Injected into the UI as AppServices so components stay testable.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { toIpcError } from "./errors";

/** Native directory picker; resolves to the chosen absolute path, or null when cancelled. */
export async function pickDirectory(): Promise<string | null> {
  try {
    const chosen = await open({ directory: true, multiple: false, title: "Open folder" });
    return typeof chosen === "string" ? chosen : null;
  } catch (e) {
    throw toIpcError(e);
  }
}

/** Toggles window fullscreen (F11, AC-M1-05). */
export async function toggleFullscreen(): Promise<void> {
  try {
    const win = getCurrentWindow();
    await win.setFullscreen(!(await win.isFullscreen()));
  } catch (e) {
    throw toIpcError(e);
  }
}
