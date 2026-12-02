import { describe, expect, it } from "vitest";
import { reasonAbout } from "./errors";

// F-T-M4-07-02: a notice that names the file ("Could not open a.rs: …") does not name it again in the reason.
describe("reasonAbout", () => {
  it("drops the leading path the notice already names", () => {
    expect(reasonAbout("src/a.rs: Permission denied (os error 13)", "src/a.rs")).toBe(
      "Permission denied (os error 13)",
    );
    expect(reasonAbout("src/a.rs does not exist", "src/a.rs")).toBe("it does not exist");
    expect(reasonAbout("src/a.rs is too large", "src/a.rs")).toBe("it is too large");
    expect(reasonAbout("src/a.rs already exists", "src/a.rs")).toBe("it already exists");
    expect(
      reasonAbout("a.md: Invalid cross-device link (os error 18); nothing was deleted", "a.md"),
    ).toBe("Invalid cross-device link (os error 18); nothing was deleted");
    expect(reasonAbout("/gone does not exist", "/gone")).toBe("it does not exist");
  });

  it("keeps a reason about another path, or one that only starts like the path", () => {
    for (const [message, path] of [
      ["b.txt already exists", "a.txt"],
      ["a.txt or docs does not exist", "a.txt"],
      ["docs/a.md: Permission denied", "docs"],
      ["a.txt.bak is too large", "a.txt"],
      ["the project is no longer open", "a.txt"],
      ["src/a.rs: Permission denied", ""],
      ["Kodare could not make a backup of a.md before saving", "a.md"],
    ] as const) {
      expect(reasonAbout(message, path)).toBe(message);
    }
  });

  it("names the path once in every notice built from a backend reason that leads with it", () => {
    const path = "docs/sample.md";
    const reasons = [
      `${path}: Permission denied (os error 13)`,
      `${path}: Permission denied (os error 13) (saving needs write access to the folder)`,
      `${path} does not exist`,
      `${path} is not a folder`,
      `${path} is outside the project`,
      `${path} is a binary file`,
      `${path} is not a regular file`,
      `${path} has more than 10000 entries or 1 GiB; copy it outside Kodare`,
      `${path} keeps changing; try again`,
      `${path} cannot be moved to another file system`,
      `${path}: no usable trash on its file system (busy); nothing was deleted`,
    ];
    for (const reason of reasons) {
      const notice = `Could not open sample.md: ${reasonAbout(reason, path)}`;
      expect(notice.split("sample.md").length - 1, notice).toBe(1);
    }
  });
});
