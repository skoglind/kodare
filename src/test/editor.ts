import { EditorView } from "@codemirror/view";
import { screen } from "@testing-library/react";

export const editorOf = (title: string): HTMLElement =>
  screen.getByRole("textbox", { name: `Contents of ${title}` });

const viewOf = (el: HTMLElement): EditorView => {
  const view = EditorView.findFromDOM(el);
  if (!view) throw new Error("no CodeMirror view");
  return view;
};

export const textOf = (title: string): string => viewOf(editorOf(title)).state.sliceDoc();

export function typeText(title: string, text: string): void {
  const view = viewOf(editorOf(title));
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

export const isReadOnly = (title: string): boolean => viewOf(editorOf(title)).state.readOnly;
