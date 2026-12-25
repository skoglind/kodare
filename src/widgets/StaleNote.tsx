import { visible } from "../text/visible";
import { readText } from "./states";

/** The age stands outside what is told: it changes every minute. */
export function StaleNote({ error, ageMs }: { error: string; ageMs: number }) {
  return (
    <p className="widget__note widget__note--stale">
      {readText(ageMs)} <span role="status">{visible(error)}</span>
    </p>
  );
}
