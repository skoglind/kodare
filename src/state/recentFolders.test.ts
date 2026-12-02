// T-INV-57 — recent folders (UX-03) and the home folder as `~` (UX-07).
import { afterEach, describe, expect, it } from "vitest";
import { homeFolders, setHomeFolders, tildePath } from "./homeFolder";
import { folderName, parentDisplay, recentFolders } from "./recentFolders";

afterEach(() => setHomeFolders([]));

describe("the home folder as ~ (UX-07)", () => {
  it("shortens only a whole leading home folder", () => {
    const homes = ["/home/u"];
    expect(tildePath("/home/u", homes)).toBe("~");
    expect(tildePath("/home/u/src/app", homes)).toBe("~/src/app");
    expect(tildePath("/home/user2/app", homes)).toBe("/home/user2/app");
    expect(tildePath("/home/other/app", homes)).toBe("/home/other/app");
    expect(tildePath("/srv/home/u", homes)).toBe("/srv/home/u");
  });

  it("knows nothing before the backend has named the home folder", () => {
    expect(homeFolders()).toEqual([]);
    expect(tildePath("/home/u/app")).toBe("/home/u/app");
  });

  it("takes the longest of several spellings and ignores `/`, relative and trailing slashes", () => {
    setHomeFolders(["/home/u/", "/var/home/u", "/", "relative"]);
    expect(homeFolders()).toEqual(["/var/home/u", "/home/u"]);
    expect(tildePath("/var/home/u/p")).toBe("~/p");
    expect(tildePath("/home/u/p")).toBe("~/p");
    expect(tildePath("/etc")).toBe("/etc");
    // A home inside another listed one: the longer wins.
    expect(tildePath("/a/b/c", ["/a", "/a/b"])).toBe("~/c");
  });
});

describe("recent folders (UX-03)", () => {
  it("names a folder and its parent, home as ~", () => {
    expect(folderName("/home/u/src/app")).toBe("app");
    expect(folderName("/home/u/src/app/")).toBe("app");
    expect(folderName("/")).toBe("/");
    expect(parentDisplay("/home/u/src/app", ["/home/u"])).toBe("~/src");
    expect(parentDisplay("/home/u/app", ["/home/u"])).toBe("~");
    expect(parentDisplay("/app", ["/home/u"])).toBe("/");
    expect(parentDisplay("/srv/x/app", [])).toBe("/srv/x");
  });

  it("lists the recent roots that are not open, newest first, with what the backend said of each", () => {
    const exists = new Map([
      ["/srv/a", true],
      ["/srv/gone", false],
    ]);
    expect(
      recentFolders(["/srv/gone", "/srv/open", "/srv/a", "/srv/new"], ["/srv/open"], exists, []),
    ).toEqual([
      { root: "/srv/gone", name: "gone", parent: "/srv", exists: false },
      { root: "/srv/a", name: "a", parent: "/srv", exists: true },
      // Not checked yet (saved after the backend's answer): shown as there.
      { root: "/srv/new", name: "new", parent: "/srv", exists: null },
    ]);
    expect(recentFolders([], [], exists)).toEqual([]);
  });
});
