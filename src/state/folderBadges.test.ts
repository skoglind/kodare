// T-LATER-03 (TASK-000032, D-329): well-known folders get a badge by name; a row's own badges come first.
import { describe, expect, it } from "vitest";
import { badgeText, rowBadges, wellKnownBadges, type BadgeMap } from "./folderBadges";

describe("well-known folder badges", () => {
  it("names the fixed folders, at any depth, folders only, keeping each array's identity", () => {
    expect(badgeText(wellKnownBadges(".git")!)).toBe("Git repository data");
    expect(badgeText(wellKnownBadges(".kodare")!)).toBe("Kodare's project data");
    expect(wellKnownBadges("node_modules")![0]!.label).toBe("npm");
    expect(wellKnownBadges("src")).toBeNull();
    expect(wellKnownBadges("constructor")).toBeNull();
    expect(wellKnownBadges("toString")).toBeNull();
    const none: BadgeMap = new Map();
    expect(rowBadges(none, "a/b/node_modules", "node_modules", true)).toBe(
      wellKnownBadges("node_modules"),
    );
    expect(rowBadges(none, "target", "target", false)).toBeNull();
  });

  it("puts the path's own badges (the AI workspace) before the name's", () => {
    const map: BadgeMap = new Map([[".kodare", [{ label: "AI workspace", tone: "plain" }]]]);
    expect(rowBadges(map, ".kodare", ".kodare", true)!.map((b) => b.label)).toEqual([
      "AI workspace",
      "Kodare",
    ]);
    expect(rowBadges(map, "docs", "docs", true)).toBeNull();
  });
});
