// D-047: the build lists the licences of the npm packages in the frontend bundle.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cratesText, licensesText, packageRoot, rustCrates } from "../build/thirdPartyLicenses";

const nm = join(import.meta.dirname, "..", "node_modules");

describe("third-party licences of the bundle (D-047)", () => {
  it("finds the innermost package of a module", () => {
    expect(packageRoot("/x/node_modules/markdown-it/lib/index.mjs")).toBe(
      "/x/node_modules/markdown-it",
    );
    expect(packageRoot("/x/node_modules/@codemirror/view/dist/index.js?v=1")).toBe(
      "/x/node_modules/@codemirror/view",
    );
    expect(packageRoot("/x/node_modules/a/node_modules/b/i.js")).toBe(
      "/x/node_modules/a/node_modules/b",
    );
    expect(packageRoot("/x/src/main.tsx")).toBeNull();
  });

  it("lists each package once with its version, licence and licence text", () => {
    const text = licensesText([
      join(nm, "markdown-it"),
      join(nm, "dompurify"),
      join(nm, "markdown-it"),
    ]);
    expect(text.match(/^markdown-it \d/gm)).toHaveLength(1);
    expect(text).toMatch(/^dompurify \d[^\n]*\nLicense: \(MPL-2\.0 OR Apache-2\.0\)/m);
    expect(text).toContain("Permission is hereby granted"); // markdown-it's MIT text
    expect(text.indexOf("dompurify")).toBeLessThan(text.indexOf("markdown-it"));
  });
});

// `cargo metadata` fetches the crates on a fresh checkout (the CI's frontend job has no cargo cache): minutes, not 5 s.
describe("third-party Rust crates of the backend (T-M4-08)", { timeout: 120_000 }, () => {
  const manifest = join(import.meta.dirname, "..", "src-tauri", "Cargo.toml");

  it("lists the crates the binary links, without build- or test-only ones and without Kodare itself", () => {
    const names = new Set(rustCrates(manifest).map((c) => c.name));
    expect(names.has("tauri")).toBe(true);
    expect(names.has("notify")).toBe(true);
    expect(names.has("kodare")).toBe(false);
    expect(names.has("tempfile")).toBe(false); // a dev-dependency
  });

  it("prints each distinct licence text once and refers to it", () => {
    const text = cratesText(rustCrates(manifest));
    expect(text).toMatch(/^tauri \d[^\n]*\nLicense: [^\n]+\nText: \[\d+\]/m);
    const crates = (text.match(/^Text: /gm) ?? []).length;
    const distinct = (text.match(/^\[\d+\]$/gm) ?? []).length;
    expect(distinct).toBeLessThan(crates * 0.75); // MIT texts carry their own copyright lines
  });
});
