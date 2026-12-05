// @vitest-environment node
// The website screenshots' demo data and names (TASK-000133): the demo PDF is a well-formed file (its cross-reference
// table points at its objects), the observations CSV has its rows and columns, and build/site-screenshots.sh converts
// every picture e2e/shots/site.shots.ts saves (the script is private, build/publish-exclude.txt: checked where it is).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observations, stationReportPdf } from "../e2e/shots/demo";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("site screenshots", () => {
  it("the demo PDF's cross-reference table points at each of its objects", () => {
    const pdf = stationReportPdf().toString("latin1");
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdf.endsWith("%%EOF\n")).toBe(true);
    const start = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1]);
    expect(pdf.slice(start, start + 5)).toBe("xref\n");
    const [, count] = /^xref\n0 (\d+)\n/.exec(pdf.slice(start)) ?? [];
    const entries = pdf
      .slice(start)
      .split("\n")
      .slice(3, 2 + Number(count));
    expect(entries).toHaveLength(Number(count) - 1);
    entries.forEach((e, i) => {
      const at = Number(e.slice(0, 10));
      expect(pdf.slice(at, at + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
    // The page's content stream is as long as its /Length says.
    const m = /<< \/Length (\d+) >>\nstream\n/.exec(pdf)!;
    const body = m.index + m[0].length;
    expect(pdf.slice(body + Number(m[1]), body + Number(m[1]) + 10)).toBe("\nendstream");
  });

  it("the observations CSV has a header and 30 rows of 9 columns", () => {
    const lines = observations().trimEnd().split("\n");
    expect(lines).toHaveLength(31);
    for (const l of lines) expect(l.split(",")).toHaveLength(9);
  });

  it("the script converts every picture the spec saves", () => {
    if (!existsSync(join(root, "build/site-screenshots.sh"))) return;
    const spec = read("e2e/shots/site.shots.ts");
    const saved = [...spec.matchAll(/await shot\(([^)]*)\)/g)].flatMap((m) =>
      [...m[1]!.matchAll(/"([a-z-]+)"/g)].map((n) => n[1]!),
    );
    expect(saved).toContain("kodare-jira-integration");
    const script = read("build/site-screenshots.sh");
    const names = /names=\(([^)]*)\)/.exec(script)?.[1]?.split(/\s+/).filter(Boolean) ?? [];
    expect([...names].sort()).toEqual([...new Set(saved)].sort());
  });
});
