// The rendered HTML view in the Documents panel (T-M4-12, J1, RV-07, RV-08) and project trust (D-135): split from
// DocumentsPanel.test.tsx by view (T-INV-68, DOC-26).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as D from "../../state/documents";
import { pageChanged, pageKnown, pageUrl } from "./HtmlView";
import { createProjectTrust } from "../../state/projectTrust";
import type { ProjectTrust } from "../../ipc/types";
import { setup, text } from "./documentsPanel.testkit";

describe("HTML view (AC-M3-47', AC-M4-18)", () => {
  it("an HTML page never runs on open: Run page each time the file is opened (J1, AC-M3-47')", async () => {
    const { store } = setup({ "site/old.html": "<script>for(;;){}</script>", "site/b.html": "" });
    // A preview (a single click), as well as a normal open: no frame until Run page.
    act(() => store.getState().open("site/old.html", { preview: true }));
    const run = await screen.findByRole("button", { name: "Run page" });
    expect(screen.queryByTitle("Rendered old.html")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    fireEvent.click(run);
    expect(await screen.findByTitle("Rendered old.html")).toBeInTheDocument();
    // The click holds for the tab: Edit and back, another tab and back.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Rendered" }));
    expect(await screen.findByTitle("Rendered old.html")).toBeInTheDocument();
    act(() => store.getState().open("site/b.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered b.html")).toBeNull();
    act(() => store.getState().activate(D.fileDocId("site/old.html")));
    expect(await screen.findByTitle("Rendered old.html")).toBeInTheDocument();
    // Closed and opened again: it asks again.
    act(() => store.getState().closeAnswered(D.fileDocId("site/old.html")));
    act(() => store.getState().open("site/old.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered old.html")).toBeNull();
  });

  it("a page opens no link without a confirmation per link; it cannot swap the URL while asked (RV-08)", async () => {
    const { store, services } = setup({ "site/p.html": "<a href='https://a.example/'>a</a>" });
    act(() => store.getState().open("site/p.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    const frame = (await screen.findByTitle("Rendered p.html")) as HTMLIFrameElement;
    frame.focus(); // the user clicked into the page once
    const post = (url: string) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { kodarePage: "open", url },
            source: frame.contentWindow,
          }),
        );
      });
    post("https://a.example/");
    post("https://swapped.example/"); // dropped: one question at a time
    const ask = screen.getByRole("group", { name: "Open link" });
    expect(ask).toHaveTextContent("https://a.example/");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    // The focus stays in the frame, yet each further request asks again: none opens by itself.
    post("https://b.example/");
    post("https://c.example/");
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Open link" })).getByRole("button", {
        name: "Open",
      }),
    );
    expect(services.ipc.openUrl).toHaveBeenCalledTimes(1);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://b.example/");
  });

  it("pageChanged compares the files the page ran with, from their first known version (RV-07)", () => {
    expect(pageChanged("a=1:1\nb=2:2", "a=1:1\nb=2:2\nc=3:3")).toBe(false); // c opened since
    expect(pageChanged("a=1:1\nb=2:2", "a=1:1")).toBe(false); // b closed since
    expect(pageChanged("a=1:1\nb=2:2", "a=1:1\nb=")).toBe(false); // b reloading
    expect(pageChanged("a=1:1\nb=2:2", "b=2:5\na=1:1")).toBe(true);
    expect(pageChanged("x=y=1:1", "x=y=1:2")).toBe(true); // "=" in an id
    // Still loading at Run page: its first version counts, and a later one is a change.
    const known = pageKnown("a=1:1\nb=", "a=1:1\nb=2:2");
    expect(known).toBe("a=1:1\nb=2:2");
    expect(pageChanged(known, "a=1:1\nb=3:3")).toBe(true);
  });

  it("after Run page, a new version of the file on disk does not run without a new click (RV-07)", async () => {
    const { store, disk } = setup({ "site/p.html": "<h1>one</h1>", "site/q.html": "<h1>q</h1>" });
    act(() => store.getState().open("site/p.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    // Another page opened and back: still running (its own version is not this page's).
    act(() => store.getState().open("site/q.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    act(() => store.getState().activate(D.fileDocId("site/p.html")));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    // The file changes on disk: the frame goes, the gate says why.
    disk["site/p.html"] = "<script>evil()</script>";
    act(() => store.getState().checkDisk(["site/p.html"]));
    await waitFor(() => expect(screen.queryByTitle("Rendered p.html")).toBeNull());
    expect(screen.getByText(/The file changed on disk since you ran p\.html/)).toHaveAttribute(
      "role",
      "status",
    );
    // Hidden and shown again: still waiting.
    act(() => store.getState().activate(D.fileDocId("site/q.html")));
    act(() => store.getState().activate(D.fileDocId("site/p.html")));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered p.html")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run page" }));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
  });

  it("the page protocol's address: WebKit's custom scheme, WebView2's http origin on Windows (TASK-000132)", () => {
    expect(pageUrl("tok", "a b/c.html", "1", false)).toBe(
      "kodare-page://localhost/tok/a%20b/c.html?v=1",
    );
    expect(pageUrl("tok", "a b/c.html", "1", true)).toBe(
      "http://kodare-page.localhost/tok/a%20b/c.html?v=1",
    );
  });

  it("HTML opens rendered in a sandboxed frame of the project's page protocol; links open outside; Edit stays (AC-M4-18)", async () => {
    const { store, services } = setup({ "site/my page.html": "<h1>Hi</h1>" });
    act(() => store.getState().open("site/my page.html"));
    fireEvent.click(await screen.findByRole("button", { name: "Run page" }));
    const frame = await screen.findByTitle("Rendered my page.html");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toMatch(
      /^kodare-page:\/\/localhost\/tok\/site\/my%20page\.html\?v=/,
    );
    expect(
      screen
        .getAllByRole("button")
        .filter((b) => b.closest(".documents__modes"))
        .map((b) => b.textContent),
    ).toEqual(["Rendered", "Edit", "Diff"]);
    // A message from the frame opens an http(s) link; from anywhere else, or another scheme, nothing.
    const win = (frame as HTMLIFrameElement).contentWindow;
    // Before the user clicked into the page, it cannot open anything.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { kodarePage: "open", url: "https://early.example/" },
          source: win,
        }),
      );
    });
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    (frame as HTMLIFrameElement).focus();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { kodarePage: "open", url: "https://example.com/" },
          source: win,
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", { data: { kodarePage: "open", url: "https://evil.example/" } }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { kodarePage: "open", url: "file:///etc/passwd" },
          source: win,
        }),
      );
    });
    // Asked first, in Kodare's bar outside the frame (RV-08); nothing opened yet.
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

