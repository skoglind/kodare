// TASK-000112 — long paths in Settings: shortened in the middle, the whole path in the tooltip and copied by Copy.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { middleEllipsis, PathText } from "./PathText";

describe("middleEllipsis", () => {
  it("keeps a short path and shortens a long one in the middle, the file name whole", () => {
    expect(middleEllipsis("/home/u/.config/kodare/settings.json")).toBe(
      "/home/u/.config/kodare/settings.json",
    );
    const long = "/home/someone/projects/a-rather-long-folder-name/.kodare/settings.json";
    const short = middleEllipsis(long, 40);
    expect(short).toHaveLength(40);
    expect(short.startsWith("/home/someone/")).toBe(true);
    expect(short.endsWith("/settings.json")).toBe(true);
    expect(short).toContain("…");
  });
});

describe("PathText", () => {
  it("shows the shortened path with the whole one as its tooltip; Copy copies the whole path", async () => {
    const path = "/home/someone/projects/a-rather-long-folder-name/.kodare/settings.json";
    const copy = vi.fn(async () => undefined);
    render(<PathText path={path} name="This project" copy={copy} max={40} />);
    expect(screen.getByTitle(path)).toHaveTextContent(middleEllipsis(path, 40));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Copy the path of This project" })),
    );
    expect(copy).toHaveBeenCalledWith(path);
    expect(screen.getByRole("status")).toHaveTextContent("Path copied.");
  });

  it("has no Copy without a clipboard", () => {
    render(<PathText path="/a/b" name="x" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
