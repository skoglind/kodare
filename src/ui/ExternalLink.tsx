import type { ReactNode } from "react";

export const WEBSITE_URL = "https://kodare.app";
export const MANUAL_URL = "https://kodare.app/manual";
export const ISSUES_URL = "https://github.com/skoglind/kodare/issues";

export function ExternalLink(props: {
  href: string;
  /** Tells its own failure. */
  openUrl?: (url: string) => Promise<void>;
  children: ReactNode;
}) {
  const { href, openUrl } = props;
  if (!openUrl) return <span>{href}</span>;
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        void openUrl(href);
      }}
    >
      {props.children}
    </a>
  );
}
