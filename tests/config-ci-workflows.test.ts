// @vitest-environment node
import { expect, it } from "vitest";
import { read, walk, workflow } from "./helpers/repo";

it("every action is pinned to a full commit SHA with its release in a comment", () => {
  const files = walk(".github", /^\.github\/(workflows|actions)\/.*\.yml$/);
  expect(files.length).toBeGreaterThan(4);
  for (const file of files)
    for (const m of read(file).matchAll(/uses: (?!\.\/)(.*)/g))
      expect(m[1], file).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # \S/);
});

it("a test-* tag builds the packages but publishes nothing", () => {
  const { on, jobs } = workflow("release.yml");
  expect((on.push as { tags: string[] }).tags).toEqual(["v*", "test-*"]);
  for (const id of ["publish", "repositories", "aur"])
    expect(jobs[id]!.if, id).toContain("startsWith(github.ref_name, 'v')");
});

it("only the release and the Windows signing read secrets", () => {
  const readers = walk(".github", /\.yml$/).filter((file) => /secrets\./.test(read(file)));
  expect(readers.sort()).toEqual([
    ".github/workflows/release.yml",
    ".github/workflows/windows.yml",
  ]);
});
