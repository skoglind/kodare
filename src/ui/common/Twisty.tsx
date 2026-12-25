/** The sign before what opens and closes; null: the row has nothing to open, and keeps the place. */
export function Twisty({ open }: { open: boolean | null }) {
  return (
    <span className="twisty" aria-hidden="true">
      {open !== null && (
        <svg viewBox="0 0 10 10" focusable="false">
          <path
            d={open ? "M2 3.5 5 6.5 8 3.5" : "M3.5 2 6.5 5 3.5 8"}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </span>
  );
}
