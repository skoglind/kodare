// Folder badges (D-138, T-UX-02; reused by T-LATER-03): the labels after a folder's name. Hidden from assistive
// technology: the row's label says them (badgeText), so nothing is announced twice.
import type { FolderBadge } from "../../state/folderBadges";

export function Badges({ badges }: { badges: readonly FolderBadge[] }) {
  return (
    <>
      {badges.map((b, i) => (
        <span
          key={`${i}:${b.label}`}
          className={`explorer__badge explorer__badge--${b.tone}`}
          data-badge={b.label}
          aria-hidden="true"
        >
          {b.label}
        </span>
      ))}
    </>
  );
}
