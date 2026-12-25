import { LEFT_TAB } from "../widgets/leftTabs";
import type { LeftTab } from "../state/projects";

export function LeftTabIcon({ tab }: { tab: LeftTab }) {
  return (
    <svg className="panel__tab-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d={LEFT_TAB[tab].icon}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
