import { createContext, useContext } from "react";

/** What stands beside a control in its row: its hint, and why its last value was refused. */
interface FieldNotes {
  /** Ids of elements that are no live regions themselves: WebKitGTK reads such a description as empty. */
  describedBy?: string;
  invalid: boolean;
}

export const FieldNotesContext = createContext<FieldNotes>({ invalid: false });

/** For the control's own element; `own`: what else describes it. */
export function useFieldNotes(own?: string) {
  const { describedBy, invalid } = useContext(FieldNotesContext);
  return {
    "aria-describedby": [own, describedBy].filter(Boolean).join(" ") || undefined,
    "aria-invalid": invalid || undefined,
  };
}
