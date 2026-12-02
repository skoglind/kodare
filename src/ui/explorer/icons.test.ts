// AC-M3-33 — icon mapping: exact name, then the longest extension, then generic; bundled assets only.
import { describe, expect, it } from "vitest";
import {
  BY_EXTENSION,
  BY_NAME,
  ICONS,
  LIGHT_SUFFIX,
  decisionIcon,
  iconFor,
  iconName,
  iconNamed,
} from "./icons";

describe("iconName (AC-M3-33)", () => {
  it.each([
    ["package.json", "file", "nodejs"],
    ["Cargo.toml", "file", "rust"],
    ["Dockerfile", "file", "docker"],
    [".gitignore", "file", "git"],
    ["a.ts", "file", "typescript"],
    ["a.test.ts", "file", "test-ts"],
    ["a.rs", "file", "rust"],
    ["a.md", "file", "markdown"],
    ["README.md", "file", "readme"],
    ["a.png", "file", "image"],
    ["a.unknown", "file", "file"],
    ["Makefile", "file", "makefile"],
    [".env", "file", "tune"],
    [".env.local", "file", "tune"],
    ["vite.config.ts", "file", "vite"],
    ["archive.tar.gz", "file", "zip"],
    ["noext", "file", "file"],
    ["src", "dir", "folder"],
  ] as const)("%s → %s", (name, kind, icon) => {
    expect(iconName(name, kind)).toBe(icon);
  });

  it("treats names like object members as ordinary names (F-T-M3-05-10)", () => {
    for (const name of ["constructor", "__proto__", "toString", "a.valueOf", "a.constructor"]) {
      expect(iconName(name, "file")).toBe("file");
    }
  });

  it("uses the open folder icon for an expanded directory", () => {
    expect(iconName("src", "dir", true)).toBe("folder-open");
  });
});

describe("assets (AC-M3-33, D-036)", () => {
  it("every mapped icon is a bundled asset", () => {
    const mapped = new Set([
      ...Object.values(BY_NAME),
      ...Object.values(BY_EXTENSION),
      "file",
      "folder",
      "folder-open",
    ]);
    for (const icon of mapped) expect(ICONS.has(icon), icon).toBe(true);
  });

  it("no icon URL points to the network", () => {
    for (const url of ICONS.values()) expect(url).not.toMatch(/^https?:/i);
    expect(iconFor("a.unknown", "file")).toBe(ICONS.get("file"));
  });
});

describe("light variants of the near-white icons (T-THEME-e, TH-04)", () => {
  const html = document.documentElement;

  it("every light variant belongs to a bundled icon", () => {
    const light = [...ICONS.keys()].filter((n) => n.endsWith(LIGHT_SUFFIX));
    expect(light.sort()).toEqual(
      ["bun", "deno", "next", "pnpm", "toml", "webpack"].map((n) => n + LIGHT_SUFFIX),
    );
    for (const n of light) expect(ICONS.has(n.slice(0, -LIGHT_SUFFIX.length)), n).toBe(true);
  });

  it("the light theme shows the variant, the dark one the original; icons without one stay", () => {
    try {
      html.dataset.theme = "light";
      expect(iconFor("deno.json", "file")).toBe(ICONS.get("deno_light"));
      expect(iconFor("webpack.config.js", "file")).toBe(ICONS.get("webpack_light"));
      expect(iconFor("Cargo.toml", "file")).toBe(ICONS.get("rust"));
      expect(iconFor("a.toml", "file")).toBe(ICONS.get("toml_light"));
      expect(iconFor(".editorconfig", "file")).toBe(ICONS.get("editorconfig"));
      expect(iconNamed("console")).toBe(ICONS.get("console"));
      html.dataset.theme = "dark";
      expect(iconFor("deno.json", "file")).toBe(ICONS.get("deno"));
      expect(iconFor("a.toml", "file")).toBe(ICONS.get("toml"));
    } finally {
      delete html.dataset.theme;
    }
  });
});

describe("tab icon colours follow the palette (T-THEME-b)", () => {
  it("an icon drawn after <html data-theme> changes reads the token again", () => {
    const html = document.documentElement;
    const stroke = () => /stroke="([^"]*)"/.exec(decodeURIComponent(decisionIcon()))?.[1];
    html.style.setProperty("--icon-decision", "#f4b740");
    expect(stroke()).toBe("#f4b740");
    html.dataset.theme = "light";
    html.style.setProperty("--icon-decision", "#8a5a00");
    expect(stroke()).toBe("#8a5a00");
    delete html.dataset.theme;
    expect(stroke()).toBe("#f4b740");
    html.style.removeProperty("--icon-decision");
  });
});
