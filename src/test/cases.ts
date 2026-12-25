/** A text in a table of cases: as it is, or its parts, each with how many times. */
export type CaseText = string | [part: string, times: number][];

export const caseText = (t: CaseText): string =>
  typeof t === "string" ? t : t.map(([part, times]) => part.repeat(times)).join("");
