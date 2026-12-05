import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import type { Look, Theme } from "../ipc/types";
import {
  applyLook,
  applyTheme,
  DEFAULT_LOOK,
  followAppearance,
  fontFamilyOf,
  monoFont,
  nextZoom,
  themeOf,
  type LookSettings,
} from "./appearance";

// T-THEME-c (TH-02): the page shows the backend's effective theme on <html data-theme> and follows its changes.

const look = (theme: Theme, settings: Partial<LookSettings> = {}): Look => ({
  theme,
  ...DEFAULT_LOOK,
  ...settings,
});

const fresh = () => {
  const root = document.createElement("html");
  const store = createStore<{ theme: Theme }>(() => ({ theme: themeOf(root) }));
  const looks = createStore<{ look: LookSettings }>(() => ({ look: DEFAULT_LOOK }));
  return { root, store, looks };
};

describe("appearance (T-THEME-c)", () => {
  it("reads dark unless <html> says light", () => {
    const { root } = fresh();
    expect(themeOf(root)).toBe("dark");
    root.dataset.theme = "light";
    expect(themeOf(root)).toBe("light");
    root.dataset.theme = "sepia";
    expect(themeOf(root)).toBe("dark");
  });

  it("applies a theme to <html> and the store, and ignores anything else", () => {
    const { root, store } = fresh();
    applyTheme("light", root, store);
    expect(root.dataset.theme).toBe("light");
    expect(store.getState().theme).toBe("light");
    applyTheme("sepia" as Theme, root, store);
    expect(root.dataset.theme).toBe("light");
    applyTheme("dark", root, store);
    expect(root.dataset.theme).toBe("dark");
    expect(store.getState().theme).toBe("dark");
  });

  it("shows the backend's theme at start and follows every change", async () => {
    const { root, store } = fresh();
    let push: ((l: Look) => void) | undefined;
    await followAppearance(
      {
        appearanceListen: (onChange) => {
          push = onChange;
          return Promise.resolve(look("light"));
        },
      },
      root,
      store,
    );
    expect(root.dataset.theme).toBe("light");
    // What the window was built with (no initialization script here: dark), before the answer.
    expect(root.dataset.themeAtStart).toBe("dark");
    push!(look("dark"));
    expect(root.dataset.theme).toBe("dark");
    expect(store.getState().theme).toBe("dark");
    push!(look("light"));
    expect(store.getState().theme).toBe("light");
  });

  it("does not let the first answer undo a change that came before it", async () => {
    const { root, store } = fresh();
    await followAppearance(
      {
        appearanceListen: (onChange) => {
          onChange(look("dark"));
          return Promise.resolve(look("light"));
        },
      },
      root,
      store,
    );
    expect(root.dataset.theme).toBe("dark");
  });

  it("keeps the window's theme when the backend cannot be asked", async () => {
    const { root, store } = fresh();
    root.dataset.theme = "light";
    await followAppearance(
      { appearanceListen: () => Promise.reject(new Error("no backend")) },
      root,
      store,
    );
    expect(root.dataset.theme).toBe("light");
    expect(root.dataset.themeAtStart).toBe("light");
  });
});

describe("the look: zoom and fonts (T-INV-73)", () => {
  it("sets the fonts as CSS variables on <html>, and removes them for the defaults", () => {
    const { root, store, looks } = fresh();
    applyLook(
      look("dark", {
        zoom: 125,
        terminal: { fontFamily: '"Fira Code", monospace', cursorStyle: "bar", cursorBlink: false },
        editor: { fontFamily: "JetBrains Mono", fontSize: 15 },
      }),
      root,
      store,
      looks,
    );
    expect(root.style.getPropertyValue("--font-terminal")).toBe('"Fira Code", monospace');
    expect(root.style.getPropertyValue("--font-editor")).toBe("JetBrains Mono");
    expect(root.style.getPropertyValue("--font-editor-size")).toBe("15px");
    expect(root.dataset.zoom).toBe("125");
    expect(looks.getState().look.terminal.cursorStyle).toBe("bar");
    expect(looks.getState().look.zoom).toBe(125);
    applyLook(look("light"), root, store, looks);
    expect(root.style.getPropertyValue("--font-terminal")).toBe("");
    expect(root.style.getPropertyValue("--font-editor")).toBe("");
    expect(root.style.getPropertyValue("--font-editor-size")).toBe("");
    expect(root.dataset.theme).toBe("light");
    expect(looks.getState().look).toEqual(DEFAULT_LOOK);
  });

  it("does not notify the store when nothing changed", () => {
    const { root, store, looks } = fresh();
    let notified = 0;
    looks.subscribe(() => notified++);
    applyLook(look("dark"), root, store, looks);
    applyLook(look("dark"), root, store, looks);
    expect(notified).toBe(0);
    applyLook(look("dark", { zoom: 90 }), root, store, looks);
    expect(notified).toBe(1);
  });

  it("follows pushed looks in any window that listens", async () => {
    const { root, store, looks } = fresh();
    let push: ((l: Look) => void) | undefined;
    await followAppearance(
      {
        appearanceListen: (onChange) => {
          push = onChange;
          return Promise.resolve(look("dark"));
        },
      },
      root,
      store,
      looks,
    );
    push!(look("dark", { editor: { fontFamily: "", fontSize: 18 } }));
    expect(root.style.getPropertyValue("--font-editor-size")).toBe("18px");
    expect(looks.getState().look.editor.fontSize).toBe(18);
  });

  it("an empty font family is Kodare's monospace font", () => {
    expect(fontFamilyOf("")).toBe("monospace");
    expect(fontFamilyOf("  ")).toBe("monospace");
    expect(fontFamilyOf("Iosevka")).toBe("Iosevka");
    // macOS (TASK-000122): WKWebView's `monospace` is Courier, so the system's monospace font comes first.
    expect(monoFont(true)).toBe("ui-monospace, Menlo, monospace");
    expect(monoFont(false, true)).toBe('"Cascadia Mono", Consolas, monospace');
    expect(monoFont(false)).toBe("monospace");
  });

  it("steps the zoom like a browser, within 50–300 %, and resets to 100 %", () => {
    expect(nextZoom(100, 1)).toBe(110);
    expect(nextZoom(100, -1)).toBe(90);
    expect(nextZoom(110, -1)).toBe(100);
    expect(nextZoom(115, 1)).toBe(125);
    expect(nextZoom(115, -1)).toBe(110);
    expect(nextZoom(300, 1)).toBe(300);
    expect(nextZoom(50, -1)).toBe(50);
    expect(nextZoom(250, 0)).toBe(100);
  });
});
