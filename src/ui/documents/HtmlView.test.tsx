import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as D from "../../state/documents";
import { createProjectTrust } from "../../state/projectTrust";
import type { ProjectTrust } from "../../ipc/types";
import { setup, text } from "./documentsPanel.testkit";

/** What the page's script sends when a link is clicked. */
const post = (source: HTMLIFrameElement | null, url: string) =>
  act(() => {
    const data = { kodarePage: "open", url };
    window.dispatchEvent(
      new MessageEvent("message", { data, source: source?.contentWindow ?? null }),
    );
  });

describe("HTML view", () => {
  it("an HTML page never runs on open: Run page each time the file is opened", async () => {
    const { store } = setup({ "site/old.html": "<script>for(;;){}</script>", "site/b.html": "" });
    act(() => store.getState().open("site/old.html", { preview: true }));
    const run = await screen.findByRole("button", { name: "Run page" });
    expect(screen.queryByTitle("Rendered old.html")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    fireEvent.click(run);
    expect(await screen.findByTitle("Rendered old.html")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Rendered" }));
    expect(await screen.findByTitle("Rendered old.html")).toBeInTheDocument();
    act(() => store.getState().open("site/b.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered b.html")).toBeNull();
    act(() => store.getState().activate(D.fileDocId("site/old.html")));
    expect(await screen.findByTitle("Rendered old.html")).toBeInTheDocument();
    act(() => store.getState().closeAnswered(D.fileDocId("site/old.html")));
    act(() => store.getState().open("site/old.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered old.html")).toBeNull();
  });

  it("a page opens no link without a confirmation per link; it cannot swap the URL while asked", async () => {
    const { store, services } = setup({ "site/p.html": "<a href='https://a.example/'>a</a>" });
    act(() => store.getState().open("site/p.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    const frame = (await screen.findByTitle("Rendered p.html")) as HTMLIFrameElement;
    frame.focus(); // the user clicked into the page once
    post(frame, "https://a.example/");
    post(frame, "https://swapped.example/"); // dropped: one question at a time
    const ask = screen.getByRole("group", { name: "Open link" });
    expect(ask).toHaveTextContent("https://a.example/");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    // The focus stays in the frame, yet each further request asks again: none opens by itself.
    post(frame, "https://b.example/");
    post(frame, "https://c.example/");
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Open link" })).getByRole("button", {
        name: "Open",
      }),
    );
    expect(services.ipc.openUrl).toHaveBeenCalledTimes(1);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://b.example/");
  });

  it("the question shows bidi and invisible characters of the URL as U+FFFD", async () => {
    const { store } = setup({ "site/p.html": "<a href='https://a.example/'>a</a>" });
    act(() => store.getState().open("site/p.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    const frame = (await screen.findByTitle("Rendered p.html")) as HTMLIFrameElement;
    frame.focus();
    post(frame, "https://a.example/\u202Egpj.exe\u200B");
    const ask = screen.getByRole("group", { name: "Open link" });
    expect(ask).toHaveTextContent("https://a.example/\uFFFDgpj.exe\uFFFD");
    expect(ask.textContent).not.toMatch(/[\u202E\u200B]/);
  });

  it("after Run page, a new version of the file on disk does not run without a new click", async () => {
    const { store, disk } = setup({ "site/p.html": "<h1>one</h1>", "site/q.html": "<h1>q</h1>" });
    act(() => store.getState().open("site/p.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    // Its own version is not this page's: still running.
    act(() => store.getState().open("site/q.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    act(() => store.getState().activate(D.fileDocId("site/p.html")));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    disk["site/p.html"] = "<script>evil()</script>";
    act(() => store.getState().checkDisk(["site/p.html"]));
    await waitFor(() => expect(screen.queryByTitle("Rendered p.html")).toBeNull());
    expect(screen.getByText(/The new version has not run/)).toHaveAttribute("role", "status");
    act(() => store.getState().activate(D.fileDocId("site/q.html")));
    act(() => store.getState().activate(D.fileDocId("site/p.html")));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered p.html")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run page" }));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
  });

  it("HTML opens rendered in a sandboxed frame of the project's page protocol; links open outside; Edit stays", async () => {
    const { store, services } = setup({ "site/my page.html": "<h1>Hi</h1>" });
    act(() => store.getState().open("site/my page.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    const frame = (await screen.findByTitle("Rendered my page.html")) as HTMLIFrameElement;
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toMatch(
      /^kodare-page:\/\/localhost\/tok\/site\/my%20page\.html\?v=/,
    );
    expect(
      within(screen.getByRole("group", { name: "Mode" }))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Rendered", "Edit", "Diff"]);
    // A message from anywhere else than the frame, or with another scheme, opens nothing.
    // Before the user clicked into the page, it cannot open anything.
    post(frame, "https://early.example/");
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    frame.focus();
    post(null, "https://evil.example/");
    post(frame, "file:///etc/passwd");
    post(frame, "https://example.com/");
    const ask = screen.getByRole("group", { name: "Open link" });
    expect(ask).toHaveTextContent("Open https://example.com/ in your browser?");
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Open" }));
    expect(services.ipc.openUrl).toHaveBeenCalledTimes(1);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://example.com/");
    expect(screen.queryByRole("group", { name: "Open link" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(services.ipc.pageOpenExternal).toHaveBeenCalledWith("p1", "site/my page.html");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toBe("<h1>Hi</h1>"));
  });
});

describe("project trust", () => {
  function trustStore(trusted: boolean) {
    const backend = { trusted };
    const answer = { root: "/home/u/p1", held: false, notices: [] };
    const status = vi.fn(async (): Promise<ProjectTrust> => ({ ...answer, ...backend }));
    const set = vi.fn(async (_id: string, t: boolean): Promise<ProjectTrust> => {
      backend.trusted = t;
      return { ...answer, trusted: t };
    });
    const trust = createProjectTrust({ status, set });
    trust.getState().load("p1");
    return { trust, status, set };
  }
  it("a trusted project's page runs on open and its links open without a question", async () => {
    const { trust } = trustStore(true);
    const { store, services } = setup({ "site/p.html": "<h1>p</h1>" }, "", { trust });
    await waitFor(() => expect(trust.getState().byProject.p1?.kind).toBe("known"));
    act(() => store.getState().open("site/p.html", { preview: true }));
    const frame = (await screen.findByTitle("Rendered p.html")) as HTMLIFrameElement;
    expect(screen.queryByRole("button", { name: "Run page" })).toBeNull();
    // The same sandbox as untrusted: scripts only, no same-origin.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(screen.queryByRole("group", { name: "Trust this project" })).toBeNull();
    post(frame, "https://early.example/");
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    frame.focus();
    post(frame, "https://a.example/");
    post(frame, "file:///etc/passwd");
    expect(screen.queryByRole("group", { name: "Open link" })).toBeNull();
    expect(services.ipc.openUrl).toHaveBeenCalledTimes(1);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://a.example/");
  });

  it("a page run by its click before the project was trusted waits again after a revoke", async () => {
    const { trust } = trustStore(false);
    const { store } = setup({ "site/p.html": "<h1>p</h1>" }, "", { trust });
    act(() => store.getState().open("site/p.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    await act(() => trust.getState().set("p1", true));
    expect(screen.getByTitle("Rendered p.html")).toBeInTheDocument();
    await act(() => trust.getState().set("p1", false));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
  });
});
