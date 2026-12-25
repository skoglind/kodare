import { describe, expect, it } from "vitest";
import { classifyImage, classifyLink, namesOtherSite } from "./links";

describe("classifyLink", () => {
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
    [
      "https:evil.com",
      { kind: "blocked", reason: "only http, https and mailto links open outside Kodare" },
    ],
    // The document itself at an anchor scrolls instead of reopening it.
    ["a.md#usage", { kind: "anchor", id: "usage" }],
    ["./a.md", { kind: "file", path: "docs/a.md", anchor: null }],
  ] as const)("%s", (href, expected) => expect(classifyLink("docs/a.md", href)).toEqual(expected));
});

describe("namesOtherSite", () => {
  it.each([
    ["https://github.com/a/b", "https://evil.example/a/b"],
    ["github.com/a", "https://evil.example/"],
    ["www.github.com", "https://evil.example/"],
    ["https://github.com@evil.example/", "https://evil.example/"],
    ["https://github.com.evil.example", "https://github.com/"],
    ["https://github.com", "mailto:a@evil.example"],
    [" https://git\u200bhub.com ", "https://github.com/"],
  ])("%s to %s", (text, url) => expect(namesOtherSite(text, url)).toBe(true));
});

describe("classifyImage", () => {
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
