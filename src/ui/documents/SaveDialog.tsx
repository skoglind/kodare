// Create-only: an existing name shows an error and nothing is overwritten.
import { Twisty } from "../common/Twisty";
import { useEffect, useRef, useState, type KeyboardEvent, useId } from "react";
import { Button } from "../common/Button";
import { reasonAbout, toIpcError } from "../../ipc/errors";
import type { DirEntry } from "../../ipc/types";
import { ancestorsOf, displayName, nameProblem } from "../../state/explorer";
import type { SaveAsResult } from "../../state/documentsStore";
import { exactPath, shownPath } from "../../state/wirePath";
import { DialogCard } from "../common/DialogCard";
import { treeStep } from "../common/treeKeys";
import { rowsOfPage } from "../common/useRowWindow";
import type { DocumentsServices } from "./DocumentsHost";

interface SaveDialogProps {
  projectId: string;
  title: string;
  saveAs?: boolean;
  initialName?: string;
  /** Absent: the Explorer's. */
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
    if (initialName) {
      const dot = initialName.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : initialName.length);
    }
    // Once on open: later changes of `initialName` must not take the user's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A preselected folder that is gone falls back to the root.
  useEffect(() => {
    for (const dir of expanded) {
      if (requested.current.has(dir)) continue;
      requested.current.add(dir);
      services.ipc.fsListDir(projectId, dir).then(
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

  const chosenAt = Math.max(
    0,
    rows.findIndex((r) => r.path === folder),
  );
  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const all = rows.map((r) => ({
      depth: r.depth,
      expandable: true,
      expanded: expanded.has(r.path),
      staysOpen: r.path === "",
    }));
    const step = treeStep(all, chosenAt, e.key, rowsOfPage(e.currentTarget));
    if (!step) return;
    if (step.kind === "select") setFolder(rows[step.at]!.path);
    else setOpen(folder, step.kind === "expand");
    e.preventDefault();
  };
  const folders = useRef<HTMLDivElement>(null);
  useEffect(() => {
    folders.current?.querySelector("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
  }, [chosenAt]);

  const submit = async () => {
    const name = nameRef.current?.value ?? "";
    const problem = nameProblem(name);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const result = await onSave(folder === "" ? name : `${folder}/${name}`).finally(() =>
      setBusy(false),
    );
    if (result === "exists") setError(`A file named ${name} already exists in this folder.`);
    else if (result === "openDirty") {
      setError(`${name} is open with unsaved changes; save or close that tab first.`);
    } else if (typeof result === "object") setError(`Could not save ${name}: ${result.failed}`);
  };

  const rowId = (at: number) => `save-folder-${projectId}-${at}`;

  const formId = useId();
  return (
    <DialogCard
      modal
      role="dialog"
      title={saveAs ? `Save ${title} as` : `Save ${title}`}
      onEscape={onCancel}
      className="dialog--save"
      error={error}
      actions={
        <>
          <Button kind="primary" type="submit" form={formId} busy={busy}>
            Save
          </Button>
          <Button onClick={onCancel}>Cancel</Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <div
          ref={folders}
          className="save__folders"
          role="tree"
          aria-label="Folder"
          tabIndex={0}
          aria-activedescendant={rowId(chosenAt)}
          onKeyDown={onTreeKey}
        >
          {rows.map((r, i) => (
            <div
              key={r.path || "\0root"}
              id={rowId(i)}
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
              <Twisty open={r.path === "" ? null : expanded.has(r.path)} />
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
      </form>
    </DialogCard>
  );
}
