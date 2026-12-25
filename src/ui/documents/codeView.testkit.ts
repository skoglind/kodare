import { EditorView } from "@codemirror/view";
import { vi } from "vitest";
import type { CodeViewProps, EditorCache } from "./CodeView";

export const codeViewProps = (cache: EditorCache = new Map()): CodeViewProps => ({
  docId: "d1",
  name: "a.ts",
  text: "const a = 1;\n",
  editable: true,
  lineNumbers: true,
  scrollTop: 0,
  goto: null,
  focus: false,
  cache,
  onChange: vi.fn(),
  onScroll: vi.fn(),
  onGotoDone: vi.fn(),
  onFocusDone: vi.fn(),
});

export const viewIn = (container: HTMLElement): EditorView =>
  EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
