// T-M3-07 — Documents panel: tabs, dirty dots, mode/edit restore, close question, untitled + save dialog
// (AC-M3-16..18, -43).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  Baseline,
  DirEntry,
  FileBlame,
  FileContent,
  FileDiff,
  WriteOutcome,
} from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import * as D from "../../state/documents";
import { createDocumentsStore, type DocumentsStoreApi } from "../../state/documentsStore";
import { editorOf, isReadOnly, textOf, typeText } from "../../test/editor";
import type { EditorCache } from "./CodeView";
import { DocumentsPanel } from "./DocumentsPanel";
import { pageChanged, pageKnown } from "./HtmlView";
import type { DocumentsServices } from "./DocumentsHost";
import { createProjectTrust } from "../../state/projectTrust";
import type { ProjectTrust } from "../../ipc/types";
import { createStore } from "zustand/vanilla";
import type { DraftsState } from "../../state/drafts";
import { createDecisionsStore } from "../../state/decisions";
import { detailOf, entryOf } from "../../test/decisionFixtures";
import type { DecisionEntry, DecisionsSummary, DecisionsUpdate } from "../../ipc/types";

const base = (n: number): Baseline => ({ mtimeNs: String(n), size: n, sha256: `h${n}` });
const dir = (path: string): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind: "dir",
  symlink: false,
  outsideRoot: false,
  broken: false,
  excluded: false,
});

/** A file that cannot be edited here: its Markdown preview is the read-only one. */
const ro = (text: string): FileContent => ({
  kind: "text",
  text,
  editable: false,
  baseline: base(text.length),
});

function setup(
  files: Record<string, FileContent | string> = {},
  folder = "",
  extra: Partial<DocumentsServices> = {},
) {
  const disk: Record<string, FileContent | string> = {
    "a.txt": "alpha",
    "b.txt": "beta",
    ...files,
  };
  const ipc = {
    fsReadFile: vi.fn(async (_id: string, path: string, asText = false): Promise<FileContent> => {
      const f = disk[path];
      if (f === undefined) throw new IpcError("NotFound", `${path} does not exist`);
      if (path.endsWith(".svg") && !asText && typeof f === "string")
        return { kind: "image", mime: "image/svg+xml", size: f.length };
      return typeof f === "string"
        ? { kind: "text", text: f, editable: true, baseline: base(f.length) }
        : f;
    }),
    fsWriteFile: vi.fn(
      async (
        _id: string,
        path: string,
        content: string,
        expected: Baseline | null,
      ): Promise<WriteOutcome> => {
        if (expected === null && disk[path] !== undefined)
          return { kind: "conflict", current: base(1) };
        disk[path] = content;
        return { kind: "saved", baseline: base(content.length) };
      },
    ),
  };
  const services: DocumentsServices = {
    ipc: {
      fsListDir: vi.fn(async (_id: string, path: string) => {
        if (path === "gone") throw new IpcError("NotFound", "gone does not exist");
        return {
          entries:
            path === "" ? [dir("docs"), dir("src")] : path === "docs" ? [dir("docs/notes")] : [],
          limited: false,
        };
      }),
      fsReadImage: vi.fn(async () => new ArrayBuffer(4)),
      openUrl: vi.fn(async () => undefined),
      clipboardWrite: vi.fn(async () => undefined),
      fsBackups: vi.fn(async (_id: string, path: string) =>
        path === "a.txt"
          ? [
              { name: "2.bak", timeMs: Date.UTC(2026, 10, 26, 12, 0), size: 5 },
              { name: "1.bak", timeMs: Date.UTC(2026, 10, 26, 11, 0), size: 3 },
            ]
          : [],
      ),
      pageToken: vi.fn(async () => "tok"),
      pageOpenExternal: vi.fn(async () => undefined),
      gitDiff: vi.fn(async (): Promise<FileDiff> => ({
        kind: "diff",
        text: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-old\n+alpha\n",
        untracked: false,
        truncated: false,
      })),
      gitBlame: vi.fn(async (_id: string, path: string): Promise<FileBlame> =>
        path === "a.txt"
          ? {
              kind: "blame",
              commits: [
                {
                  hash: "abcdef12",
                  author: "Ann",
                  time: 1_700_000_000,
                  summary: "Add alpha",
                  uncommitted: false,
                },
              ],
              lines: [0],
            }
          : { kind: "unavailable" },
      ),
      fsBackupRead: vi.fn(async (_id: string, _path: string, name: string) =>
        name === "1.bak" ? "old" : "alpha",
      ),
    },
    notify: vi.fn(),
    formatJs: vi.fn(async (t: string) =>
      t.includes("@@")
        ? { ok: false as const, message: "Unexpected token", line: 1 }
        : { ok: true as const, text: t.replace(/;/g, ";\n") },
    ),
    explorerFolder: () => folder,
    editorsFor: () => editors,
    ...extra,
  };
  const store = createDocumentsStore("p1", ipc, vi.fn());
  current = store;
  const editors: EditorCache = new Map();
  const panel = () => <DocumentsPanel projectId="p1" store={store} services={services} />;
  const view = render(panel());
  /** Hides and shows the panel again (as toggling Documents does: it unmounts). */
  const remount = () => {
    view.unmount();
    render(panel());
  };
  return { store, ipc, disk, services, remount };
}

/** The documents' tab row (not the panel's "Documents | Settings" tabs, D-095). */
const docTabs = () =>
  screen.queryByRole("tablist", { name: "Open documents" })
    ? within(screen.getByRole("tablist", { name: "Open documents" })).queryAllByRole("tab")
    : [];
const tab = (title: string) => screen.getByRole("tab", { name: new RegExp(`^${title}`) });
let current: DocumentsStoreApi;
const activeTitle = () => {
  const s = current.getState();
  return s.docs.find((d) => d.id === s.activeId)!.title;
};
/** The active document's editor surface (CodeMirror). */
const editor = () => editorOf(activeTitle());
const text = () => textOf(activeTitle());
const type = (value: string) => act(() => typeText(activeTitle(), value));

