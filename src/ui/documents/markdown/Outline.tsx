import { useId, useState, type ReactNode } from "react";
import { Button } from "../../common/Button";

interface OutlineEntry {
  level: number;
  text: string;
}

interface Branch {
  index: number;
  entry: OutlineEntry;
  children: Branch[];
}

/** A document that skips a level (`#` then `###`) nests one step, not two. */
function outlineTree(entries: readonly OutlineEntry[]): Branch[] {
  const roots: Branch[] = [];
  const stack: Branch[] = [];
  entries.forEach((entry, index) => {
    const branch = { index, entry, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.entry.level >= entry.level) stack.pop();
    (stack.length > 0 ? stack[stack.length - 1]!.children : roots).push(branch);
    stack.push(branch);
  });
  return roots;
}

/** `jump(index)` shows heading `index` (in document order). */
export function useOutline(
  entries: readonly OutlineEntry[],
  jump: (index: number) => void,
): { toggle: ReactNode; nav: ReactNode } {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (entries.length === 0) return { toggle: null, nav: null };
  const list = (branches: Branch[]): ReactNode => (
    <ul>
      {branches.map((b) => (
        <li key={b.index}>
          <button type="button" className="md-preview__heading-link" onClick={() => jump(b.index)}>
            {b.entry.text}
          </button>
          {b.children.length > 0 && list(b.children)}
        </li>
      ))}
    </ul>
  );
  return {
    toggle: (
      <Button
        kind="quiet"
        className="md-preview__outline-toggle"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        Outline
      </Button>
    ),
    nav: open ? (
      <nav id={id} className="md-preview__outline" aria-label="Outline">
        {list(outlineTree(entries))}
      </nav>
    ) : null,
  };
}
