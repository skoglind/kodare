import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import type { DocumentAction } from "../../state/shortcuts";

/**
 * A failed save says so and the rest are still saved; then the first dirty untitled tab opens the
 * save dialog.
 */
export async function saveAll(store: DocumentsStoreApi, tabs: readonly D.Doc[]): Promise<void> {
  const results = await store.getState().saveMany(tabs.map((d) => d.id));
  const untitled = tabs.find((d) => results.get(d.id) === "needsPath");
  if (untitled) await store.getState().save(untitled.id);
}

/**
 * Returns the tab a tab switch went to (the caller moves the focus there), else null. With Settings
 * shown only Save all and the tab switches act.
 */
export function runDocumentCommand(
  store: DocumentsStoreApi,
  action: DocumentAction,
): string | null {
  const s = store.getState();
  // A question or the save dialog is open: the keys would act behind it.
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
