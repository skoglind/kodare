// "New version available" (T-INV-27; SEC-04, STAB-16, PLAT-08; DEC-000016 `update_notice`: opt-in). The backend asks
// kodare.app only while `updates.check` is on, at most once a day (`update_check`). While the setting is on, this asks
// the backend at once and then every few hours while Kodare runs (the backend's gate decides whether a request goes
// out); while it is off, nothing is asked. One notice per new version: "Kodare X is available", how this install is
// updated, and the release page. About's "Check for updates" uses the same words (`updateHow`).
import { createStore, type StoreApi } from "zustand/vanilla";
import type { InstallKind, UpdateCheck } from "../ipc/types";

/** How often the backend is asked again while Kodare runs; it sends a request at most once a day. */
export const UPDATE_POLL_MS = 6 * 60 * 60 * 1000;

/** "Kodare 26.4.0380 is available." */
export const updateHeadline = (c: UpdateCheck): string => `Kodare ${c.latest} is available.`;

/** How a new version reaches this install. */
export function updateHow(install: InstallKind): string {
  switch (install) {
    case "dnfRepository":
      return "dnf updates it with the rest of the system (sudo dnf upgrade kodare).";
    case "rpm":
      return "Install the new RPM from the release page with dnf, or add Kodare's dnf repository so that dnf updates it.";
    case "deb":
      return "Install the new .deb from the release page with apt.";
    case "appImage":
      return "Download the new AppImage from the release page and use it in place of this one.";
    case "flatpak":
      return "Update it with flatpak update app.kodare.Kodare, or let your software centre update it from Kodare's Flatpak repository.";
    case "macApp":
      return "Download the new .dmg from the release page and drag Kodare into Applications again.";
    case "homebrew":
      return "Homebrew updates it (brew upgrade --cask kodare).";
    case "other":
      return "The packages are on the release page.";
  }
}

export interface UpdateNoticeState {
  /** The newer release shown, or null. */
  notice: UpdateCheck | null;
  dismiss(): void;
}

export type UpdateNoticeStoreApi = StoreApi<UpdateNoticeState>;

export interface UpdateNoticeServices {
  /** `update_check(false)`: null when the backend did not ask (off, a development build, checked today). */
  check(): Promise<UpdateCheck | null>;
}

export function createUpdateNotice(services: UpdateNoticeServices): {
  store: UpdateNoticeStoreApi;
  /** Asks the backend once; a newer release not dismissed in this run becomes the notice. Never throws. */
  poll(): Promise<void>;
  /** The setting's value, each time the settings are read: turned on, asks at once and then every `every` ms;
   * turned off, stops asking. */
  setEnabled(on: boolean, every?: number): void;
} {
  // The versions dismissed in this run: not shown again until the next start (and the next day's check).
  const dismissed = new Set<string>();
  const store = createStore<UpdateNoticeState>()((set, get) => ({
    notice: null,
    dismiss() {
      const n = get().notice;
      if (n) dismissed.add(n.latest);
      set({ notice: null });
    },
  }));
  async function poll() {
    let c: UpdateCheck | null;
    try {
      c = await services.check();
    } catch {
      // The automatic check is quiet: a failure waits for the next day (About's button says what went wrong).
      return;
    }
    if (!c || !c.available || dismissed.has(c.latest)) return;
    if (store.getState().notice?.latest === c.latest) return;
    store.setState({ notice: c });
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    store,
    poll,
    setEnabled(on, every = UPDATE_POLL_MS) {
      if (!on) {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
        return;
      }
      if (timer !== undefined) return;
      timer = setInterval(() => void poll(), every);
      void poll();
    },
  };
}