describe("project trust (D-135, T-TRUST-01)", () => {
  /** A trust store over a fake backend that starts with `trusted`. */
  function trustStore(trusted: boolean) {
    const backend = { trusted };
    const status = vi.fn(async (): Promise<ProjectTrust> => ({ ...backend, root: "/home/u/p1" }));
    const set = vi.fn(async (_id: string, t: boolean): Promise<ProjectTrust> => {
      backend.trusted = t;
      return { trusted: t, root: "/home/u/p1" };
    });
    const trust = createProjectTrust({ status, set });
    trust.getState().load("p1");
    return { trust, status, set };
  }
  const post = (frame: HTMLIFrameElement, url: string) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { kodarePage: "open", url },
          source: frame.contentWindow,
        }),
      );
    });

  it("a trusted project's page runs on open and its links open without a question", async () => {
    const { trust } = trustStore(true);
    const { store, services } = setup({ "site/p.html": "<h1>p</h1>" }, "", { trust });
    await waitFor(() => expect(trust.getState().byProject.p1?.kind).toBe("known"));
    act(() => store.getState().open("site/p.html", { preview: true }));
    const frame = (await screen.findByTitle("Rendered p.html")) as HTMLIFrameElement;
    expect(screen.queryByRole("button", { name: "Run page" })).toBeNull();
    // The same sandbox as untrusted: scripts only, no same-origin.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    // No question in the documents: the project is trusted.
    expect(screen.queryByRole("group", { name: "Trust this project" })).toBeNull();
    // Before the user clicked into the page it still cannot open anything.
    post(frame, "https://early.example/");
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
    frame.focus();
    post(frame, "https://a.example/");
    post(frame, "file:///etc/passwd");
    expect(screen.queryByRole("group", { name: "Open link" })).toBeNull();
    expect(services.ipc.openUrl).toHaveBeenCalledTimes(1);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://a.example/");
  });

  it("an untrusted project is asked once in a notice; Trust runs the shown page at once", async () => {
    const { trust, set } = trustStore(false);
    const { store } = setup({ "site/p.html": "<h1>p</h1>" }, "", { trust });
    const notice = await screen.findByRole("group", { name: "Trust this project" });
    act(() => store.getState().open("site/p.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered p.html")).toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "Trust" }));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    expect(set).toHaveBeenCalledWith("p1", true);
    expect(screen.queryByRole("group", { name: "Trust this project" })).toBeNull();
  });

  it("Not now hides the notice for the session; the project stays untrusted", async () => {
    const { trust, set } = trustStore(false);
    const { store, remount } = setup({ "site/p.html": "<h1>p</h1>" }, "", { trust });
    const notice = await screen.findByRole("group", { name: "Trust this project" });
    fireEvent.click(within(notice).getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("group", { name: "Trust this project" })).toBeNull();
    expect(set).not.toHaveBeenCalled();
    // The project closed and opened again in this session (a new session id, the same root): not asked again.
    trust.getState().forget("p1");
    trust.getState().load("p1");
    remount();
    await waitFor(() => expect(trust.getState().byProject.p1?.kind).toBe("known"));
    expect(screen.queryByRole("group", { name: "Trust this project" })).toBeNull();
    act(() => store.getState().open("site/p.html"));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
  });

  it("revoking puts a running page back behind its gate and links ask again", async () => {
    const { trust } = trustStore(true);
    const { store, services } = setup({ "site/p.html": "<h1>p</h1>" }, "", { trust });
    await waitFor(() => expect(trust.getState().byProject.p1?.kind).toBe("known"));
    act(() => store.getState().open("site/p.html"));
    expect(await screen.findByTitle("Rendered p.html")).toBeInTheDocument();
    await act(() => trust.getState().set("p1", false));
    expect(await screen.findByRole("button", { name: "Run page" })).toBeInTheDocument();
    expect(screen.queryByTitle("Rendered p.html")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run page" }));
    const frame = (await screen.findByTitle("Rendered p.html")) as HTMLIFrameElement;
    frame.focus();
    post(frame, "https://a.example/");
    expect(screen.getByRole("group", { name: "Open link" })).toHaveTextContent(
      "https://a.example/",
    );
    expect(services.ipc.openUrl).not.toHaveBeenCalled();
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
