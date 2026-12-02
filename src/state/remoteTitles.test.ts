// T-INV-38 (WA-23) — remote documents' tab titles once read.
import { afterEach, describe, expect, it } from "vitest";
import { forgetRemoteTitles, remoteTab, remoteTitles, setRemoteTitle } from "./remoteTitles";
import { shownTab } from "../ui/documents/DocumentsPanel";
import { viewTabId, type Doc } from "./documents";

afterEach(() => forgetRemoteTitles("p1"));

describe("remote tab titles", () => {
  it('a pull request is "#12 · Title" (the repository in the tooltip), a Jira issue "ABC-1 · Summary"', () => {
    setRemoteTitle("p1", "github:octo/hello#12", "Speed up");
    setRemoteTitle("p1", "jira:ABC-1", "Fix it");
    const own = remoteTitles.getState().byProject.p1;
    expect(remoteTab("github:octo/hello#12", own)).toEqual({
      title: "#12 · Speed up",
      tooltip: "octo/hello#12 · Speed up",
    });
    expect(remoteTab("jira:ABC-1", own)).toEqual({
      title: "ABC-1 · Fix it",
      tooltip: "ABC-1 · Fix it",
    });
    // Not read yet, or not a remote view: none.
    expect(remoteTab("jira:ABC-2", own)).toBeNull();
    expect(remoteTab("settings", own)).toBeNull();
  });

  it("a title that did not change does not notify; a closed project's are forgotten", () => {
    setRemoteTitle("p1", "jira:ABC-1", "Fix it");
    const before = remoteTitles.getState();
    setRemoteTitle("p1", "jira:ABC-1", "Fix it");
    expect(remoteTitles.getState()).toBe(before);
    forgetRemoteTitles("p1");
    expect(remoteTitles.getState().byProject.p1).toBeUndefined();
  });

  it("the Documents tab shows it once read, else the bare name", () => {
    const doc = {
      kind: "view",
      id: viewTabId("jira:ABC-1"),
      title: "ABC-1",
      path: null,
    } as unknown as Doc;
    expect(shownTab(doc, null, null, undefined).title).toBe("ABC-1");
    setRemoteTitle("p1", "jira:ABC-1", "Fix it");
    expect(shownTab(doc, null, null, remoteTitles.getState().byProject.p1)).toMatchObject({
      title: "ABC-1 · Fix it",
      tooltip: "ABC-1 · Fix it",
      marker: null,
    });
  });
});
