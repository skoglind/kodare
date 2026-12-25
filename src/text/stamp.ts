import { visible } from "./visible";

const two = (n: number) => String(n).padStart(2, "0");

/** "2026-12-23 12:12" in the reader's time, of ISO text or milliseconds; what is not a time is shown as it is. */
export function stampText(at: string | number | null | undefined): string {
  if (at === null || at === undefined || at === "") return "";
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return visible(String(at));
  const day = `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}`;
  return `${day} ${two(t.getHours())}:${two(t.getMinutes())}`;
}
