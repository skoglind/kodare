// AC-M3-30 — the folder a drop lands in.
import { describe, expect, it } from "vitest";
import { dropFolderAt } from "./dropTarget";

function tree() {
  document.body.innerHTML = `
    <div id="tree" role="tree">
      <div data-path="src" data-kind="dir"><span id="src-name">src</span></div>
      <div data-path="src/main.rs" data-kind="file"><span id="main-name">main.rs</span></div>
      <div data-path="out" data-kind="dir" aria-disabled="true"><span id="out-name">out</span></div>
      <div data-path="README.md" data-kind="file"></div>
      <div id="spacer"></div>
    </div>
    <div id="elsewhere"></div>`;
  return document.getElementById("tree")!;
}

const at = (id: string) => document.getElementById(id);

describe("dropFolderAt", () => {
  it("targets a directory row, a file's folder, or the root in the empty area", () => {
    const t = tree();
    expect(dropFolderAt(at("src-name"), t)).toBe("src");
    expect(dropFolderAt(at("main-name"), t)).toBe("src");
    expect(dropFolderAt(document.querySelector("[data-path='README.md']"), t)).toBe("");
    expect(dropFolderAt(at("spacer"), t)).toBe("");
  });

  it("never drops into a link pointing outside, and nothing lands outside the tree", () => {
    const t = tree();
    expect(dropFolderAt(at("out-name"), t)).toBe("");
    expect(dropFolderAt(at("elsewhere"), t)).toBeNull();
    expect(dropFolderAt(null, t)).toBeNull();
    expect(dropFolderAt(at("src-name"), null)).toBeNull();
  });
});
