// The PDF view on its own, with pdf.js replaced by a stand-in (T-INV-67, DOC-25; T-INV-68, DOC-26): go to a page,
// zoom by the bar, the keys and Ctrl+wheel, the place restored from the tab and reported back, kept across a zoom;
// a password-protected file says so. jsdom lays nothing out: the panel is 0 px wide (Fit width is 100 %) and the
// scroll offset is stored by the stand-in below.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PdfView } from "./PdfView";
import { forgetViews, tabView } from "./viewState";

/** Five pages of 100 × 200 pt. */
const PAGES = 5;
const fakePage = {
  getViewport: ({ scale }: { scale: number }) => ({
    width: 100 * scale,
    height: 200 * scale,
    scale,
  }),
  render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
  streamTextContent: () => ({}),
  cleanup: () => {},
};
const state = { password: false };
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: state.password
      ? Promise.reject(Object.assign(new Error("needs a password"), { name: "PasswordException" }))
      : Promise.resolve({ numPages: PAGES, getPage: async () => fakePage }),
    destroy: async () => {},
  }),
  TextLayer: class {
    render() {
      return Promise.resolve();
    }
    cancel() {}
  },
}));

const PROJECT = "pdf-test";
const GAP = 12;
/** The top of page `i` (0-based) at `scale`, as the view lays the pages out. */
const topOf = (i: number, scale = 1) => GAP + i * (200 * scale + GAP);

// jsdom keeps no scroll offset: a stored one, per element.
const offsets = new WeakMap<Element, number>();
const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return offsets.get(this) ?? 0;
    },
    set(this: Element, v: number) {
      offsets.set(this, v);
    },
  });
});
afterAll(() => {
  if (original) Object.defineProperty(Element.prototype, "scrollTop", original);
});
afterEach(() => {
  forgetViews(PROJECT);
  state.password = false;
});

const readBytes = async () => new ArrayBuffer(4);

function show(props: { savedAt?: number; onPlace?(at: number): void } = {}) {
  return render(
    <PdfView
      projectId={PROJECT}
      tabKey="tab-1"
      path="doc.pdf"
      title="doc.pdf"
      version={1}
      readBytes={readBytes}
      openExternal={() => {}}
      {...props}
    />,
  );
}

const pageField = () => screen.findByRole("textbox", { name: "Page" });
const pages = () => screen.getByLabelText("Pages of doc.pdf");
const zoomShown = () => document.querySelector(".documents__pdf-zoom")?.textContent;

describe("PdfView (T-INV-67, DOC-25)", () => {
  it("draws every page and names the page count", async () => {
    show();
    expect(await pageField()).toHaveValue("1");
    expect(screen.getByRole("toolbar", { name: "PDF" })).toHaveTextContent(`of ${PAGES}`);
    await waitFor(() => expect(document.querySelectorAll(".documents__pdf-sheet")).toHaveLength(5));
  });

  it("Enter in the page field goes to the page; out of range is clamped; Escape gives up", async () => {
    const onPlace = vi.fn();
    show({ onPlace });
    const field = await pageField();
    fireEvent.change(field, { target: { value: "4" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(pages().scrollTop).toBe(topOf(3));
    expect(field).toHaveValue("4");
    // Reported for the tab to save, once scrolling has stopped.
    await waitFor(() => expect(onPlace).toHaveBeenLastCalledWith(3));
    fireEvent.change(field, { target: { value: "99" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(pages().scrollTop).toBe(topOf(PAGES - 1));
    expect(field).toHaveValue(String(PAGES));
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(pages().scrollTop).toBe(topOf(0));
    // Not a number, or given up: the field shows the page again and nothing moves.
    fireEvent.change(field, { target: { value: "x" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field).toHaveValue("1");
    fireEvent.change(field, { target: { value: "3" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue("1");
    expect(pages().scrollTop).toBe(topOf(0));
  });

  it("opens at the tab's saved place, and keeps the place across a zoom", async () => {
    show({ savedAt: 2.5 });
    const field = await pageField();
    await waitFor(() => expect(pages().scrollTop).toBe(topOf(2) + 100));
    expect(field).toHaveValue("3");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(zoomShown()).toBe("125%");
    expect(pages().scrollTop).toBe(topOf(2, 1.25) + 125);
    expect(tabView(PROJECT, "tab-1").pdf).toEqual({ zoom: 1.25, at: 2.5 });
  });

  it("the place kept while Kodare runs wins over the saved one", async () => {
    tabView(PROJECT, "tab-1").pdf = { zoom: 2, at: 1 };
    show({ savedAt: 3 });
    await pageField();
    await waitFor(() => expect(pages().scrollTop).toBe(topOf(1, 2)));
    expect(zoomShown()).toBe("200%");
  });

  it("+ / - / 0 on the focused pages zoom and fit the width; Ctrl+wheel zooms", async () => {
    show();
    await pageField();
    fireEvent.keyDown(pages(), { key: "+" });
    expect(zoomShown()).toBe("125%");
    fireEvent.keyDown(pages(), { key: "-" });
    fireEvent.keyDown(pages(), { key: "-" });
    expect(zoomShown()).toBe("80%");
    expect(screen.getByRole("button", { name: "Fit width" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.keyDown(pages(), { key: "0" });
    expect(screen.getByRole("button", { name: "Fit width" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Ctrl+- is the terminals' font key: not this view's.
    fireEvent.keyDown(pages(), { key: "-", ctrlKey: true });
    expect(zoomShown()).toBe("100%");
    const wheel = new WheelEvent("wheel", { deltaY: 120, ctrlKey: true, cancelable: true });
    act(() => void pages().dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(zoomShown()).toBe("80%");
  });

  it("a password-protected file says so", async () => {
    state.password = true;
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "doc.pdf cannot be shown: it is protected with a password.",
    );
    expect(screen.queryByRole("textbox", { name: "Page" })).toBeNull();
  });
});
