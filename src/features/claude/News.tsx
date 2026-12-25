// News from Anthropic, a folded part of the Claude widget. Off (`claude.news`) it is not there, and
// its source is not asked. Opening it marks what it shows as seen; the marks stay until it is folded.
import { Twisty } from "../../ui/common/Twisty";
import { useEffect, useId, useState } from "react";
import { useStore } from "zustand";
import type { NewsView } from "../../ipc/types";
import { isFlag } from "../../state/keptView";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import { viewOf, type Source } from "../../state/sources";
import { stampText } from "../../text/stamp";
import { visible } from "../../text/visible";
import { useNow } from "../../ui/common/age";
import { useKept } from "../../ui/useKept";
import { StaleNote } from "../../widgets/StaleNote";
import { useRovingRows } from "../../ui/common/useRovingRows";
import { ErrorLine, Loading } from "../../ui/common/loadStates";

export interface NewsServices {
  /** Shared by all projects. */
  source: Source<NewsView>;
  global: GlobalSettingsStore;
  /** Everything read so far has been seen. */
  seen(): Promise<void>;
  /** In the browser; says itself when it fails. */
  openUrl(url: string): void;
}

export function News({ projectId, services }: { projectId: string; services: NewsServices }) {
  const on = useStore(services.global, (s) => s.settings?.claude.news ?? false);
  return on ? <NewsPart projectId={projectId} services={services} /> : null;
}

const NONE: ReadonlySet<string> = new Set();

const Unread = () => (
  <span className="claude__unread" role="img" aria-label="Unread">
    ●
  </span>
);

function NewsPart({ projectId, services }: { projectId: string; services: NewsServices }) {
  const { source, seen } = services;
  const listId = useId();
  const [open, setOpen] = useKept(projectId, "claude.news", isFlag, false);
  /** Unread when they were first shown since the list was opened. */
  const [fresh, setFresh] = useState(NONE);
  const view = viewOf(useStore(source.store));
  useEffect(() => source.show(), [source]);
  const items = view.kind === "data" ? view.data.items : [];
  const unread = items
    .filter((i) => i.unread)
    .map((i) => i.url)
    .join("\n");
  useEffect(() => {
    if (!open || unread === "") return;
    setFresh((was) => new Set([...was, ...unread.split("\n")]));
    seen().then(
      () => source.trigger(),
      () => undefined,
    );
  }, [open, unread, seen, source]);
  return (
    <section className="claude__news" aria-label="News">
      <h4 className="claude__news-heading">
        <button
          type="button"
          className="claude__news-fold"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => {
            setOpen(!open);
            setFresh(NONE);
          }}
        >
          <Twisty open={open} />
          News {!open && unread !== "" && <Unread />}
        </button>
      </h4>
      {open && (
        <div id={listId}>
          {view.kind === "loading" && <Loading className="widget__note" />}
          {view.kind === "error" && (
            <ErrorLine className="widget__note">{visible(view.message)}</ErrorLine>
          )}
          {view.kind === "data" && (
            <NewsList view={view.data} fresh={fresh} openUrl={services.openUrl} />
          )}
        </div>
      )}
    </section>
  );
}

function NewsList({
  view: { items, failed },
  fresh,
  openUrl,
}: {
  view: NewsView;
  fresh: ReadonlySet<string>;
  openUrl(url: string): void;
}) {
  const roving = useRovingRows(items.length);
  const now = useNow(failed !== null);
  return (
    <>
      {failed &&
        (failed.readMs === null ? (
          <p className="widget__note widget__note--stale" role="status">
            {visible(failed.reason)}
          </p>
        ) : (
          <StaleNote error={failed.reason} ageMs={now - failed.readMs} />
        ))}
      {items.length === 0 && !failed && <p className="widget__note">No news</p>}
      {items.length > 0 && (
        <ul className="claude__news-list">
          {items.map((item, i) => (
            <li key={item.url}>
              <a
                href={item.url}
                className="claude__news-link"
                {...roving.row(i)}
                onClick={(e) => {
                  e.preventDefault();
                  openUrl(item.url);
                }}
              >
                {fresh.has(item.url) && <Unread />} {visible(item.title)}
              </a>
              {item.dateMs !== null && (
                <span className="claude__news-date">{stampText(item.dateMs).slice(0, 10)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
