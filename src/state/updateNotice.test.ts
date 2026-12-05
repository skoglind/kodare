// T-INV-27 — the "new version available" notice's state: asked at start and again later (the backend's gate decides
// whether a request goes out), one notice per version, dismissed versions not shown again in this run.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateCheck } from "../ipc/types";
import { createUpdateNotice, updateHeadline, updateHow } from "./updateNotice";

const check = (over: Partial<UpdateCheck> = {}): UpdateCheck => ({
  current: "26.4.0373",
  latest: "26.4.0380",
  available: true,
  development: false,
  url: "https://github.com/skoglind/kodare/releases/tag/v26.4.380",
  install: "deb",
  ...over,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("updateNotice", () => {
  it("words the notice per install kind; dnf users are told dnf updates it", () => {
    expect(updateHeadline(check())).toBe("Kodare 26.4.0380 is available.");
    expect(updateHow("dnfRepository")).toContain("dnf updates it");
    expect(updateHow("dnfRepository")).toContain("sudo dnf upgrade kodare");
    expect(updateHow("deb")).toContain(".deb");
    expect(updateHow("appImage")).toContain("AppImage");
    expect(updateHow("rpm")).toContain("dnf repository");
    expect(updateHow("other")).toContain("release page");
    // A Flatpak is never updated by Kodare or from the release page (TASK-000045).
    expect(updateHow("flatpak")).toContain("flatpak update app.kodare.Kodare");
    expect(updateHow("flatpak")).not.toContain("release page");
    expect(updateHow("macApp")).toContain(".dmg");
    expect(updateHow("homebrew")).toContain("brew upgrade --cask kodare");
  });

  it("shows a newer release once; nothing when the backend did not ask or the version is current", async () => {
    const answers: (UpdateCheck | null)[] = [null, check({ available: false }), check(), check()];
    const services = { check: vi.fn(async () => answers.shift() ?? null) };
    const n = createUpdateNotice(services);
    await n.poll();
    await n.poll();
    expect(n.store.getState().notice).toBeNull();
    await n.poll();
    const shown = n.store.getState().notice;
    expect(shown?.latest).toBe("26.4.0380");
    await n.poll();
    // The same version again: the same notice object, not a second one.
    expect(n.store.getState().notice).toBe(shown);
  });

  it("a dismissed version stays dismissed in this run; a newer one is shown", async () => {
    const answers = [check(), check(), check({ latest: "26.4.0390" })];
    const n = createUpdateNotice({ check: async () => answers.shift() ?? null });
    await n.poll();
    n.store.getState().dismiss();
    await n.poll();
    expect(n.store.getState().notice).toBeNull();
    await n.poll();
    expect(n.store.getState().notice?.latest).toBe("26.4.0390");
  });

  it("a failing check is quiet", async () => {
    const n = createUpdateNotice({
      check: () => Promise.reject({ kind: "Unavailable", message: "x" }),
    });
    await expect(n.poll()).resolves.toBeUndefined();
    expect(n.store.getState().notice).toBeNull();
  });

  it("asks only while the setting is on: at once, then at each interval; off stops it", async () => {
    vi.useFakeTimers();
    const services = { check: vi.fn(async () => null) };
    const n = createUpdateNotice(services);
    n.setEnabled(false, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(services.check).not.toHaveBeenCalled();
    n.setEnabled(true, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(services.check).toHaveBeenCalledTimes(1);
    // The settings read again with the setting still on: no extra request, one timer.
    n.setEnabled(true, 1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(services.check).toHaveBeenCalledTimes(3);
    n.setEnabled(false, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(services.check).toHaveBeenCalledTimes(3);
  });
});
