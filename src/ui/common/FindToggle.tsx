import type { ReactNode } from "react";
import { Button } from "./Button";

/** Beside a search field, which keeps the focus. */
export function FindToggle({
  title,
  on,
  onChange,
  children,
}: {
  title: string;
  on: boolean;
  onChange(on: boolean): void;
  children: ReactNode;
}) {
  return (
    <Button
      kind="icon"
      aria-pressed={on}
      aria-label={title}
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onChange(!on)}
    >
      {children}
    </Button>
  );
}
