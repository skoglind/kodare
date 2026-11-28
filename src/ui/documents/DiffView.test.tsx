// F14-12 — Diff mode: at most MAX_DIFF_LINES lines drawn (F-M13-S-08).
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DiffView, MAX_DIFF_LINES } from "./DiffView";

describe("DiffView", () => {
  it("draws at most MAX_DIFF_LINES lines and says the change is cut", async () => {
    const text = "+\n".repeat(MAX_DIFF_LINES + 500);
    const gitDiff = vi.fn(async () => ({
      kind: "diff" as const,
      text,
      untracked: true,
      truncated: false,
    }));
    render(<DiffView projectId="p1" path="big.log" version="1" dirty={false} gitDiff={gitDiff} />);
    await act(async () => undefined);
    const pre = screen.getByLabelText("Changes in big.log");
    expect(pre.children).toHaveLength(MAX_DIFF_LINES);
    expect(screen.getByText(/the first 20,000 are shown/)).toBeInTheDocument();
  });
});
