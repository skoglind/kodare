// AC-M3-33 — icon mapping: exact name, then the longest extension, then generic; bundled assets only.
import { describe, expect, it } from "vitest";
import { BY_EXTENSION, BY_NAME, ICONS, iconFor, iconName } from "./icons";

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
