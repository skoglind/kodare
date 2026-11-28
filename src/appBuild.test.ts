// T-UI-02, T-UI-03 — how Kodare's version (YY.Q.BBBB) and build number read.
import { describe, expect, it } from "vitest";
import {
  buildDetails,
  buildSummary,
  buildText,
  commitText,
  dateText,
  fullVersion,
  padBuild,
} from "./appBuild";

const b = {
  version: "26.4.307",
  display: "26.4.0307",
  build: 307,
  release: true,
  commit: "1234abc",
  dirty: false,
  date: "2026-01-02T03:04:05.000Z",
};

describe("appBuild", () => {
  it("a release build", () => {
    expect(fullVersion(b)).toBe("26.4.0307");
    expect(buildText(b)).toBe("v26.4.0307");
    expect(buildSummary(b)).toBe("Build 0307, commit 1234abc, built 2026-01-02 03:04 UTC");
    expect(buildDetails(b).split("\n")).toEqual([
      "Kodare 26.4.0307 (package 26.4.307)",
      "Build 0307",
      "Commit 1234abc",
      "Built 2026-01-02 03:04 UTC",
    ]);
  });

  it("four digits, growing past 9999", () => {
    expect(padBuild(7)).toBe("0007");
    expect(padBuild(1234)).toBe("1234");
    expect(padBuild(10000)).toBe("10000");
  });

  it("a development build, a dirty tree, no git", () => {
    const dev = { ...b, release: false, dirty: true };
    expect(fullVersion(dev)).toBe("26.4.0307-dev");
    expect(buildText(dev)).toBe("v26.4.0307-dev");
    expect(buildSummary(dev)).toMatch(/^Development build \(build 0307\), commit 1234abc-dirty/);
    expect(fullVersion({ ...b, dirty: true })).toBe("26.4.0307-dirty");
    expect(commitText(dev)).toBe("1234abc-dirty");
    expect(commitText({ ...b, commit: null })).toBe("unknown");
    expect(dateText("not a date")).toBe("not a date");
  });

  it("the build-time constant has the expected shape", () => {
    expect(__APP_BUILD__.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(Number.isInteger(__APP_BUILD__.build)).toBe(true);
    expect(typeof __APP_BUILD__.release).toBe("boolean");
    expect(__APP_BUILD__.display).toMatch(/^\d+\.\d+\.\d+/);
  });
});
