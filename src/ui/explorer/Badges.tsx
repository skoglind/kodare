// Hidden from assistive technology: the row's label says them (badgeText).
import type { FolderBadge } from "../../state/folderBadges";

export function Badges({ badges }: { badges: readonly FolderBadge[] }) {
  return (
    <>
      {badges.map((b, i) => (
        <span
          key={`${i}:${b.label}`}
          className={`explorer__badge tag explorer__badge--${b.tone}`}
          data-badge={b.label}
          aria-hidden="true"
        >
          {b.label}
        </span>
      ))}
    </>
  );
}
