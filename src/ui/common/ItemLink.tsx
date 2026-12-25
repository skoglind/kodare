import { useSyncExternalStore } from "react";
import { namedParts } from "../../text/itemRefs";
import { visible } from "../../text/visible";

/** How a view opens the tasks, decisions and commits it names. */
export interface ItemLinks {
  /** False: shown as text. */
  can(name: string): boolean;
  title(name: string): string | null;
  open(name: string): void;
  subscribe(changed: () => void): () => void;
}

/** The name and its title, or the bare name in running text (`short`). */
export function ItemLink({
  name,
  items,
  short = false,
}: {
  name: string;
  items?: ItemLinks;
  short?: boolean;
}) {
  const title = useSyncExternalStore(items?.subscribe ?? NEVER, () => items?.title(name) ?? null);
  const full = title ? `${visible(name)} · ${visible(title)}` : visible(name);
  if (!items?.can(name)) return <span className="item-link__text">{visible(name)}</span>;
  return (
    <button
      type="button"
      className="item-link"
      title={`Open ${full}`}
      onClick={() => items.open(name)}
    >
      {short ? visible(name) : full}
    </button>
  );
}

const NEVER = () => () => undefined;

/** Plain text with what it names as links. */
export function LinkedText({ text, items }: { text: string; items?: ItemLinks }) {
  return (
    <>
      {namedParts(text).map((p, i) =>
        p.kind === "text" || !items?.can(p.text) ? (
          visible(p.text)
        ) : (
          <ItemLink key={i} name={p.text} items={items} short />
        ),
      )}
    </>
  );
}
