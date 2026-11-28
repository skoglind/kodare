// AC-M3-21 — link and image targets in the Markdown preview.
import { describe, expect, it } from "vitest";
import { classifyImage, classifyLink, resolveRelative } from "./links";

describe("resolveRelative", () => {
  it("joins against the document's folder and never leaves the root", () => {
    expect(resolveRelative("docs/a.md", "b.md")).toBe("docs/b.md");
    expect(resolveRelative("docs/a.md", "../README.md")).toBe("README.md");
    expect(resolveRelative("docs/a.md", "./img/x.png")).toBe("docs/img/x.png");
    expect(resolveRelative("a.md", "../outside.md")).toBeNull();
    expect(resolveRelative("docs/a.md", "/etc/passwd")).toBeNull();
  });
});

describe("classifyLink (AC-M3-21)", () => {
  it.each([
    ["https://example.com", { kind: "external", url: "https://example.com" }],
    ["mailto:a@b.c", { kind: "external", url: "mailto:a@b.c" }],
    [
      "javascript:alert(1)",
      { kind: "blocked", reason: "only http, https and mailto links open outside Kodare" },
    ],
    [
      "  JavaScript:alert(1)",
      { kind: "blocked", reason: "only http, https and mailto links open outside Kodare" },
    ],
    [
      "file:///etc/passwd",
      { kind: "blocked", reason: "only http, https and mailto links open outside Kodare" },
    ],
    [
      "data:text/html,x",
      { kind: "blocked", reason: "only http, https and mailto links open outside Kodare" },
    ],
    ["#install", { kind: "anchor", id: "install" }],
    ["other.md#usage", { kind: "file", path: "docs/other.md", anchor: "usage" }],
    ["../README.md", { kind: "file", path: "README.md", anchor: null }],
    ["my%20file.md", { kind: "file", path: "docs/my file.md", anchor: null }],
    ["../../x.md", { kind: "blocked", reason: "it points outside the project" }],
    // Only what the backend opens counts as external (F-T-M3-09-09).
    [
      "https:evil.com",
      { kind: "blocked", reason: "only http, https and mailto links open outside Kodare" },
    ],
    // The document itself at an anchor scrolls instead of reopening it.
    ["a.md#usage", { kind: "anchor", id: "usage" }],
    ["./a.md", { kind: "file", path: "docs/a.md", anchor: null }],
  ] as const)("%s", (href, expected) => expect(classifyLink("docs/a.md", href)).toEqual(expected));

  it("says why the rest is not followed (T-M4-07)", () => {
    expect(classifyLink("docs/a.md", " ")).toEqual({
      kind: "blocked",
      reason: "the link is empty",
    });
    expect(classifyLink(null, "b.md")).toMatchObject({
      reason: expect.stringContaining("save the document"),
    });
  });
});

describe("classifyImage (AC-M3-21)", () => {
  it("never fetches remote images; relative ones come from the project", () => {
    expect(classifyImage("docs/a.md", "https://example.com/a.png")).toEqual({
      kind: "remote",
      url: "https://example.com/a.png",
    });
    expect(classifyImage("docs/a.md", "//cdn.example.com/a.png").kind).toBe("remote");
    expect(classifyImage("docs/a.md", "img/a.png")).toEqual({
      kind: "file",
      path: "docs/img/a.png",
    });
    expect(classifyImage("docs/a.md", "data:image/png;base64,AAAA").kind).toBe("data");
    expect(classifyImage("docs/a.md", "data:image/svg+xml;base64,AAAA").kind).toBe("blocked");
    expect(classifyImage("docs/a.md", "javascript:x").kind).toBe("blocked");
    expect(classifyImage("a.md", "../x.png").kind).toBe("blocked");
  });
});
