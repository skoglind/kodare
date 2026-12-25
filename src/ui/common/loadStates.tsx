import type { ReactNode } from "react";
import { LOADING_TEXT } from "../../text/loading";
import { visible } from "../../text/visible";
import type { DecisionsUnavailable } from "../../ipc/types";
import { useAction } from "../useAction";
import { Button } from "./Button";

/** Something is being read. `className` gives it its place, not its look. */
export function Loading({ className }: { className?: string }) {
  return (
    <p className={className} role="status">
      {LOADING_TEXT}
    </p>
  );
}

/** What went wrong, said at once. `className` gives it its place, not its look. */
export function ErrorLine({
  id,
  className,
  children,
}: {
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <p id={id} className={`error-line${className ? ` ${className}` : ""}`} role="alert">
      {children}
    </p>
  );
}

/** What can be done about it here; what is left out is said in words. */
export interface FolderActions {
  create?(): Promise<unknown>;
  openSettings?(): void;
  /** Reads the folder again. */
  retry(): void;
}

/** The AI workspace's `decisions/` or `tasks/` cannot be used: why, and a button for the next step. */
export function FolderUnavailable({
  folder,
  why,
  className,
  create,
  openSettings,
  retry,
}: FolderActions & {
  folder: "decisions" | "tasks";
  why: DecisionsUnavailable;
  className: string;
}) {
  const { busy, error, run } = useAction();
  const unreadable = why.reason === "unreadable";
  const detail = why.detail ? visible(why.detail) : "";
  return (
    <div
      className={`folder-unavailable ${className}${unreadable ? " folder-unavailable--error" : ""}`}
      role={unreadable ? "alert" : "status"}
    >
      <p>
        {why.reason === "noFolder" ? (
          <>
            No <code>{folder}/</code> folder yet
          </>
        ) : unreadable ? (
          <>
            Could not read <code>{folder}/</code>
            {detail && `: ${detail}`}
          </>
        ) : (
          `The AI workspace is not ready${detail && ` (${detail})`}`
        )}
      </p>
      {why.reason === "noFolder" && create ? (
        <Button busy={busy} onClick={() => run(create, retry)}>
          {busy ? "Creating…" : "Create folders"}
        </Button>
      ) : !unreadable && openSettings ? (
        <Button onClick={openSettings}>Open Settings</Button>
      ) : (
        <>
          {!unreadable && <p>Set it up in Settings › Project</p>}
          <Button onClick={retry}>Try again</Button>
        </>
      )}
      {error !== null && <ErrorLine>Could not create the folders: {visible(error)}</ErrorLine>}
    </div>
  );
}

export function LoadFailed({
  className,
  what,
  message,
  retry,
}: {
  className: string;
  what: ReactNode;
  message: string;
  retry(): void;
}) {
  return (
    <div className={className} role="alert">
      <p>
        Could not read {what}: {visible(message)}
      </p>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

export function LiveFailedNote({ message }: { message: string }) {
  return (
    <p className="widget__note widget__note--stale" role="status">
      Not updating by itself ({visible(message)}).
    </p>
  );
}
