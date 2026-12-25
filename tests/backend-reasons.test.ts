// A notice that names a file shortens what the backend says about that same file (`reasonAbout`). It goes by the
// backend's sentences, so a new sentence about a path must be one it knows.
import { expect, it } from "vitest";
import { reasonAbout } from "../src/ipc/errors";
import { read, walk } from "./helpers/repo";

function sentences(): string[] {
  const files = ["src-tauri/src/fs", "src-tauri/src/files"].flatMap((dir) => walk(dir, /\.rs$/));
  return [...files, "src-tauri/crates/kodare-core/src/error.rs"].flatMap((f) =>
    [
      ...read(f).matchAll(
        /AppError::\w+\(\s*format!\(\s*"\{\w*\}([ :][^"]*)"|#\[error\("\{0\}([ :][^"]+)"\)\]/g,
      ),
    ].map((m) => m[1] ?? m[2]!),
  );
}

it("every sentence of the backend that begins with a path is shortened after that path", () => {
  // About two paths: said whole.
  const all = sentences().filter((s) => !s.startsWith(" or "));
  expect(all).toContain(" does not exist");
  expect(all.length).toBeGreaterThan(15);
  for (const said of all) {
    const short = said.startsWith(": ") ? said.slice(2) : `it${said}`;
    expect(reasonAbout(`docs/a.md${said}`, "docs/a.md")).toBe(short);
  }
});
