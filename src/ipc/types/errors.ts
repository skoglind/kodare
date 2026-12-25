export const ERROR_KINDS = [
  "NotFound",
  "NotADirectory",
  "UnknownProject",
  "UnknownSession",
  "NotWritable",
  "Invalid",
  "Io",
  "Unavailable",
  "OutsideRoot",
  "InvalidName",
  "AlreadyExists",
  "TooLarge",
  "Binary",
  "Changed",
  /** Nothing was written; "Save without backup" may follow. */
  "BackupFailed",
  /** The terminal gate refused a start; it is answered in the main window's terminal panes. */
  "Gated",
] as const;
export type AppErrorKind = (typeof ERROR_KINDS)[number];

export class IpcError extends Error {
  readonly kind: AppErrorKind | "Unknown";
  constructor(kind: AppErrorKind | "Unknown", message: string) {
    super(message);
    this.name = "IpcError";
    this.kind = kind;
  }
}
