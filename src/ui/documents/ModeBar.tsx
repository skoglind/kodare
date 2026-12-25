import { Button } from "../common/Button";
import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import { ENCODING_NAMES } from "./viewTexts";
import { LOADING_TEXT } from "../../text/loading";

export function modesOf(doc: Pick<D.Doc, "kind" | "title">): { mode: D.DocMode; label: string }[] {
  return D.modesOfDoc(doc).map((mode) => ({ mode, label: MODE_LABELS[mode] ?? mode }));
}

const MODE_LABELS: Record<string, string> = {
  preview: "Preview",
  edit: "Edit",
  view: "View",
  table: "Table",
  settings: "Settings",
  image: "Image",
  tree: "Tree",
  rendered: "Rendered",
  diff: "Diff",
};

export function ModeBar({
  doc,
  store,
  editable,
  decision,
}: {
  doc: D.Doc;
  store: DocumentsStoreApi;
  editable: boolean;
  decision?: string;
}) {
  const modes = modesOf(doc);
  const mode = modes.some((m) => m.mode === doc.mode) ? doc.mode : modes[0]!.mode;
  const dirty = D.isDirty(doc);
  const content = doc.load.status === "loaded" ? doc.load.content : null;
  const kind = content?.kind ?? null;
  const encoding = content?.kind === "text" ? content.encoding : undefined;
  const reason = (m: D.DocMode) =>
    m === "edit" && !editable
      ? kind === "image"
        ? undefined
        : kind === "text"
          ? decision !== undefined
            ? "Read-only: answer in the decision view"
            : encoding !== undefined
              ? `Read-only: ${ENCODING_NAMES[encoding]}`
              : "Too large to edit (over 5 MB)"
          : kind === null
            ? LOADING_TEXT
            : "Not shown as text"
      : m === "image" && dirty
        ? "Save or discard the changes first"
        : undefined;
  if (modes.length < 2) return null;
  return (
    <div className="documents__modes" role="group" aria-label="Mode">
      {modes.map(({ mode: m, label }) => (
        <Button
          kind="quiet"
          key={m}
          aria-pressed={mode === m}
          // Not `disabled`: the keyboard reaches it, and hears why.
          aria-disabled={reason(m) !== undefined || undefined}
          title={reason(m)}
          onClick={() => store.getState().setMode(doc.id, m)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
