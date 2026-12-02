// T-INV-27 — "Kodare X is available" as shown: the words for the install kind, the release page opened in the system
// browser, and dismissing it.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UpdateCheck } from "../ipc/types";
import { createUpdateNotice } from "../state/updateNotice";
import { UpdateNoticeCard } from "./UpdateNoticeCard";

const URL = "https://github.com/skoglind/kodare/releases/tag/v26.4.380";

async function show(install: UpdateCheck["install"], openUrl?: (url: string) => Promise<void>) {
  const n = createUpdateNotice({
    check: async () => ({
      current: "26.4.0373",
      latest: "26.4.0380",
      available: true,
      development: false,
      url: URL,
      install,
    }),
  });
  render(<UpdateNoticeCard notice={n.store} openUrl={openUrl} />);
  await act(() => n.poll());
  return n;
}

describe("UpdateNoticeCard", () => {
  it("nothing without a newer release", () => {
    const n = createUpdateNotice({ check: async () => null });
    const { container } = render(<UpdateNoticeCard notice={n.store} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names the version, says how a .deb is updated, opens the release page and is dismissed", async () => {
    const openUrl = vi.fn(async () => undefined);
    await show("deb", openUrl);
    const card = screen.getByRole("group", { name: "New version available" });
    expect(card).toHaveTextContent("Kodare 26.4.0380 is available.");
    expect(card).toHaveTextContent("Install the new .deb from the release page with apt.");
    fireEvent.click(screen.getByRole("button", { name: "Open the release page" }));
    expect(openUrl).toHaveBeenCalledWith(URL);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the new version notice" }));
    expect(screen.queryByRole("group", { name: "New version available" })).toBeNull();
  });

  it("tells an RPM user of the dnf repository that dnf updates it", async () => {
    await show("dnfRepository");
    const card = screen.getByRole("group", { name: "New version available" });
    expect(card).toHaveTextContent("dnf updates it with the rest of the system");
    // Without a way to open it, the address is shown.
    expect(card).toHaveTextContent(URL);
  });

  it("tells an AppImage user to download the new AppImage", async () => {
    await show("appImage");
    expect(screen.getByRole("group", { name: "New version available" })).toHaveTextContent(
      "Download the new AppImage",
    );
  });
});
