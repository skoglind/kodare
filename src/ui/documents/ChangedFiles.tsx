// The changed files of a commit, a pull request or the work tree, each with its change below it on request.
import { useId, useState, type ReactNode } from "react";
import { Button } from "../common/Button";
import { useRovingRows } from "../common/useRovingRows";
import { FILE_CODES } from "./viewTexts";

/** "Show all changes" is offered up to this many files: each is a read. */
const SHOW_ALL_LIMIT = 50;

export interface ChangedFileRow {
  key: string;
  /** Git's letter. */
  code: string;
  /** For a letter that says too little. */
  what?: string;
  name: string;
  /** After the name. */
  meta?: ReactNode;
  links?: readonly { text: string; label: string; title: string; open(): void }[];
  change(): ReactNode;
}

export function ChangedFiles({
  title,
  meta,
  files,
  notes,
  openUpTo = 0,
  end,
}: {
  title: string;
  meta?: ReactNode;
  files: readonly ChangedFileRow[];
  /** Between the heading and the list. */
  notes?: ReactNode;
  /** So many files show their changes at once. */
  openUpTo?: number;
  end?: ReactNode;
}) {
  const ids = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(files.length <= openUpTo ? files.map((f) => f.key) : []),
  );
  const roving = useRovingRows(files.length);
  const all = files.every((f) => open.has(f.key));
  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <section className="pr__section" aria-labelledby={`${ids}-files`}>
      <div className="commit-doc__files-head">
        <h3 id={`${ids}-files`}>{title}</h3>
        {meta}
        {files.length > 1 && files.length <= SHOW_ALL_LIMIT && (
          <Button onClick={() => setOpen(new Set(all ? [] : files.map((f) => f.key)))}>
            {all ? "Hide all changes" : "Show all changes"}
          </Button>
        )}
      </div>
      {notes}
      {files.length > 0 && (
        <ul className="commit-doc__files" aria-label="Changed files">
          {files.map((f, i) => {
            const what = f.what ?? FILE_CODES[f.code] ?? f.code;
            const isOpen = open.has(f.key);
            const changeId = `${ids}-change-${i}`;
            return (
              <li key={f.key} className="commit-doc__file">
                <div className="commit-doc__file-row">
                  <button
                    type="button"
                    className="commit-doc__toggle"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? changeId : undefined}
                    title={`${isOpen ? "Hide" : "Show"} the change in ${f.name}`}
                    {...roving.row(i)}
                    onClick={() => toggle(f.key)}
                  >
                    <span className="commit-doc__code" title={what} aria-label={what}>
                      {f.code}
                    </span>
                    <span className="commit-doc__name">{f.name}</span>
                  </button>
                  {f.meta}
                  {f.links?.map((l) => (
                    <button
                      key={l.text}
                      type="button"
                      className="github__link"
                      aria-label={l.label}
                      {...roving.side(i)}
                      title={l.title}
                      onClick={l.open}
                    >
                      {l.text}
                    </button>
                  ))}
                </div>
                {isOpen && (
                  <div id={changeId} className="commit-doc__change">
                    {f.change()}
                  </div>
                )}
              </li>
            );
          })}
          {end}
        </ul>
      )}
    </section>
  );
}
