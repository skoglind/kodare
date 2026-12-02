// T-INV-56 (UX-01, D-198) — moving the focus between a project's panels with F6 / Shift+F6.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cyclePanel,
  focusPanel,
  installPanelFocusMemory,
  panelOf,
  shownPanels,
} from "./panelFocus";

/** A project as ProjectView draws it: Explorer, the two terminal panes (with xterm's input), Documents. */
function project(id: string): HTMLElement {
  const el = document.createElement("div");
  el.dataset.projectId = id;
  el.innerHTML = `
    <aside class="panel panel--explorer">
      <button role="tab" aria-selected="false">Workspace</button>
      <button role="tab" aria-selected="true">Files</button>
      <div role="tree" tabindex="0"><div role="treeitem" tabindex="-1" id="${id}-row">a.txt</div></div>
    </aside>
    <main class="centre">
      <section data-terminal-role="claude" tabindex="0"><textarea class="xterm-helper-textarea"></textarea></section>
      <section data-terminal-role="personal" tabindex="0"><textarea class="xterm-helper-textarea"></textarea></section>
    </main>
    <aside class="panel panel--documents">
      <button role="tab" aria-selected="true">Documents</button>
      <div class="documents__tabs" role="tablist">
        <div role="tab" aria-selected="false" tabindex="-1">a.txt</div>
        <div role="tab" aria-selected="true" tabindex="0" id="${id}-doc">b.txt</div>
      </div>
    </aside>`;
  document.body.appendChild(el);
  return el;
}

const at = () => panelOf("p", document.activeElement);

let remove: () => void;
beforeEach(() => {
  remove = installPanelFocusMemory();
});
afterEach(() => {
  remove();
  document.body.innerHTML = "";
});

describe("panel focus (F6)", () => {
  it("F6 cycles Explorer → Claude → Personal → Documents and wraps; Shift+F6 goes back", () => {
    project("p");
    expect(shownPanels("p")).toEqual(["explorer", "claude", "personal", "documents"]);
    // From outside every panel: the first (or, backwards, the last).
    expect(cyclePanel("p", 1)).toBe("explorer");
    expect(document.activeElement?.textContent).toBe("Files");
    expect(cyclePanel("p", 1)).toBe("claude");
    expect(document.activeElement).toHaveClass("xterm-helper-textarea");
    expect(cyclePanel("p", 1)).toBe("personal");
    expect(cyclePanel("p", 1)).toBe("documents");
    // An open document's tab, not the Documents | Settings tab.
    expect(document.activeElement?.id).toBe("p-doc");
    expect(cyclePanel("p", 1)).toBe("explorer");
    expect(cyclePanel("p", -1)).toBe("documents");
    expect(cyclePanel("p", -1)).toBe("personal");
    (document.activeElement as HTMLElement).blur();
    expect(cyclePanel("p", -1)).toBe("documents");
  });

  it("skips hidden panels: a closed panel, the terminal a zoom hides", () => {
    const el = project("p");
    el.querySelector(".panel--explorer")!.remove();
    el.querySelector<HTMLElement>('[data-terminal-role="claude"]')!.hidden = true;
    expect(shownPanels("p")).toEqual(["personal", "documents"]);
    expect(cyclePanel("p", 1)).toBe("personal");
    expect(cyclePanel("p", 1)).toBe("documents");
    expect(cyclePanel("p", 1)).toBe("personal");
    expect(focusPanel("p", "claude")).toBe(false);
    expect(at()).toBe("personal");
  });

  it("a panel gets back the element that last had the focus in it", () => {
    project("p");
    document.getElementById("p-row")!.focus();
    expect(at()).toBe("explorer");
    expect(cyclePanel("p", 1)).toBe("claude");
    expect(cyclePanel("p", -1)).toBe("explorer");
    expect(document.activeElement?.id).toBe("p-row");
    // Gone from the page: the entry point again.
    document.getElementById("p-row")!.remove();
    focusPanel("p", "claude");
    focusPanel("p", "explorer");
    expect(document.activeElement?.textContent).toBe("Files");
  });

  it("works within the given project only; a panel with nothing to focus is passed over", () => {
    project("other");
    const el = project("p");
    el.querySelector(".panel--documents")!.innerHTML = "<p>Previews</p>";
    document.querySelector<HTMLElement>('[data-project-id="other"] [role="tab"]')!.focus();
    expect(at()).toBeNull();
    focusPanel("p", "personal");
    expect(cyclePanel("p", 1)).toBe("explorer");
    expect(
      document.activeElement?.closest<HTMLElement>("[data-project-id]")?.dataset.projectId,
    ).toBe("p");
  });

  it("a single shown panel keeps the focus", () => {
    const el = project("p");
    el.querySelector(".panel--explorer")!.remove();
    el.querySelector(".panel--documents")!.remove();
    el.querySelector<HTMLElement>('[data-terminal-role="personal"]')!.hidden = true;
    focusPanel("p", "claude");
    expect(cyclePanel("p", 1)).toBe("claude");
    expect(at()).toBe("claude");
  });
});