describe("the right panel's Documents | Settings tabs (D-095)", () => {
  it("Settings is a tab of the panel, not of the documents' row; Documents returns to the document", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    const panelTabs = within(screen.getByRole("tablist", { name: "Right panel" }));
    expect(panelTabs.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Documents",
      "Settings",
    ]);
    expect(panelTabs.getByRole("tab", { name: "Documents" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(panelTabs.getByRole("tab", { name: "Settings" }));
    expect(panelTabs.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("tablist", { name: "Open documents" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    fireEvent.click(panelTabs.getByRole("tab", { name: "Documents" }));
    expect(docTabs().map((t) => t.textContent)).toEqual(["a.txt"]);
    expect(tab("a.txt")).toHaveAttribute("aria-selected", "true");
  });
});

describe("inline blame (D-097)", () => {
  const blameShown = () => document.querySelector(".cm-inline-blame")?.textContent ?? null;

  it("shows the caret line's blame in Edit and Raw, not in View; read again after a save", async () => {
    const { store, services } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(blameShown()).toBeNull();
    expect(services.ipc.gitBlame).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(blameShown()).toMatch(/^Ann, .* · Add alpha$/));
    type("alpha!");
    expect(blameShown()).toBe("Uncommitted change");
    const calls = (services.ipc.gitBlame as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(() => store.getState().save(store.getState().activeId!));
    await waitFor(() =>
      expect((services.ipc.gitBlame as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
        calls,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(blameShown()).toBeNull();
  });

  it("an untracked file shows none", async () => {
    const { store } = setup();
    act(() => store.getState().open("b.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("beta"));
    await act(async () => undefined);
    expect(blameShown()).toBeNull();
  });
});

describe("DocumentsPanel", () => {
  it("shows tabs that stay open, the active one selected, a dot on dirty tabs (AC-M3-16)", async () => {
    const { store } = setup();
    act(() => {
      store.getState().open("a.txt");
      store.getState().open("b.txt");
    });
    await waitFor(() => expect(text()).toBe("beta"));
    expect(docTabs().map((t) => t.textContent)).toEqual(["a.txt", "b.txt"]);
    expect(tab("b.txt")).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("beta!");
    expect(tab("b.txt")).toHaveAccessibleName("b.txt, unsaved changes");
    expect(tab("b.txt").querySelector(".documents__dirty")).not.toBeNull();
    expect(tab("a.txt")).toHaveAccessibleName("a.txt");
  });

  it("switching tabs restores mode and unsaved edits (AC-M3-18)", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(isReadOnly(activeTitle())).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha edited");
    act(() => store.getState().open("b.txt"));
    await waitFor(() => expect(text()).toBe("beta"));
    fireEvent.click(tab("a.txt"));
    expect(text()).toBe("alpha edited");
    expect(isReadOnly(activeTitle())).toBe(false);
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
  });

  it("closing a dirty tab asks Save / Discard / Cancel (AC-M3-17)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("changed");
    fireEvent.click(screen.getByRole("button", { name: "Close a.txt" }));
    const dialog = screen.getByRole("alertdialog", { name: "Save the changes to a.txt?" });
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(tab("a.txt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close a.txt" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(disk["a.txt"]).toBe("changed");
    expect(docTabs()).toEqual([]);
  });

  it("'Close others' from the tab menu closes every other tab", async () => {
    const { store } = setup({ "c.txt": "gamma" });
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().open(p)));
    fireEvent.contextMenu(tab("b.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close others" }));
    expect(docTabs().map((t) => t.getAttribute("data-doc-id"))).toEqual(["b.txt"]);
  });

  it("Restore backup… lists the versions and loads the chosen one as unsaved changes (REQ-DOC-25, AC-M4-24)", async () => {
    const { store, services, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    const dialog = await screen.findByRole("dialog", { name: "Restore a backup of a.txt" });
    const choices = await within(dialog).findAllByRole("radio");
    expect(choices).toHaveLength(2);
    expect(choices[0]).toBeChecked(); // the newest
    expect(within(dialog).getByText(/— 3 B$/)).toBeInTheDocument();
    fireEvent.click(choices[1]!);
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Restore" })));
    await waitFor(() => expect(text()).toBe("old"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Back on the tab once the dialog is gone, so Ctrl+S works (focus given while it was open fell to the body).
    await waitFor(() => expect(tab("a.txt")).toHaveFocus());
    expect(D.isDirty(store.getState().docs[0]!)).toBe(true);
    expect(disk["a.txt"]).toBe("alpha"); // not written until Save
    expect(services.notify).toHaveBeenLastCalledWith(
      "Loaded the backup into a.txt as unsaved changes; Save writes it.",
    );

    // Over unsaved changes: the dialog says they are replaced.
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    const again = await screen.findByRole("dialog", { name: "Restore a backup of a.txt" });
    expect(await within(again).findByRole("alert")).toHaveTextContent("a.txt has unsaved changes");
    expect(
      within(again).getByRole("button", { name: "Replace unsaved changes" }),
    ).toBeInTheDocument();
    // The tab closes meanwhile (its changes discarded): the dialog goes with it.
    let closing: Promise<boolean> = Promise.resolve(true);
    act(() => {
      closing = store.getState().requestClose(["a.txt"]);
    });
    await act(async () => {
      await store.getState().answerClose("discard");
      await closing;
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Restore/ })).toBeNull());

    // A file without backups says so.
    act(() => store.getState().open("b.txt"));
    await waitFor(() => expect(text()).toBe("beta"));
    fireEvent.contextMenu(tab("b.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore backup…" }));
    expect(await screen.findByText(/No backups of b.txt/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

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

  it("JavaScript in View is formatted; As written shows the file; a go-to-line uses the lines as written (AC-M4-20)", async () => {
    const { store, disk } = setup({ "app.min.js": "a();b();", "bad.js": "@@" });
    act(() => store.getState().open("app.min.js"));
    await waitFor(() => expect(text()).toBe("a();\nb();\n"));
    expect(screen.getByRole("button", { name: "Formatted" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "As written" }));
    await waitFor(() => expect(text()).toBe("a();b();"));
    fireEvent.click(screen.getByRole("button", { name: "Formatted" }));
    await waitFor(() => expect(text()).toBe("a();\nb();\n"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toBe("a();b();"));
    expect(disk["app.min.js"]).toBe("a();b();");
    // A search hit in View: as written, at its line.
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    act(() => store.getState().open("app.min.js", { goto: { line: 1, range: [4, 7] } }));
    await waitFor(() => expect(text()).toBe("a();b();"));
    expect(screen.getByRole("button", { name: "As written" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Cannot be formatted: the code as written and a note.
    act(() => store.getState().open("bad.js"));
    expect(
      await screen.findByText(/Could not format \(line 1\): Unexpected token/),
    ).toBeInTheDocument();
    expect(text()).toBe("@@");
  });

  it("a PDF opens in the PDF view without modes; Open in browser hands it to the system; a broken one says why (AC-M4-21)", async () => {
    const { store, services } = setup({
      "doc.pdf": { kind: "image", mime: "application/pdf", size: 4 },
    });
    act(() => store.getState().open("doc.pdf"));
    expect(await screen.findByRole("toolbar", { name: "PDF" })).toBeInTheDocument();
    expect(document.querySelector(".documents__modes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
    expect(services.ipc.pageOpenExternal).toHaveBeenCalledWith("p1", "doc.pdf");
    // Four bytes are no PDF (in jsdom pdf.js cannot even start): a note instead of pages.
    expect(
      await screen.findByText(/doc\.pdf cannot be shown/, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
  });

  it("Close all / to the left / to the right include the tab itself (D-066)", async () => {
    const { store } = setup({ "c.txt": "gamma", "d.txt": "delta" });
    const ids = () => docTabs().map((t) => t.getAttribute("data-doc-id"));
    act(() => ["a.txt", "b.txt", "c.txt", "d.txt"].forEach((p) => store.getState().open(p)));
    fireEvent.contextMenu(tab("c.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all to the right" }));
    await waitFor(() => expect(ids()).toEqual(["a.txt", "b.txt"]));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all to the left" }));
    await waitFor(() => expect(ids()).toEqual(["b.txt"]));
    act(() => store.getState().open("c.txt"));
    fireEvent.contextMenu(tab("b.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close all" }));
    await waitFor(() => expect(docTabs()).toEqual([]));
  });

  it("Save all / to the left / to the right save the dirty tabs of that side, the tab itself included (D-066)", async () => {
    const { store, disk } = setup({ "c.txt": "gamma" });
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().open(p)));
    await waitFor(() =>
      expect(store.getState().docs.every((d) => d.load.status === "loaded")).toBe(true),
    );
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().edit(p, `new ${p}`)));
    fireEvent.contextMenu(tab("b.txt"));
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Save all to the right" })),
    );
    await waitFor(() => expect(disk["c.txt"]).toBe("new c.txt"));
    expect(disk["b.txt"]).toBe("new b.txt");
    expect(disk["a.txt"]).not.toBe("new a.txt");
    fireEvent.contextMenu(tab("b.txt"));
    expect(screen.getByRole("menuitem", { name: "Save all to the right" })).toBeDisabled();
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Save all to the left" })),
    );
    await waitFor(() => expect(disk["a.txt"]).toBe("new a.txt"));
    fireEvent.contextMenu(tab("a.txt"));
    expect(screen.getByRole("menuitem", { name: "Save all" })).toBeDisabled();
  });

  it("Save all writes a tab deleted on disk again, as the close questions do (F-M4-A-05)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    await screen.findByText("a.txt was deleted on disk.");
    fireEvent.contextMenu(tab("a.txt"));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Save all" })));
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha"));
  });

  it("'+' opens Untitled-1; Ctrl+S opens the save dialog in the Explorer's folder; Save binds the tab (AC-M3-43)", async () => {
    const { store, disk } = setup({ "docs/taken.md": "x" }, "docs");
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    expect(tab("Untitled-1")).toHaveAttribute("aria-selected", "true");
    type("# Notes");
    expect(tab("Untitled-1")).toHaveAccessibleName("Untitled-1, unsaved changes");
    act(() => store.getState().newUntitled());
    expect(tab("Untitled-2")).toBeInTheDocument();
    fireEvent.click(tab("Untitled-1"));

    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Save Untitled-1" });
    const name = within(dialog).getByRole("textbox", { name: "File name" });
    expect(name).toHaveFocus();
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    // An existing name: error, nothing overwritten.
    fireEvent.change(name, { target: { value: "taken.md" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "A file named taken.md already exists",
    );
    expect(disk["docs/taken.md"]).toBe("x");
    fireEvent.change(name, { target: { value: "notes.md" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(disk["docs/notes.md"]).toBe("# Notes");
    expect(tab("notes.md")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Cancel in the save dialog keeps the untitled document", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    type("draft");
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(text()).toBe("draft");
  });

  it("text replaced from outside is not handed back, even when the editor would join it differently (F-M3-T-10)", async () => {
    // Mixed line endings: the editor writes the file's main separator, so handing the text back would differ.
    const { store } = setup({ "m.txt": "a\r\nb\nc" });
    act(() => store.getState().open("m.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toContain("a"));
    const id = store.getState().activeId!;
    act(() =>
      store.setState((st) => ({
        docs: st.docs.map((d) =>
          d.id === id && d.load.status === "loaded" && d.load.content.kind === "text"
            ? { ...d, load: { ...d.load, content: { ...d.load.content, text: "x\r\ny\nz" } } }
            : d,
        ),
      })),
    );
    await waitFor(() => expect(text()).toContain("x"));
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
  });

  it("Ctrl+S saves with a non-Latin layout too (physical KeyS, F-M3-T-08)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha!");
    fireEvent.keyDown(editor(), { key: "ы", code: "KeyS", ctrlKey: true });
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha!"));
  });

  it("explains binary and too large files instead of showing them (REQ-DOC-13)", async () => {
    const { store } = setup({
      "bin.dat": { kind: "binary", size: 2048 },
      "huge.log": { kind: "tooLarge", size: 60 * 1024 * 1024 },
    });
    act(() => store.getState().open("bin.dat"));
    expect(await screen.findByText(/looks like a binary file \(2 KB\)/)).toBeInTheDocument();
    act(() => store.getState().open("huge.log"));
    expect(await screen.findByText(/too large to show \(60.0 MB\)/)).toBeInTheDocument();
  });
});

describe("DocumentsPanel, review fixes (T-M3-07)", () => {
  it("the tab bar works with the keyboard (F-T-M3-07-07)", async () => {
    const { store } = setup({ "c.txt": "gamma" });
    act(() => ["a.txt", "b.txt", "c.txt"].forEach((p) => store.getState().open(p)));
    tab("c.txt").focus();
    fireEvent.keyDown(tab("c.txt"), { key: "ArrowRight" });
    expect(tab("a.txt")).toHaveAttribute("aria-selected", "true");
    expect(tab("a.txt")).toHaveFocus();
    fireEvent.keyDown(tab("a.txt"), { key: "End" });
    expect(tab("c.txt")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tab("c.txt"), { key: "Delete" });
    expect(screen.queryByRole("tab", { name: /^c\.txt/ })).toBeNull();
    fireEvent.keyDown(tab("b.txt"), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menuitem", { name: "Close others" })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", tab("b.txt").id);
    // The close buttons are not inside the tabs.
    expect(within(tab("b.txt")).queryByRole("button")).toBeNull();
  });

  it("a new document takes the focus; Escape cancels the close question (F-T-M3-07-09)", async () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    expect(editor()).toHaveFocus();
    type("x");
    act(() => void store.getState().requestClose([store.getState().activeId!]));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editor()).toHaveFocus();
  });

  it("held Ctrl+S saves once (F-T-M3-07-03)", async () => {
    const { store, ipc } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type("alpha!");
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true, repeat: true });
    expect(ipc.fsWriteFile).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(editor(), { key: "s", ctrlKey: true }));
    expect(ipc.fsWriteFile).toHaveBeenCalledTimes(1);
  });

  it("the save dialog's folders work with the keyboard; a vanished folder falls back to the root", async () => {
    const { store } = setup({}, "gone");
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true });
    const dialog = await screen.findByRole("dialog");
    const tree = within(dialog).getByRole("tree", { name: "Folder" });
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "Project folder" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    await waitFor(() =>
      expect(within(dialog).getByRole("treeitem", { name: "notes" })).toBeInTheDocument(),
    );
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(within(dialog).getByRole("treeitem", { name: "notes" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(within(dialog).getByRole("treeitem", { name: "docs" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(store.getState().saveAs).not.toBeNull();
  });
});

describe("CodeMirror views (T-M3-08)", () => {
  const gutters = () => document.querySelector(".cm-lineNumbers");
  const language = () => document.querySelector<HTMLElement>(".documents__code")?.dataset.language;

  it("highlights by type and shows line numbers in Edit, not in View or the Markdown preview (AC-M3-23, -44, D-060, D-068)", async () => {
    const { store } = setup({
      "main.rs": "fn main() {}\n",
      "notes.txt": "x",
      "README.md": "# Hi\n",
    });
    act(() => store.getState().open("main.rs"));
    await waitFor(() => expect(text()).toBe("fn main() {}\n"));
    expect(language()).toBe("rust");
    expect(gutters()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(gutters()).not.toBeNull();
    expect(isReadOnly("main.rs")).toBe(false);
    act(() => store.getState().open("notes.txt"));
    await waitFor(() => expect(text()).toBe("x"));
    expect(language()).toBe("plain");
    act(() => store.getState().open("README.md"));
    const preview = await screen.findByRole("textbox", { name: "Preview of README.md (editable)" });
    await waitFor(() => expect(preview.querySelector("h1")?.textContent).toBe("Hi"));
    expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
    expect(gutters()).toBeNull();
    expect(screen.queryByRole("button", { name: "Raw" })).toBeNull(); // Preview / Edit only (D-068)
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(gutters()).not.toBeNull();
    expect(isReadOnly("README.md")).toBe(false);
  });

  it("writes CRLF files back as CRLF, pasted LF text included; mixed files are split on every break (F-T-M3-08-01)", async () => {
    const { store } = setup({ "crlf.txt": "a\r\nb\r\n", "mixed.txt": "a\r\nb\nc\rd" });
    const storeText = (id: string) => store.getState().docs.find((d) => d.id === id)!.text;
    act(() => store.getState().open("crlf.txt"));
    await waitFor(() => expect(text()).toBe("a\nb\n"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    act(() => {
      const view = EditorView.findFromDOM(editor())!;
      view.dispatch({ changes: { from: view.state.doc.length, insert: "x\ny" } }); // a paste from an LF clipboard
    });
    expect(storeText("crlf.txt")).toBe("a\r\nb\r\nx\r\ny");
    expect(EditorView.findFromDOM(editor())!.state.doc.lines).toBe(4);
    act(() => store.getState().open("mixed.txt"));
    await waitFor(() => expect(editorOf("mixed.txt")).toBeInTheDocument());
    expect(EditorView.findFromDOM(editorOf("mixed.txt"))!.state.doc.lines).toBe(4);
    expect(storeText("mixed.txt")).toBeNull(); // not dirty on open
  });

  it("keeps undo history and the caret across tab switches; View is focusable (F-T-M3-08-03, -05)", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    act(() => {
      const view = EditorView.findFromDOM(editor())!;
      view.dispatch({ changes: { from: 5, insert: "!" }, selection: { anchor: 6 } });
    });
    act(() => store.getState().open("b.txt"));
    await waitFor(() => expect(text()).toBe("beta"));
    expect(editor()).toHaveAttribute("contenteditable", "true"); // View: read-only, still focusable
    expect(isReadOnly("b.txt")).toBe(true);
    fireEvent.click(tab("a.txt"));
    const view = EditorView.findFromDOM(editor())!;
    expect(view.state.selection.main.head).toBe(6);
    act(() => void undo(view));
    expect(text()).toBe("alpha");
  });

  it("highlights tokens in View (AC-M3-23, F-T-M3-08-04)", async () => {
    const { store } = setup({ "main.rs": "fn main() { let x = 1; }\n" });
    act(() => store.getState().open("main.rs"));
    await waitFor(() => expect(text()).toBe("fn main() { let x = 1; }\n"));
    const view = EditorView.findFromDOM(editor())!;
    expect(syntaxTree(view.state).length).toBeGreaterThan(0);
    expect(editor().querySelectorAll(".cm-line span[class]").length).toBeGreaterThan(0);
  });

  it("opens at a line with the range selected, in UTF-16 units (REQ-DOC-17)", async () => {
    const { store } = setup({ "a.txt": "first\nå😀 needle\n" });
    act(() => store.getState().open("a.txt", { goto: { line: 2, range: [4, 10] } }));
    await waitFor(() => expect(text()).toBe("first\nå😀 needle\n"));
    await waitFor(() => {
      const view = EditorView.findFromDOM(editor())!;
      const sel = view.state.selection.main;
      expect(view.state.sliceDoc(sel.from, sel.to)).toBe("needle");
    });
    expect(store.getState().docs[0]!.goto).toBeNull();
  });
});

describe("Markdown preview (T-M3-09)", () => {
  const previewOf = async (title: string) => {
    const el = await screen.findByRole("document", { name: `Preview of ${title}` });
    await waitFor(() => expect(el.shadowRoot?.querySelector("article.md")).not.toBeNull());
    return el.shadowRoot!;
  };

  it("opens Markdown in Preview; links open on click only; relative .md links open in Documents (AC-M3-19, -21)", async () => {
    const { store, services } = setup({
      "docs/a.md": ro(
        "# A\n\n[web](https://example.com) [js](javascript:alert(1)) [next](b.md) [top](#a)\n",
      ),
      "docs/b.md": ro("# B\n"),
    });
    act(() => store.getState().open("docs/a.md"));
    const doc = await previewOf("a.md");
    const links = [...doc.querySelectorAll("a")];
    // The javascript: link is not a link at all (markdown-it refuses it; it stays text).
    expect(links.map((a) => a.textContent)).toEqual(["web", "next", "top"]);
    expect(services.ipc.openUrl).not.toHaveBeenCalled(); // nothing opens by itself
    fireEvent.click(links[0]!);
    expect(services.ipc.openUrl).toHaveBeenCalledWith("https://example.com");
    fireEvent.click(links[1]!);
    await waitFor(() => expect(tab("b.md")).toHaveAttribute("aria-selected", "true"));
  });

  it("a read-only preview shows task boxes disabled; its text can be selected", async () => {
    const { store } = setup({ "todo.md": ro("# Todo\n\n- [ ] first\n- [x] second\n") });
    act(() => store.getState().open("todo.md"));
    const doc = await previewOf("todo.md");
    expect(doc.querySelector("style")!.textContent).toContain("user-select: text");
    const boxes = doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect([...boxes].map((b) => [b.disabled, b.checked])).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("a link that is not followed says why (T-M4-07)", async () => {
    const { store, services } = setup({ "docs/a.md": ro("[up](../../outside.md)\n") });
    act(() => store.getState().open("docs/a.md"));
    const doc = await previewOf("a.md");
    fireEvent.click(doc.querySelector("a")!);
    expect(services.notify).toHaveBeenCalledWith(
      "Could not follow the link: it points outside the project",
    );
  });

  it("shows project images from the backend and remote ones as placeholders (AC-M3-21)", async () => {
    const { store, services } = setup({
      "a.md": ro("![logo](logo.png) ![r](https://e.com/x.png)\n"),
    });
    const createObjectURL = vi.fn(() => "blob:kodare/1");
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    await waitFor(() =>
      expect(doc.querySelector("img")?.getAttribute("src")).toBe("blob:kodare/1"),
    );
    expect(services.ipc.fsReadImage).toHaveBeenCalledWith("p1", "logo.png");
    expect(doc.querySelector(".md-remote-image")?.textContent).toContain("https://e.com/x.png");
    expect(doc.querySelectorAll("img")).toHaveLength(1);
  });

  it("a large document shows its preview only when asked (F-M3-R-01)", async () => {
    const big = "# Big\n\n" + "text ".repeat(220_000); // > 1 MB
    const { store } = setup({ "big.md": big });
    act(() => store.getState().open("big.md"));
    expect(await screen.findByText(/big\.md is large/)).toBeInTheDocument();
    expect(screen.queryByRole("document", { name: "Preview of big.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show preview anyway" }));
    const doc = await previewOf("big.md");
    expect(doc.querySelector("h1")?.textContent).toBe("Big");
  });

  it("an image used many times is read once (F-M3-S-01)", async () => {
    const { store, services } = setup({ "a.md": ro("![a](p.png) ![b](p.png) ![c](p.png)\n") });
    URL.createObjectURL = vi.fn(() => "blob:kodare/p");
    URL.revokeObjectURL = vi.fn();
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    await waitFor(() =>
      expect([...doc.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual([
        "blob:kodare/p",
        "blob:kodare/p",
        "blob:kodare/p",
      ]),
    );
    expect(services.ipc.fsReadImage).toHaveBeenCalledTimes(1);
  });

  it("the outline lists the headings and jumps to them (AC-M3-20)", async () => {
    const { store } = setup({ "a.md": ro("# One\n\n## Two\n") });
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    const target = doc.getElementById("two")!;
    target.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "Outline" }));
    const nav = screen.getByRole("navigation", { name: "Outline" });
    fireEvent.click(within(nav).getByRole("button", { name: "Two" }));
    expect(target.scrollIntoView).toHaveBeenCalled();
    // The focus follows the jump (F-T-M3-09-11).
    expect(doc.activeElement).toBe(target);
    expect(screen.getByRole("button", { name: "Outline" })).toHaveAttribute(
      "aria-controls",
      nav.id,
    );
  });

  it("WebKit's own menu is suppressed on links and images, not on text (F-T-M3-09-01)", async () => {
    const { store } = setup({ "a.md": ro("Text [web](https://example.com)\n") });
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    expect(fireEvent.contextMenu(doc.querySelector("a")!)).toBe(false); // default prevented
    expect(fireEvent.contextMenu(doc.querySelector("p")!)).toBe(true);
  });

  it("a missing image shows a note; blob URLs are revoked when the preview goes (F-T-M3-09-05)", async () => {
    const { store, services } = setup({ "a.md": ro("![logo](logo.png) ![gone](gone.png)\n") });
    vi.mocked(services.ipc.fsReadImage).mockImplementation(async (_p: string, path: string) => {
      if (path === "gone.png") throw { kind: "NotFound", message: "no" };
      return new ArrayBuffer(4);
    });
    URL.createObjectURL = vi.fn(() => "blob:kodare/2");
    const revoke = vi.fn();
    URL.revokeObjectURL = revoke;
    act(() => store.getState().open("a.md"));
    const doc = await previewOf("a.md");
    await waitFor(() =>
      expect(doc.querySelector(".md-blocked-image")?.textContent).toBe(
        "[image not found: gone.png]",
      ),
    );
    await waitFor(() =>
      expect(doc.querySelector("img")?.getAttribute("src")).toBe("blob:kodare/2"),
    );
    await act(() => store.getState().requestClose(["a.md"]));
    expect(revoke).toHaveBeenCalledWith("blob:kodare/2");
  });
});

describe("editor states follow the tab (F-T-M4-01-01)", () => {
  it("undo survives Save As of an untitled document and a later rename", async () => {
    const { store } = setup();
    act(() => store.getState().newUntitled());
    await waitFor(() => expect(text()).toBe(""));
    type("one two");
    const id = store.getState().activeId!;
    await act(() => store.getState().saveUntitledAs(id, "n.txt"));
    await waitFor(() => expect(activeTitle()).toBe("n.txt"));
    act(() => store.getState().pathMoved("n.txt", "m.txt"));
    await waitFor(() => expect(activeTitle()).toBe("m.txt"));
    act(() => void undo(EditorView.findFromDOM(editor())!));
    expect(text()).toBe("");
  });
});

describe("save dialog errors (T-M4-07)", () => {
  it("a failed save says why in the dialog, which stays open", async () => {
    const { store, ipc } = setup();
    act(() => store.getState().newUntitled());
    await waitFor(() => expect(text()).toBe(""));
    type("draft");
    ipc.fsWriteFile.mockRejectedValueOnce(new IpcError("NotWritable", "docs is read-only"));
    await act(() => store.getState().save(store.getState().activeId!));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("File name"), { target: { value: "n.txt" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not save n.txt: docs is read-only",
    );
    expect(store.getState().saveAs).not.toBeNull();
  });
});

describe("editor states outlive the panel (F-M3-A-04)", () => {
  it("undo survives hiding Documents and a rename", async () => {
    const { store, remount } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("alpha!");
    remount();
    await waitFor(() => expect(text()).toBe("alpha!"));
    act(() => store.getState().pathMoved("a.txt", "b2.txt"));
    await waitFor(() => expect(activeTitle()).toBe("b2.txt"));
    const view = EditorView.findFromDOM(editor())!;
    act(() => void undo(view));
    expect(text()).toBe("alpha");
  });
});

describe("CSV and log views (T-M3-10)", () => {
  const gutters = () => document.querySelector(".cm-gutters");

  it("CSV opens as a table with a header, without line numbers; it offers Table / Edit only (AC-M3-24, -44, D-068)", async () => {
    const { store } = setup({
      "data.csv": 'name,note\r\nAda,"says ""hi"", twice"\r\nBo,"two\nlines"\r\n',
    });
    act(() => store.getState().open("data.csv"));
    const table = await screen.findByRole("region", { name: "Table of data.csv" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["name", "note"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((r) =>
        within(r)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ["Ada", 'says "hi", twice'],
      ["Bo", "two ⏎ lines"], // one line per cell; the full value is the tooltip
    ]);
    expect(screen.getByRole("button", { name: "Table" })).toHaveAttribute("aria-pressed", "true");
    expect(gutters()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull(); // no cap notice
    expect(screen.queryByRole("button", { name: "View" })).toBeNull(); // the table is its view (D-068)
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toContain("Ada"));
  });

  it("a CSV over 5 000 rows shows the first 5 000 and a notice (AC-M3-24)", async () => {
    const csv = "n\n" + Array.from({ length: 6000 }, (_, i) => `${i}`).join("\n");
    const { store } = setup({ "big.csv": csv });
    act(() => store.getState().open("big.csv"));
    const table = await screen.findByRole("region", { name: "Table of big.csv" });
    expect(table.querySelectorAll("tbody tr")).toHaveLength(5000); // below the header (F-T-M3-10-07)
    expect(screen.getByRole("status")).toHaveTextContent("Showing the first 5,000 rows");
  });

  it("a very wide CSV shows the first 200 columns and says so (F-T-M3-10-03)", async () => {
    const wide = Array.from({ length: 5000 }, (_, i) => `c${i}`).join(",");
    const { store } = setup({ "wide.csv": `${wide}\n1,2\n` });
    act(() => store.getState().open("wide.csv"));
    const table = await screen.findByRole("region", { name: "Table of wide.csv" });
    expect(table.querySelectorAll("th")).toHaveLength(200);
    expect(table.querySelectorAll("tbody tr td")).toHaveLength(200);
    expect(screen.getByRole("status")).toHaveTextContent("Showing the first 200 columns.");
  });

  it("a line opened in a CSV shows it in Edit, not the table (F-T-M3-10-05, D-031, D-068)", async () => {
    const { store } = setup({ "data.csv": "a,b\n1,2\n3,4\n" });
    act(() => store.getState().open("data.csv", { goto: { line: 3, range: [0, 1] } }));
    await waitFor(() => expect(text()).toBe("a,b\n1,2\n3,4\n"));
    expect(screen.getByRole("button", { name: "Edit" })).toHaveAttribute("aria-pressed", "true");
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() => expect(view.state.selection.main.from).toBe(8));
  });

  it("the table restores and reports its scroll position as the first visible line (F-T-M3-13-02, F-M3-Q-01)", async () => {
    // CRLF: the line numbers are the same as in the text views.
    const csv = "n\r\n" + Array.from({ length: 300 }, (_, i) => `row${i}`).join("\r\n");
    const { store } = setup({ "big.csv": csv });
    act(() => store.getState().open("big.csv"));
    act(() => store.getState().setScroll("big.csv", 101)); // the line of row100 (line 0 is the header)
    // Shown again (as after a restart): the row of that line is at the top.
    act(() => store.getState().setMode("big.csv", "edit"));
    act(() => store.getState().setMode("big.csv", "table"));
    const table = await screen.findByRole("region", { name: "Table of big.csv" });
    expect(table.scrollTop).toBe(100 * 22);
    table.scrollTop = 50 * 22;
    fireEvent.scroll(table);
    await waitFor(() => expect(store.getState().docs[0]!.scrollTop).toBe(51), { timeout: 1000 });
  });

  it("an empty CSV says so", async () => {
    const { store } = setup({ "empty.csv": "" });
    act(() => store.getState().open("empty.csv"));
    expect(await screen.findByText("empty.csv is empty.")).toBeInTheDocument();
  });

  it("a log shows no ANSI sequences in View; Edit edits and saves the file as it is (AC-M3-25)", async () => {
    const raw = "\x1b[32mok\x1b[0m start\n\x1b[31merror\x1b[0m stop\n";
    const { store, disk } = setup({ "app.log": raw });
    act(() => store.getState().open("app.log"));
    await waitFor(() => expect(text()).toBe("ok start\nerror stop\n"));
    expect(isReadOnly("app.log")).toBe(true);
    expect(gutters()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toBe(raw));
    type(raw + "more\n");
    await act(() => store.getState().save(store.getState().activeId!));
    expect(disk["app.log"]).toBe(raw + "more\n");
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    await waitFor(() => expect(text()).toBe("ok start\nerror stop\nmore\n"));
  });

  it("the log View never writes its text back: Ctrl+S, a reload (F-T-M3-10-01, -02)", async () => {
    const raw = "\x1b[31mone\x1b[0m\n";
    const { store, ipc, disk } = setup({ "app.log": raw });
    act(() => store.getState().open("app.log"));
    await waitFor(() => expect(text()).toBe("one\n"));
    fireEvent.keyDown(editor(), { key: "s", code: "KeyS", ctrlKey: true });
    await act(async () => {});
    expect(ipc.fsWriteFile).not.toHaveBeenCalled();
    expect(disk["app.log"]).toBe(raw);
    const id = store.getState().activeId!;
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
    // The text replaced from outside (a reload): the View follows and the document stays clean.
    const next = raw + "\x1b[32mtwo\x1b[0m\n";
    act(() =>
      store.setState((st) => ({
        docs: st.docs.map((d) =>
          d.id === id && d.load.status === "loaded" && d.load.content.kind === "text"
            ? { ...d, load: { ...d.load, content: { ...d.load.content, text: next } } }
            : d,
        ),
      })),
    );
    await waitFor(() => expect(text()).toBe("one\ntwo\n"));
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
  });

  it("a hit's columns land on the same text in a log's View; progress lines stay lines (F-T-M3-10-05, F-M3-Q-01)", async () => {
    const { store } = setup({ "run.log": "10%\r100%\n\x1b[31merror\x1b[0m: disk full\n" });
    // Line 3: the lone CR is a line break, as in CodeMirror and the search.
    act(() =>
      store.getState().open("run.log", { goto: { line: 3, range: [16, 20] }, mode: "view" }),
    );
    await waitFor(() => expect(text()).toContain("error: disk full"));
    const view = EditorView.findFromDOM(editor())!;
    expect(view.state.doc.lines).toBe(4);
    await waitFor(() => {
      const sel = view.state.selection.main;
      expect(view.state.sliceDoc(sel.from, sel.to)).toBe("disk");
    });
  });
});

describe("SVG as an image or text (D-044, D-060)", () => {
  it("opens as an image; Edit reads it as text; there is no View; Image waits for unsaved changes", async () => {
    const { store, ipc } = setup({ "logo.svg": "<svg/>\n" });
    URL.createObjectURL = vi.fn(() => "blob:kodare/svg");
    URL.revokeObjectURL = vi.fn();
    act(() => store.getState().open("logo.svg"));
    await waitFor(() => expect(document.querySelector(".documents__image img")).not.toBeNull());
    expect(screen.getByRole("button", { name: "Image" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(text()).toBe("<svg/>\n"));
    expect(ipc.fsReadFile).toHaveBeenLastCalledWith("p1", "logo.svg", true);
    type("<svg></svg>\n");
    expect(screen.getByRole("button", { name: "Image" })).toBeDisabled();
    await act(() => store.getState().save("logo.svg"));
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    await waitFor(() => expect(document.querySelector(".documents__image img")).not.toBeNull());
    expect(ipc.fsReadFile).toHaveBeenLastCalledWith("p1", "logo.svg", false);
  });

  it("a mode switch while the file is read ends in the right content (F-T-M3-11-02)", async () => {
    const { store, ipc } = setup({ "logo.svg": "<svg/>\n" });
    URL.createObjectURL = vi.fn(() => "blob:kodare/svg");
    URL.revokeObjectURL = vi.fn();
    act(() => {
      store.getState().open("logo.svg", { goto: { line: 1 } }); // reads as text
      store.getState().setMode("logo.svg", "image"); // before the text arrives
    });
    await waitFor(() => expect(document.querySelector(".documents__image img")).not.toBeNull());
    expect(ipc.fsReadFile).toHaveBeenLastCalledWith("p1", "logo.svg", false);
    const doc = store.getState().docs[0]!;
    expect(doc.load.status === "loaded" && doc.load.content.kind).toBe("image");
  });

  it("a line in an SVG opens its text (D-031)", async () => {
    const { store, ipc } = setup({ "logo.svg": "<svg>\n  <rect/>\n</svg>\n" });
    act(() => store.getState().open("logo.svg", { goto: { line: 2, range: [2, 7] } }));
    await waitFor(() => expect(text()).toBe("<svg>\n  <rect/>\n</svg>\n"));
    expect(ipc.fsReadFile).toHaveBeenCalledWith("p1", "logo.svg", true);
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() => {
      const sel = view.state.selection.main;
      expect(view.state.sliceDoc(sel.from, sel.to)).toBe("<rect");
    });
  });
});

describe("file sync (T-M4-04)", () => {
  it("a clean tab reloads in place, shows it for a moment, and the reload is no undo step (AC-M4-03)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { store, disk } = setup();
      act(() => store.getState().open("a.txt", { mode: "edit" }));
      await waitFor(() => expect(text()).toBe("alpha"));
      disk["a.txt"] = "alpha and more";
      act(() => store.getState().checkDisk(["a.txt"]));
      await waitFor(() => expect(text()).toBe("alpha and more"));
      expect(screen.getByRole("status")).toHaveTextContent("Reloaded from disk");
      act(() => void undo(EditorView.findFromDOM(editor())!));
      expect(text()).toBe("alpha and more");
      await act(async () => void vi.advanceTimersByTime(2100));
      expect(screen.queryByText("Reloaded from disk")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("unsaved edits and a change on disk: conflict; view, overwrite (confirmed) and discard (confirmed) (AC-M4-04)", async () => {
    const { store, disk, ipc } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("mine!");
    disk["a.txt"] = "theirs, longer";
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("changed on disk while you have unsaved changes");
    expect(text()).toBe("mine!");
    // Save is blocked.
    expect(await act(() => store.getState().save("a.txt"))).toBe("conflict");
    expect(disk["a.txt"]).toBe("theirs, longer");
    // View the disk version, read-only, and back.
    fireEvent.click(within(banner).getByRole("button", { name: "View disk version" }));
    await waitFor(() => expect(text()).toBe("theirs, longer"));
    fireEvent.click(within(banner).getByRole("button", { name: "Back to my version" }));
    await waitFor(() => expect(text()).toBe("mine!"));
    // Overwrite, confirmed: a forced write.
    fireEvent.click(within(banner).getByRole("button", { name: "Overwrite disk with mine…" }));
    fireEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    await waitFor(() => expect(disk["a.txt"]).toBe("mine!"));
    expect(ipc.fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "mine!",
      expect.anything(),
      true,
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // Again, now discarding mine.
    type("mine again");
    disk["a.txt"] = "theirs once more";
    act(() => store.getState().checkDisk(["a.txt"]));
    const again = await screen.findByRole("alert");
    fireEvent.click(within(again).getByRole("button", { name: "Discard mine and reload…" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard mine" }));
    await waitFor(() => expect(text()).toBe("theirs once more"));
    expect(D.isDirty(store.getState().docs[0]!)).toBe(false);
  });

  it("deleted on disk: Save recreates it, Close closes (AC-M4-06)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("a.txt was deleted on disk.");
    fireEvent.click(within(banner).getByRole("button", { name: "Save (recreate)" }));
    await waitFor(() => expect(disk["a.txt"]).toBe("alpha"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("the app's own save triggers nothing (AC-M4-07)", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("alpha!");
    await act(() => store.getState().save("a.txt"));
    act(() => store.getState().checkDisk(["a.txt"]));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("file sync, review fixes (F-T-M4-04)", () => {
  const view = () => EditorView.findFromDOM(editor())!;

  it("after a reload, undo takes back the user's own edit and the caret stays (F-T-M4-04-02)", async () => {
    const { store, disk } = setup({ "c.txt": "line one\nline two\nline three" });
    act(() => store.getState().open("c.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("line one\nline two\nline three"));
    act(() => view().dispatch({ changes: { from: 0, insert: "X" }, selection: { anchor: 3 } }));
    await act(() => store.getState().save("c.txt"));
    disk["c.txt"] = "Xline one\nline two\nline THREE!";
    act(() => store.getState().checkDisk(["c.txt"]));
    await waitFor(() => expect(text()).toBe("Xline one\nline two\nline THREE!"));
    expect(view().state.selection.main.head).toBe(3);
    act(() => void undo(view()));
    expect(text()).toBe("line one\nline two\nline THREE!");
  });

  it("a reload that changes the line separator writes the new one (F-T-M4-04-10)", async () => {
    const { store, disk } = setup({ "c.txt": "a\nb" });
    act(() => store.getState().open("c.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("a\nb"));
    disk["c.txt"] = "a\r\nb\r\nc";
    act(() => store.getState().checkDisk(["c.txt"]));
    await waitFor(() => expect(text()).toBe("a\nb\nc"));
    act(() => view().dispatch({ changes: { from: view().state.doc.length, insert: "!" } }));
    expect(store.getState().docs.find((d) => d.id === "c.txt")!.text).toBe("a\r\nb\r\nc!");
  });

  it("deleted on disk: Close closes; a tab that cannot be written offers only Close (F-T-M4-04-12, -16)", async () => {
    const { store, disk } = setup({ "bin.dat": { kind: "binary", size: 3 } });
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    delete disk["a.txt"];
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    fireEvent.click(within(banner).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(store.getState().docs.some((d) => d.id === "a.txt")).toBe(false));
    act(() => store.getState().open("bin.dat"));
    await screen.findByText(/looks like a binary file/);
    delete disk["bin.dat"];
    act(() => store.getState().checkDisk(["bin.dat"]));
    const second = await screen.findByRole("alert");
    expect(within(second).queryByRole("button", { name: "Save (recreate)" })).toBeNull();
    expect(within(second).getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("View disk version works in the Markdown preview (F-T-M4-04-06)", async () => {
    const { store, disk } = setup({ "n.md": "# Mine" });
    act(() => store.getState().open("n.md"));
    const editable = await screen.findByRole("textbox", { name: "Preview of n.md (editable)" });
    await waitFor(() => expect(editable.querySelector("h1")?.textContent).toBe("Mine"));
    act(() => store.getState().edit("n.md", "# Mine, edited"));
    await waitFor(() => expect(editable.querySelector("h1")?.textContent).toBe("Mine, edited"));
    disk["n.md"] = "# Theirs";
    act(() => store.getState().checkDisk(["n.md"]));
    const banner = await screen.findByRole("alert");
    fireEvent.click(within(banner).getByRole("button", { name: "View disk version" }));
    // The disk version is shown read-only.
    const preview = await screen.findByRole("document", { name: "Preview of n.md" });
    await waitFor(() =>
      expect(preview.shadowRoot?.querySelector("h1")?.textContent).toBe("Theirs"),
    );
  });

  it("the confirmation focuses Cancel and gives the focus back to the button that asked (F-T-M4-04-13)", async () => {
    const { store, disk } = setup();
    act(() => store.getState().open("a.txt", { mode: "edit" }));
    await waitFor(() => expect(text()).toBe("alpha"));
    type("mine");
    disk["a.txt"] = "theirs";
    act(() => store.getState().checkDisk(["a.txt"]));
    const banner = await screen.findByRole("alert");
    const ask = within(banner).getByRole("button", { name: "Overwrite disk with mine…" });
    fireEvent.click(ask);
    const dialog = screen.getByRole("alertdialog");
    expect(banner).not.toContainElement(dialog);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ask).toHaveFocus();
    expect(disk["a.txt"]).toBe("theirs");
  });
});

describe("DocumentsPanel preview tabs (T-M4-10, AC-M4-16)", () => {
  it("shows the preview tab in italics; a double click, Keep open or typing keeps it", async () => {
    const { store } = setup({ "c.txt": "gamma", "d.txt": "delta" });
    act(() => store.getState().open("a.txt", { preview: true }));
    await waitFor(() => expect(text()).toBe("alpha"));
    expect(tab("a.txt")).toHaveAccessibleName("a.txt, preview");
    expect(tab("a.txt").parentElement).toHaveClass("documents__tab--preview");
    act(() => store.getState().open("b.txt", { preview: true }));
    await waitFor(() => expect(text()).toBe("beta"));
    expect(docTabs().map((t) => t.textContent)).toEqual(["b.txt"]);
    // A double click on the tab keeps it.
    fireEvent.doubleClick(tab("b.txt"));
    expect(tab("b.txt")).toHaveAccessibleName("b.txt");
    expect(tab("b.txt").parentElement).not.toHaveClass("documents__tab--preview");
    // Keep open from the tab's menu.
    act(() => store.getState().open("a.txt", { preview: true }));
    fireEvent.contextMenu(tab("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Keep open" }));
    expect(tab("a.txt")).toHaveAccessibleName("a.txt");
    // Enter on a preview tab keeps it (F-T-M4-10-03).
    act(() => store.getState().open("d.txt", { preview: true }));
    fireEvent.keyDown(tab("d.txt"), { key: "Enter" });
    expect(tab("d.txt")).toHaveAccessibleName("d.txt");
    // Typing keeps it.
    act(() => store.getState().open("c.txt", { preview: true, mode: "edit" }));
    await waitFor(() => expect(text()).toBe("gamma"));
    type("gamma!");
    expect(tab("c.txt")).toHaveAccessibleName("c.txt, unsaved changes");
    expect(store.getState().docs.map((d) => d.preview)).toEqual([false, false, false, false]);
  });

  it("keystrokes a preview's view still holds keep it when another preview opens (F-T-M4-10-02)", () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt", { preview: true }));
    const old = store.getState().docs[0]!;
    // A view that hands its pending text over late (large documents).
    store.getState().setFlusher(D.editorKey(old), () => store.getState().edit(old.id, "typed"));
    act(() => store.getState().open("b.txt", { preview: true }));
    expect(store.getState().docs.map((d) => [d.id, d.preview, d.text])).toEqual([
      ["a.txt", false, "typed"],
      ["b.txt", true, null],
    ]);
  });
});

describe("structured files as a tree (T-M4-11, AC-M4-17, -19)", () => {
  const json =
    '{\n  "name": "kodare",\n  "scripts": {\n    "test": "vitest run",\n    "lint": "oxlint"\n  },\n  "files": [1, 2, 3]\n}\n';
  const rows = () => screen.getAllByRole("treeitem").map((r) => r.getAttribute("data-node"));
  const row = (path: string) =>
    screen.getAllByRole("treeitem").find((r) => r.getAttribute("data-node") === path)!;

  it("opens JSON as a tree: typed values, sizes, expand and collapse (also all)", async () => {
    const { store } = setup({ "package.json": json });
    act(() => store.getState().open("package.json"));
    await waitFor(() =>
      expect(screen.getByRole("tree", { name: "Tree of package.json" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Tree" })).toHaveAttribute("aria-pressed", "true");
    // Tree / Edit only, no View (D-064); opened fully expanded.
    expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    expect(rows()).toHaveLength(8);
    expect(row("name")).toHaveTextContent('name: "kodare"string');
    expect(row("scripts")).toHaveTextContent("scripts: {2}");
    expect(row("files")).toHaveTextContent("files: [3]");
    expect(row("scripts")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(rows()).toEqual(["name", "scripts", "files"]);
    fireEvent.click(row("scripts"));
    expect(rows()).toEqual(["name", "scripts", "scripts.test", "scripts.lint", "files"]);
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(rows()).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(rows()).toEqual(["name", "scripts", "files"]);
    // The keyboard: Right expands, Down moves, Left goes to the parent.
    const tree = screen.getByRole("tree");
    fireEvent.keyDown(tree, { key: "Home" });
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(row("scripts")).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(row("scripts.test")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tree, { key: "ArrowLeft" });
    expect(row("scripts")).toHaveAttribute("aria-selected", "true");
  });

  it("filters to matches and their parents; copies a value and a path", async () => {
    const { store, services } = setup({ "package.json": json });
    act(() => store.getState().open("package.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter package.json" }), {
      target: { value: "oxlint" },
    });
    await waitFor(() => expect(rows()).toEqual(["scripts", "scripts.lint"]));
    expect(screen.getByRole("status")).toHaveTextContent("1 match");
    fireEvent.contextMenu(row("scripts.lint"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(services.ipc.clipboardWrite).toHaveBeenLastCalledWith("clipboard", "scripts.lint");
    fireEvent.contextMenu(row("scripts"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy value/ }));
    expect(services.ipc.clipboardWrite).toHaveBeenLastCalledWith(
      "clipboard",
      '{\n  "test": "vitest run",\n  "lint": "oxlint"\n}',
    );
  });

  it("follows edits; an invalid file shows the text with a notice naming the line", async () => {
    const { store } = setup({ "a.json": '{"a": 1}' });
    act(() => store.getState().open("a.json"));
    await waitFor(() => expect(rows()).toEqual(["a"]));
    act(() => store.getState().edit("a.json", '{"a": 1, "b": 2}'));
    expect(rows()).toEqual(["a", "b"]);
    act(() => store.getState().edit("a.json", '{\n  "a": 1,\n  "b" 2\n}'));
    expect(screen.queryByRole("tree")).toBeNull();
    expect(screen.getByText(/Could not read a\.json as JSON \(line 3\)/)).toBeInTheDocument();
    expect(text()).toContain('"b" 2');
    fireEvent.click(screen.getByRole("button", { name: "Edit at line 3" }));
    expect(store.getState().docs[0]!.mode).toBe("edit");
  });

  it("keeps the expanded nodes across a tab switch and a remount", async () => {
    const { store, remount } = setup({ "package.json": json });
    act(() => store.getState().open("package.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    fireEvent.click(row("scripts"));
    expect(rows()).not.toContain("scripts.test");
    act(() => store.getState().open("a.txt"));
    act(() => store.getState().activate("package.json"));
    await waitFor(() => expect(rows()).toContain("files[0]"));
    expect(rows()).not.toContain("scripts.test");
    remount();
    await waitFor(() => expect(rows()).toContain("files[0]"));
    expect(rows()).not.toContain("scripts.test");
    expect(store.getState().docs[0]!.tree).toMatchObject({ all: true, flip: ["scripts"] });
  });

  it("YAML and TOML open as trees too", async () => {
    const { store } = setup({ "c.yaml": "a:\n  b: [1, 2]\n", "c.toml": "[t]\nk = true\n" });
    act(() => store.getState().open("c.yaml"));
    await waitFor(() => expect(rows()).toEqual(["a", "a.b", "a.b[0]", "a.b[1]"]));
    act(() => store.getState().open("c.toml"));
    await waitFor(() => expect(rows()).toEqual(["t", "t.k"]));
  });

  it("CSS: at-rules hold rules, colours get swatches, a click on a declaration opens Edit at its line", async () => {
    const css = "a { color: red !important; }\n@media print {\n  .x {\n    --gap: 4px;\n  }\n}\n";
    const { store } = setup({ "s.css": css });
    act(() => store.getState().open("s.css"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    expect(rows()).toEqual([
      "a",
      "a > color",
      "@media print",
      "@media print > .x",
      "@media print > .x > --gap",
    ]);
    expect(row("a > color").querySelector(".tree__swatch")).not.toBeNull();
    expect(row("a > color")).toHaveTextContent("!important");
    expect(row("@media print > .x > --gap")).toHaveClass("tree__row--custom");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "gap" } });
    await waitFor(() =>
      expect(rows()).toEqual(["@media print", "@media print > .x", "@media print > .x > --gap"]),
    );
    fireEvent.click(row("@media print > .x > --gap"));
    expect(store.getState().docs[0]!.mode).toBe("edit");
    const view = EditorView.findFromDOM(editor())!;
    await waitFor(() =>
      expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(4),
    );
  });
});

describe("tree review fixes (F-T-M4-11)", () => {
  const rows = () => screen.getAllByRole("treeitem");

  it("-01: a large array is not rendered whole before the view is measured", async () => {
    const big = JSON.stringify(Array.from({ length: 100_000 }, (_, i) => i));
    const { store } = setup({ "big.json": big });
    act(() => store.getState().open("big.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    expect(rows().length).toBeLessThanOrEqual(200);
    expect(rows()[0]).toHaveAttribute("aria-setsize", "100000");
  });

  it("-02: a click on a parent the filter holds open changes nothing", async () => {
    const { store } = setup({ "d.json": '{"deps": {"react": 1}, "x": 2}' });
    act(() => store.getState().open("d.json"));
    await waitFor(() => expect(screen.getByRole("tree")).toBeInTheDocument());
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "react" } });
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(rows()[0]!);
    expect(rows()).toHaveLength(2);
    expect(store.getState().docs[0]!.tree).toBeNull();
  });
});

describe("Diff mode (F14-12)", () => {
  it("every text file offers Diff; it shows Git's change, coloured by line kind", async () => {
    const { store } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    const diff = screen.getByRole("button", { name: "Diff" });
    fireEvent.click(diff);
    const pre = await screen.findByLabelText("Changes in a.txt");
    expect(pre.querySelector(".diff__line--add")?.textContent).toBe("+alpha\n");
    expect(pre.querySelector(".diff__line--del")?.textContent).toBe("-old\n");
    expect(pre.querySelector(".diff__line--hunk")).not.toBeNull();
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

describe("a failed backup and drafts (J15, J12, D-144)", () => {
  it("a save whose backup failed asks; Save without backup saves once, Cancel keeps the changes", async () => {
    const { store, ipc, disk } = setup();
    act(() => store.getState().open("a.txt"));
    await waitFor(() => expect(text()).toBe("alpha"));
    act(() => store.getState().edit("a.txt", "alpha!"));
    ipc.fsWriteFile.mockRejectedValueOnce(
      new IpcError("BackupFailed", "Kodare could not make a backup of a.txt: no space left"),
    );
    await act(() => store.getState().save("a.txt"));
    const ask = screen.getByRole("alertdialog", { name: "Save a.txt without a backup?" });
    expect(ask).toHaveTextContent("no space left");
    expect(ask).toHaveTextContent("Kodare keeps no copy of what it held before");
    // The safe answer has the focus; Escape cancels.
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(ask, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(disk["a.txt"]).toBe("alpha");
    expect(D.isDirty(store.getState().docs[0]!)).toBe(true);
    // Again, and confirmed: saved once without a backup.
    ipc.fsWriteFile.mockRejectedValueOnce(new IpcError("BackupFailed", "no space left"));
    await act(() => store.getState().save("a.txt"));
    const again = screen.getByRole("alertdialog", { name: "Save a.txt without a backup?" });
    await act(async () =>
      fireEvent.click(within(again).getByRole("button", { name: "Save without backup" })),
    );
    expect(disk["a.txt"]).toBe("alpha!");
    expect(ipc.fsWriteFile).toHaveBeenLastCalledWith(
      "p1",
      "a.txt",
      "alpha!",
      base(5),
      false,
      "project",
      true,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("the recovery card lists the drafts with Restore and Discard", async () => {
    const restore = vi.fn(async () => undefined);
    const discard = vi.fn(async () => undefined);
    const drafts = createStore<DraftsState>(() => ({
      recovery: [
        {
          key: "file:project:docs/a.md",
          kind: "file",
          path: "docs/a.md",
          root: "project",
          title: "a.md",
          text: "x",
          baseline: null,
          savedMs: Date.UTC(2026, 10, 28, 9, 0),
        },
        {
          key: "untitled:Untitled-2",
          kind: "untitled",
          path: null,
          root: null,
          title: "Untitled-2",
          text: "y",
          baseline: null,
          savedMs: 1,
        },
      ],
      restore,
      discard,
    }));
    setup({}, "", { drafts: () => drafts });
    const card = screen.getByRole("group", { name: "Recover unsaved changes" });
    expect(card).toHaveTextContent("Unsaved changes from an earlier session");
    expect(card).toHaveTextContent("docs/a.md");
    expect(card).toHaveTextContent("new document, not saved yet");
    fireEvent.click(within(card).getByRole("button", { name: "Restore a.md" }));
    expect(restore).toHaveBeenCalledWith("file:project:docs/a.md");
    fireEvent.click(within(card).getByRole("button", { name: "Discard the draft of Untitled-2" }));
    expect(discard).toHaveBeenCalledWith("untitled:Untitled-2");
    fireEvent.click(within(card).getByRole("button", { name: "Discard all" }));
    expect(discard).toHaveBeenCalledTimes(3);
    act(() => drafts.setState({ recovery: [] }));
    expect(screen.queryByRole("group", { name: "Recover unsaved changes" })).toBeNull();
  });
});

describe("decision tabs (T-M7-01)", () => {
  const entry = (status: DecisionEntry["status"], title: string | null): DecisionEntry =>
    entryOf(detailOf(), { status, title });
  const summary = (
    revision: number,
    entries: DecisionEntry[],
    unavailable: DecisionsSummary["unavailable"] = null,
  ) => ({ revision, unavailable, counts: {}, entries }) as unknown as DecisionsSummary;

  function decisionsDouble(first: DecisionsSummary) {
    let push!: (u: DecisionsUpdate) => void;
    const decisions = createDecisionsStore({
      listen: async (onUpdate) => void (push = onUpdate),
      list: async () => first,
      show: async (_id, decisionId) => detailOf({ id: decisionId, revision: 9 }),
    });
    return { decisions, push: (s: DecisionsSummary) => act(() => push({ id: "p1", summary: s })) };
  }

  it("shows the decision's title and status, follows changes, and says when it is gone", async () => {
    const { decisions, push } = decisionsDouble(summary(1, [entry("pending", "Which database?")]));
    await decisions.getState().start();
    decisions.getState().track("p1");
    const { store } = setup({}, "", { decisions });
    act(() => store.getState().openView(D.decisionViewOf("DEC-000012")));
    const t = await screen.findByRole("tab", {
      name: "DEC-000012 · Which database?, waiting for you",
    });
    expect(t.querySelector(".documents__decision--pending")).not.toBeNull();
    expect(t).toHaveAttribute("data-doc-id", "/view/decision:DEC-000012");
    const body = screen.getByRole("region", { name: "Decision DEC-000012" });
    expect(body).toHaveTextContent("Waiting for you");
    expect(body).toHaveTextContent("Blocking work");
    await waitFor(() => expect(body).toHaveTextContent("The questions (4)"));

    push(summary(2, [entry("answered", "Which database?")]));
    expect(t).toHaveAccessibleName("DEC-000012 · Which database?, answered");
    expect(t.querySelector(".documents__decision--answered")).not.toBeNull();
    expect(body).toHaveTextContent("Answered");

    // The file went: the tab stays and says so.
    push(summary(3, []));
    expect(t).toHaveAccessibleName("DEC-000012, no longer exists");
    expect(body).toHaveTextContent("This decision no longer exists in decisions/.");
  });

  it("without a decisions folder the tab says how to create one", async () => {
    const { decisions } = decisionsDouble(summary(1, [], { reason: "noFolder", detail: null }));
    await decisions.getState().start();
    decisions.getState().track("p1");
    const { store } = setup({}, "", { decisions });
    act(() => store.getState().openView(D.decisionViewOf("DEC-000012")));
    const body = await screen.findByRole("region", { name: "Decision DEC-000012" });
    await waitFor(() => expect(body).toHaveTextContent("has no decisions/ folder yet"));
    expect(body).toHaveTextContent("Initialize structure in Settings › Project › AI workspace");
  });

  it("a decision protocol file opens read-only with a note and a way to its decision view (T-M6-08, F-M6-03)", async () => {
    const { decisions } = decisionsDouble(summary(1, [entry("pending", "Which database?")]));
    await decisions.getState().start();
    decisions.getState().track("p1");
    const yaml = "schema_version: 1\nid: DEC-000012\n";
    const { store } = setup(
      {
        "workspace/decisions/DEC-000012.decision.yaml": {
          kind: "text",
          text: yaml,
          editable: false,
          baseline: base(yaml.length),
          decision: "DEC-000012",
        },
        "workspace/decisions/README.md": "# Decisions\n",
      },
      "",
      { decisions },
    );
    act(() => store.getState().open("workspace/decisions/DEC-000012.decision.yaml"));
    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent(
      "Read-only: decision files are written only by Claude Code and Kodare's decision view; they are never changed.",
    );
    // It opens in the tree (still parsed although read-only); Edit is off and says why.
    expect(await screen.findByText('"DEC-000012"')).toBeInTheDocument();
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAttribute(
      "title",
      "Decision files are read-only: answer in the decision view",
    );
    // Asked for at a line (e.g. from search), the text is shown read-only.
    act(() =>
      store.getState().open("workspace/decisions/DEC-000012.decision.yaml", {
        mode: "edit",
        goto: { line: 2 },
      }),
    );
    await waitFor(() => expect(editor()).toBeTruthy());
    expect(isReadOnly(activeTitle())).toBe(true);
    fireEvent.click(
      within(note).getByRole("button", { name: "Open DEC-000012 in the decision view" }),
    );
    await waitFor(() =>
      expect(current.getState().activeId).toContain(D.decisionViewOf("DEC-000012")),
    );
    expect(await screen.findByRole("region", { name: "Decision DEC-000012" })).toBeInTheDocument();

    // The README next to it stays editable and has no note.
    act(() => store.getState().open("workspace/decisions/README.md", { mode: "edit" }));
    await waitFor(() => expect(activeTitle()).toBe("README.md"));
    expect(screen.queryByRole("note")).toBeNull();
  });
});
