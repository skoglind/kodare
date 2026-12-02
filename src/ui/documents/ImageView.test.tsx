// The image view on its own (T-INV-67, DOC-24; T-INV-68, DOC-26): size, zoom by the bar, the keys and Ctrl+wheel,
// the zoom kept per tab, a read error, the blob URL revoked; and an SVG in the Documents panel, as an image or text
// (split from DocumentsPanel.test.tsx, T-INV-68, DOC-26).
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { IpcError } from "../../ipc/types";
import { ImageView, type ImageViewProps } from "./ImageView";
import { forgetViews, tabView } from "./viewState";
import { editor, setup, text, type } from "./documentsPanel.testkit";

const PROJECT = "img-test";

function show(props: Partial<ImageViewProps> = {}) {
  const readBytes = vi.fn(async () => new ArrayBuffer(8));
  const all: ImageViewProps = {
    projectId: PROJECT,
    tabKey: "tab-1",
    path: "pics/logo.png",
    title: "logo.png",
    mime: "image/png",
    fileSize: "12 KB",
    version: 1,
    readBytes,
    ...props,
  };
  return { ...render(<ImageView {...all} />), readBytes: all.readBytes, props: all };
}

/** The image once its blob URL is set, decoded at `width` × `height` (jsdom decodes nothing). */
async function decoded(width: number, height: number): Promise<HTMLImageElement> {
  const img = (await screen.findByRole("img", { name: "logo.png" })) as HTMLImageElement;
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
  fireEvent.load(img);
  return img;
}

const zoomShown = () => document.querySelector(".documents__image-zoom")?.textContent;
const area = () => screen.getByRole("region", { name: "Image of logo.png" });

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:kodare/img");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => forgetViews(PROJECT));

describe("ImageView (T-INV-67, DOC-24)", () => {
  it("reads the bytes, then names the pixel and file size; the area takes the focus", async () => {
    const { readBytes } = show();
    expect(readBytes).toHaveBeenCalledWith(PROJECT, "pics/logo.png");
    await decoded(640, 480);
    expect(document.querySelector(".documents__image-size")?.textContent).toBe(
      "640 × 480 px · 12 KB",
    );
    expect(area()).toHaveAttribute("tabindex", "0");
    // Without a laid-out panel (jsdom) Fit is 100 %.
    expect(zoomShown()).toBe("100%");
    expect(screen.getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "true");
  });

  it("− / + / 100% / Fit change the drawn size; the zoom is kept for the tab", async () => {
    const { unmount } = show();
    const img = await decoded(200, 100);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(zoomShown()).toBe("125%");
    expect(img.style.width).toBe("250px");
    expect(img.style.height).toBe("125px");
    expect(screen.getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(zoomShown()).toBe("80%");
    expect(tabView(PROJECT, "tab-1").imageZoom).toBe(0.8);
    // Kept while Kodare runs: the tab shown again starts at 80 %.
    unmount();
    show();
    await decoded(200, 100);
    expect(zoomShown()).toBe("80%");
    fireEvent.click(screen.getByRole("button", { name: "100%" }));
    expect(screen.getByRole("button", { name: "100%" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    expect(tabView(PROJECT, "tab-1").imageZoom).toBeUndefined();
  });

  it("+ / - / 0 on the focused area zoom and fit; Ctrl+wheel zooms; a large icon is drawn in square pixels", async () => {
    show();
    const img = await decoded(16, 16);
    fireEvent.keyDown(area(), { key: "+" });
    fireEvent.keyDown(area(), { key: "+" });
    fireEvent.keyDown(area(), { key: "+" });
    fireEvent.keyDown(area(), { key: "+" });
    expect(zoomShown()).toBe("244%");
    expect(img).toHaveClass("documents__image-pixels");
    fireEvent.keyDown(area(), { key: "-" });
    expect(zoomShown()).toBe("195%");
    expect(img).not.toHaveClass("documents__image-pixels");
    // Ctrl+= is the terminals' font key, not this view's.
    fireEvent.keyDown(area(), { key: "=", ctrlKey: true });
    expect(zoomShown()).toBe("195%");
    fireEvent.keyDown(area(), { key: "0" });
    expect(zoomShown()).toBe("100%");
    const wheel = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true });
    act(() => void area().dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(zoomShown()).toBe("125%");
    // A plain wheel scrolls.
    const plain = new WheelEvent("wheel", { deltaY: 100, cancelable: true });
    act(() => void area().dispatchEvent(plain));
    expect(plain.defaultPrevented).toBe(false);
    expect(zoomShown()).toBe("125%");
  });

  it("an image without a size of its own is drawn to the panel's width and cannot be zoomed", async () => {
    show({ title: "logo.png" });
    const img = await decoded(0, 0);
    expect(img).toHaveClass("documents__image-unsized");
    expect(zoomShown()).toBe("—");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    expect(document.querySelector(".documents__image-size")?.textContent).toBe("12 KB");
  });

  it("a read error is shown; the blob URL is revoked when the view goes; a new version reads again", async () => {
    const failing = vi.fn(async () => {
      throw new IpcError("NotFound", "logo.png does not exist");
    });
    const { unmount } = show({ readBytes: failing });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not show the image: logo.png does not exist",
    );
    unmount();
    const { rerender, props, readBytes } = show();
    await screen.findByRole("img", { name: "logo.png" });
    rerender(<ImageView {...props} version={2} />);
    await waitFor(() => expect(readBytes).toHaveBeenCalledTimes(2));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:kodare/img");
  });

  it("puts the document's mode buttons first in its bar", async () => {
    show({ modes: <button type="button">Edit</button> });
    const bar = document.querySelector(".documents__bar")!;
    expect(bar.firstElementChild).toHaveTextContent("Edit");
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
