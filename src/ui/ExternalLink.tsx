// A link to a web page that opens in the system browser, never in Kodare's own window (the start screen and About
// Kodare, T-INV-57). Without a way to open it (tests, a page without the service) the address is shown as text.
import type { ReactNode } from "react";

/** Kodare's website (downloads, news). */
export const WEBSITE_URL = "https://kodare.app";
/** The user manual (T-INV-57, UX-04). */
export const MANUAL_URL = "https://kodare.app/manual";
/** Where bugs and feature requests go (the README's "issues"). */
export const ISSUES_URL = "https://github.com/skoglind/kodare/issues";

export function ExternalLink(props: {
  href: string;
  openUrl?: (url: string) => Promise<void>;
  children: ReactNode;
  className?: string;
}) {
  const { href, openUrl } = props;
  if (!openUrl) return <span className={props.className}>{href}</span>;
  return (
    <a
      href={href}
      className={props.className}
      onClick={(e) => {
        // Never navigates the app's own window: the system browser opens it.
        e.preventDefault();
        void openUrl(href);
      }}
    >
      {props.children}
    </a>
  );
}
