import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createSource } from "../state/sources";
import { panel, settingsShowing } from "../test/workspacePanel";
import { defineWidget } from "./registry";

it("a collapsed widget or a hidden panel does not run its source; expanding it does", async () => {
  const fetch = vi.fn(() => new Promise<string[]>(() => undefined));
  const source = createSource<string[]>({ fetch, interval: null });
  const git = defineWidget<string[]>({
    id: "git",
    title: "Git",
    source: () => source,
    isEmpty: () => false,
    emptyText: "",
    Body: () => null,
  });
  const onCollapse = vi.fn();
  const settings = settingsShowing("git");
  const view = (collapsed: string[], shown: boolean) =>
    panel({ widgets: [git], settings }, { collapsed, shown, onCollapse });
  const { rerender } = render(view(["git"], true));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Git/, expanded: false }));
  expect(onCollapse).toHaveBeenCalledWith("git", false);
  rerender(view([], false));
  expect(fetch).not.toHaveBeenCalled();
  rerender(view([], true));
  expect(fetch).toHaveBeenCalledTimes(1);
});
