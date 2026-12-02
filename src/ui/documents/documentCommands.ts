// The document-tab commands (T-INV-64, DOC-09, D-197): what Ctrl+S, Ctrl+Alt+S, Ctrl+Shift+S, Ctrl+W, Ctrl+Shift+W,
// Ctrl+PageDown / PageUp and Ctrl+Shift+E do — from the keys while Documents has the focus (DocumentsPanel), or from
// the command palette on the active project's documents (App → bootstrap).
import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import type { DocumentAction } from "../shortcuts";

/**
 * "Save all" (D-066): writes the dirty file tabs of `tabs` one after another (a failed one says so and the rest are
 * still saved); then the first dirty untitled one opens the save dialog, as Ctrl+S on it does.
 */
export async function saveAll(store: DocumentsStoreApi, tabs: readonly D.Doc[]): Promise<void> {
  // The close questions' rules (saveMany, F-M4-A-05).
  const results = await store.getState().saveMany(tabs.map((d) => d.id));
  const untitled = tabs.find((d) => results.get(d.id) === "needsPath");
  if (untitled) await store.getState().save(untitled.id);
}

/**
 * Runs `action` on the active document of `store`. Returns the tab a tab switch went to (the caller moves the focus
 * there), else null. With Settings shown (the right panel's own tab) only Save all, Reopen and the tab switches act:
 * there is no document to save, close or switch the mode of.
 */
export function runDocumentCommand(
  store: DocumentsStoreApi,
  action: DocumentAction,
): string | null {
  const s = store.getState();
  // A question or the save dialog is open: it answers first (the keys would act behind it).
  if (s.pendingClose !== null || s.saveAs !== null || s.backupFailed !== null) return null;
  const active = s.docs.find((d) => d.id === s.activeId) ?? null;
  const doc = active && !D.isSettings(active) ? active : null;
  switch (action) {
    case "saveDocument":
      if (doc) void s.save(doc.id);
      return null;
    case "saveDocumentAs":
      if (doc) s.requestSaveAs(doc.id);
      return null;
    case "saveAllDocuments":
      void saveAll(store, D.fileTabs(s));
      return null;
    case "closeDocument":
      if (doc) void s.requestClose([doc.id]);
      return null;
    case "reopenDocument":
      s.reopenClosed();
      return null;
    case "nextDocument":
    case "previousDocument": {
      const next = D.neighbourOf(s, s.activeId, action === "nextDocument" ? 1 : -1);
      if (!next) return null;
      s.activate(next.id);
      return next.id;
    }
    case "toggleEditMode": {
      const mode = doc ? D.toggledMode(doc) : null;
      if (doc && mode !== null) {
        s.setMode(doc.id, mode);
        s.requestFocus(doc.id);
      }
      return null;
    }
  }
}
