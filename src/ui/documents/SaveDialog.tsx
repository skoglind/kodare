// Save dialog for untitled documents (REQ-DOC-15, AC-M3-43) and a file tab's "Save as…" (T-INV-65, DOC-16): the
// project's folders (lazily listed, preselected on the Explorer's folder or the file's own, keyboard-navigable), a
// file-name field that has focus (a file's name filled in, its stem selected), create-only saving — an existing name
// shows an error and nothing is overwritten.
import { useEffect, useRef, useState, type KeyboardEvent, useId } from "react";
import { reasonAbout, toIpcError } from "../../ipc/errors";
import type { DirEntry } from "../../ipc/types";
import { ancestorsOf, displayName, nameProblem, parentOf } from "../../state/explorer";
import type { SaveAsResult } from "../../state/documentsStore";
import { exactPath, shownPath } from "../../state/wirePath";
import { Dialog } from "../Dialog";
import type { DocumentsServices } from "./DocumentsHost";

export interface SaveDialogProps {
  projectId: string;
  /** The document's current title ("Untitled-1", "notes.md"). */
  title: string;
  /** "Save as…" of a file tab: the title says so. */
  saveAs?: boolean;
  /** The name filled in (its stem selected). */
  initialName?: string;
  /** The folder selected first (absent: the Explorer's). */
  initialFolder?: string;
  services: DocumentsServices;
  onSave(path: string): Promise<SaveAsResult>;
  onCancel(): void;
}

interface FolderRow {
  path: string;
  name: string;
  depth: number;
}

export function SaveDialog({
  projectId,
  title,
  saveAs = false,
  initialName,
  initialFolder,
  services,
  onSave,
  onCancel,
}: SaveDialogProps) {
  const [startFolder] = useState(() => initialFolder ?? services.explorerFolder(projectId));
  const [folder, setFolder] = useState(startFolder);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(["", ...ancestorsOf(`${startFolder}/x`)]),
  );
  const [children, setChildren] = useState<Map<string, DirEntry[]>>(() => new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const requested = useRef(new Set<string>());

  useEffect(() => {
    const input = nameRef.current;
    if (!input) return;
    input.focus();
    // A name filled in: its stem is selected, so typing renames and keeps the extension.
    if (initialName) {
      const dot = initialName.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : initialName.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // List every expanded folder not listed yet; a preselected folder that is gone falls back to the root
  // (F-T-M3-07-16).
  useEffect(() => {
    for (const dir of expanded) {
      if (requested.current.has(dir)) continue;
      requested.current.add(dir);
      services.ipc.fsListDir(projectId, dir, false).then(
        (listing) =>
          setChildren((c) =>
            new Map(c).set(
              dir,
              listing.entries.filter((e) => e.kind === "dir" && !e.outsideRoot && !e.broken),
            ),
          ),
        (e: unknown) => {
          const err = toIpcError(e);
          if (dir === "") setError(`Could not list the folders: ${err.message}`);
          // A folder gone meanwhile just falls back; anything else is said (T-M4-07).
          else if (err.kind !== "NotFound" && err.kind !== "NotADirectory")
            setError(
              `Could not list ${shownPath(dir)}: ${reasonAbout(err.message, exactPath(dir))}`,
            );
          setFolder((f) => (f === dir || f.startsWith(`${dir}/`) ? "" : f));
        },
      );
    }
  }, [expanded, projectId, services]);

  const rows: FolderRow[] = [{ path: "", name: "Project folder", depth: 0 }];
  const add = (dir: string, depth: number) => {
    for (const e of children.get(dir) ?? []) {
      rows.push({ path: e.path, name: displayName(e.name), depth });
      if (expanded.has(e.path)) add(e.path, depth + 1);
    }
  };
  add("", 1);

  const setOpen = (path: string, open: boolean) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (open) next.add(path);
      else if (path !== "") next.delete(path);
      return next;
    });

  // Folder tree keyboard: Up/Down/Home/End select, Right expands, Left collapses or goes up (F-T-M3-07-08).
  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = Math.max(
      0,
      rows.findIndex((r) => r.path === folder),
    );
    const select = (r: FolderRow | undefined) => r && setFolder(r.path);
    if (e.key === "ArrowDown") select(rows[i + 1]);
    else if (e.key === "ArrowUp") select(rows[i - 1]);
    else if (e.key === "Home") select(rows[0]);
    else if (e.key === "End") select(rows[rows.length - 1]);
    else if (e.key === "ArrowRight") setOpen(folder, true);
    else if (e.key === "ArrowLeft") {
      if (folder !== "" && expanded.has(folder)) setOpen(folder, false);
      else if (folder !== "") setFolder(parentOf(folder));
    } else return;
    e.preventDefault();
  };

  const submit = async () => {
    const name = nameRef.current?.value ?? "";
    const problem = nameProblem(name);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const result = await onSave(folder === "" ? name : `${folder}/${name}`);
    setBusy(false);
    if (result === "exists") setError(`A file named ${name} already exists in this folder.`);
    else if (result === "openDirty") {
      setError(`${name} is open with unsaved changes; save or close that tab first.`);
    } else if (typeof result === "object") setError(`Could not save ${name}: ${result.failed}`);
  };

  const rowId = (path: string) =>
    `save-folder-${projectId}-${rows.findIndex((r) => r.path === path)}`;

  const titleId = useId(); // unique per dialog (F-M3-Q-09)
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={onCancel} className="dialog--save">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <p id={titleId} className="dialog__title">
          {saveAs ? `Save ${title} as` : `Save ${title}`}
        </p>
        <div
          className="save__folders"
          role="tree"
          aria-label="Folder"
          tabIndex={0}
          aria-activedescendant={rowId(folder)}
          onKeyDown={onTreeKey}
        >
          {rows.map((r, i) => (
            <div
              key={r.path || "\0root"}
              id={`save-folder-${projectId}-${i}`}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-selected={folder === r.path}
              aria-expanded={r.path === "" ? true : expanded.has(r.path)}
              className={`save__folder${folder === r.path ? " save__folder--selected" : ""}`}
              data-path={r.path}
              style={{ paddingLeft: 8 + r.depth * 12 }}
              onClick={() => {
                if (folder === r.path) setOpen(r.path, !expanded.has(r.path));
                else {
                  setFolder(r.path);
                  setOpen(r.path, true);
                }
              }}
            >
              {r.name}
            </div>
          ))}
        </div>
        <label className="save__name">
          File name
          <input
            ref={nameRef}
            defaultValue={initialName}
            aria-invalid={error !== null}
            onChange={() => setError(null)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        {error && (
          <p className="save__error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog__buttons">
          <button type="submit" disabled={busy}>
            Save
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
