import { useState, type ReactNode } from "react";
import { toIpcError } from "../../ipc/errors";
import { ConfirmCard } from "../common/DialogCard";
import { visible } from "../../text/visible";

export function openExternal(
  openUrl: (url: string) => Promise<void>,
  notify: ((text: string) => void) | undefined,
  url: string,
): void {
  openUrl(url).catch((e: unknown) => notify?.(`Could not open the link: ${toIpcError(e).message}`));
}

/**
 * `ask` is undefined when nothing can open links; `dialog` is the card to render while a link
 * waits.
 */
export function useLinkQuestion(
  openUrl: ((url: string) => Promise<void>) | undefined,
  notify: ((text: string) => void) | undefined,
  title: string,
  sentence: (url: ReactNode) => ReactNode,
  answered?: () => void,
): { ask: ((url: string) => void) | undefined; asking: boolean; dialog: ReactNode } {
  const [asked, setAsked] = useState<string | null>(null);
  const answer = (open: boolean) => {
    const url = asked;
    setAsked(null);
    if (open && url && openUrl) openExternal(openUrl, notify, url);
    answered?.();
  };
  return {
    ask: openUrl ? setAsked : undefined,
    asking: asked !== null,
    dialog:
      asked === null ? null : (
        <ConfirmCard
          modal
          tone="warning"
          label="Open link"
          title={title}
          kind="primary"
          confirm="Open"
          onConfirm={() => answer(true)}
          onCancel={() => answer(false)}
        >
          <p>{sentence(<code>{visible(asked)}</code>)}</p>
        </ConfirmCard>
      ),
  };
}

/** For a link whose text is the address of another site ([`namesOtherSite`](../../state/links.ts)). */
export const useOtherSiteQuestion = (
  openUrl: ((url: string) => Promise<void>) | undefined,
  notify: ((text: string) => void) | undefined,
  answered?: () => void,
) =>
  useLinkQuestion(
    openUrl,
    notify,
    "Open another site than the text says?",
    (url) => <>The link leads to {url}</>,
    answered,
  );

export function typingElsewhere(view: HTMLElement): boolean {
  const a = document.activeElement;
  if (!a || a === document.body || view.contains(a)) return false;
  return (
    a.matches("input, textarea, select, [contenteditable=''], [contenteditable='true']") ||
    a.closest(".xterm, .cm-editor") !== null
  );
}
