import { useAgent } from "../state/agents";
import { ariaKeys } from "../state/shortcuts";
import { useEffect, useId, useRef } from "react";
import { Button } from "./common/Button";
import logoUrl from "../../assets/brand/kodare-paths.svg";
import type { RecentFolder } from "../state/recentFolders";
import { ExternalLink, ISSUES_URL, MANUAL_URL } from "./ExternalLink";

interface StartScreenProps {
  openKeys: string;
  onOpenFolder(): void;
  recent: readonly RecentFolder[];
  onOpenRecent(root: string): void;
  onForgetRecent(root: string): void;
  onShown?(): void;
  openUrl(url: string): Promise<void>;
  onSettings?(): void;
  settingsKeys?: string;
  onGuide?(): void;
}

export function StartScreen(p: StartScreenProps) {
  const agent = useAgent(null).name;
  const titleId = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { onShown } = p;
  useEffect(() => {
    onShown?.();
  }, [onShown]);

  /** The focus stays in the list: the next row, else the previous one, else Open folder. */
  const forget = (root: string, row: HTMLElement | null) => {
    const next = row?.nextElementSibling ?? row?.previousElementSibling ?? null;
    const rootOfNext = next instanceof HTMLElement ? next.dataset.recentRoot : undefined;
    p.onForgetRecent(root);
    setTimeout(() => {
      const target =
        rootOfNext !== undefined
          ? list.current?.querySelector<HTMLElement>(
              `[data-recent-root="${CSS.escape(rootOfNext)}"] button`,
            )
          : null;
      (target ?? openButton.current)?.focus();
    }, 0);
  };

  return (
    <div className="empty">
      <img className="empty__logo" src={logoUrl} alt="" width={48} height={48} />
      <Button
        kind="primary"
        ref={openButton}
        aria-keyshortcuts={ariaKeys(p.openKeys)}
        onClick={p.onOpenFolder}
      >
        Open folder
      </Button>
      {p.openKeys && <p className="empty__hint">{p.openKeys}</p>}
      {p.recent.length === 0 && (
        <p className="empty__text">Open a project&apos;s folder to work in it with {agent}.</p>
      )}
      {p.recent.length > 0 && (
        <section className="recent" aria-labelledby={titleId}>
          <h2 id={titleId} className="recent__title">
            Recent folders
          </h2>
          <ul ref={list} className="recent__list">
            {p.recent.map((f, i) => {
              const missing = f.exists === false;
              const missingId = `${titleId}-missing-${i}`;
              return (
                <li key={f.root} className="recent__item" data-recent-root={f.root}>
                  {missing ? (
                    <span className="recent__folder recent__folder--missing" title={f.root}>
                      <span className="recent__name">{f.name}</span>
                      <span className="recent__path">{f.parent}</span>
                      <span id={missingId} className="recent__missing">
                        Not found
                      </span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="recent__folder"
                      title={f.root}
                      onClick={() => p.onOpenRecent(f.root)}
                    >
                      <span className="recent__name">{f.name}</span>
                      <span className="recent__path">{f.parent}</span>
                    </button>
                  )}
                  <Button
                    kind="icon"
                    aria-label={`Remove ${f.name} (${f.parent}) from the list`}
                    aria-describedby={missing ? missingId : undefined}
                    title="Remove from the list"
                    onClick={(e) => forget(f.root, e.currentTarget.closest("li"))}
                  >
                    ×
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <p className="empty__links">
        {p.onSettings && (
          <button
            type="button"
            className="empty__link"
            data-start-settings=""
            title={p.settingsKeys ? `Settings (${p.settingsKeys})` : "Settings"}
            aria-keyshortcuts={ariaKeys(p.settingsKeys)}
            onClick={p.onSettings}
          >
            Settings
          </button>
        )}
        {p.onGuide && (
          <button type="button" className="empty__link" onClick={p.onGuide}>
            Guide
          </button>
        )}
        <ExternalLink href={MANUAL_URL} openUrl={p.openUrl}>
          Manual
        </ExternalLink>
        <ExternalLink href={ISSUES_URL} openUrl={p.openUrl}>
          Report a problem
        </ExternalLink>
      </p>
    </div>
  );
}
