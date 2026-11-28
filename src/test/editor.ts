// Test helpers for CodeMirror documents (T-M3-08): find a document's editor, read and replace its text.
import { EditorView } from "@codemirror/view";
import { screen } from "@testing-library/react";

/** The editable surface of document `title`. */
export const editorOf = (title: string): HTMLElement =>
  screen.getByRole("textbox", { name: `Contents of ${title}` });

const viewOf = (el: HTMLElement): EditorView => {
  const view = EditorView.findFromDOM(el);
  if (!view) throw new Error("no CodeMirror view");
  return view;
};

/** The text shown, with the document's own line separator. */
export const textOf = (title: string): string => viewOf(editorOf(title)).state.sliceDoc();

/** Replaces the whole text, as typing would. */
export function typeText(title: string, text: string): void {
  const view = viewOf(editorOf(title));
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

export const isReadOnly = (title: string): boolean => viewOf(editorOf(title)).state.readOnly;
