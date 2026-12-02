// The start screen: what the window shows with no folder open (AC-M1-12) — Open folder, the recent folders that are not
// open (T-INV-57, UX-03; a missing one says so and can be removed from the list), Settings (the global ones, T-INV-76,
// SET-06) and links to the manual and the issue tracker (UX-04).
import { useEffect, useId, useRef } from "react";
import logoUrl from "../../assets/brand/kodare-paths.svg";
import type { RecentFolder } from "../state/recentFolders";
import { ExternalLink, ISSUES_URL, MANUAL_URL } from "./ExternalLink";

export interface StartScreenProps {
  /** The keys of "Open folder" in force (empty when unbound). */
  openKeys: string;
  onOpenFolder(): void;
  /** Recent folders not open now, newest first. */
  recent: readonly RecentFolder[];
  onOpenRecent(root: string): void;
  onForgetRecent(root: string): void;
  /** Asks the backend again which recent folders exist (when the screen is shown). */
  onShown?(): void;
  /** Opens a web page in the system browser; without it the addresses are text. */
  openUrl?(url: string): Promise<void>;
  /** Shows the global settings (SET-06); without it there is no Settings button. */
  onSettings?(): void;
  /** The keys of Settings in force (empty when unbound). */
  settingsKeys?: string;
  /** Runs the setup guide (TASK-000087); without it there is no "Set up Kodare" link. */
  onGuide?(): void;
}

export function StartScreen(p: StartScreenProps) {
  const titleId = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { onShown } = p;
  useEffect(() => {
    onShown?.();
  }, [onShown]);

  /** After a row is removed the focus stays in the list: on the next row, else the previous one, else Open folder. */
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
      <p className="empty__text">No folder is open.</p>
      <button
        ref={openButton}
        type="button"
        className="empty__open"
        aria-keyshortcuts={p.openKeys ? p.openKeys.replace(/\bCtrl\b/g, "Control") : undefined}
        onClick={p.onOpenFolder}
      >
        Open folder
      </button>
      {p.openKeys && <p className="empty__hint">{p.openKeys}</p>}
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
                  <button
                    type="button"
                    className="recent__remove"
                    aria-label={`Remove ${f.name} (${f.parent}) from the list`}
                    aria-describedby={missing ? missingId : undefined}
                    title="Remove from the list"
                    onClick={(e) => forget(f.root, e.currentTarget.closest("li"))}
                  >
                    ×
                  </button>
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
            aria-keyshortcuts={
              p.settingsKeys ? p.settingsKeys.replace(/\bCtrl\b/g, "Control") : undefined
            }
            onClick={p.onSettings}
          >
            Settings
          </button>
        )}
        {p.onGuide && (
          <button type="button" className="empty__link" onClick={p.onGuide}>
            Set up Kodare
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
