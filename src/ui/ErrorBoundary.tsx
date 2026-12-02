// Error boundaries (T-INV-08, STAB-01): a render exception shows an error card in the area that threw — the window,
// a panel, a document view, the statusbar, a widget — instead of React unmounting the whole page. The card offers
// "Reload" (the area is drawn anew) and "Copy diagnostics" (the same show-then-copy dialog as About Kodare, D-154);
// the error and its component stack go to the local log first, so the copied text contains them. The stores live
// outside React, so the close flow keeps working: the window's boundary keeps the close questions beside its card.
import {
  Component,
  createContext,
  Fragment,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { describe } from "../diagnostics";
import type { CloseFlowStoreApi } from "../state/closeFlow";
import { CloseDialog } from "./CloseDialog";
import { DialogButton, DialogCard } from "./common/DialogCard";
import { DiagnosticsDialog, type DiagnosticsServices } from "./DiagnosticsDialog";

/** What the boundaries need from the composition root (src/main.tsx); without it (tests) nothing is logged. */
export interface CrashServices {
  /** Writes to Kodare's local log (best effort). */
  log(message: string): void;
  /** "Copy diagnostics"; absent where the window cannot gather the report (the Decision Inbox window). */
  diagnostics?: DiagnosticsServices;
}

export const CrashHost = createContext<CrashServices | null>(null);

export interface ErrorBoundaryProps {
  /** What stopped, as the card names it: "The Explorer", "Documents", "The window". */
  area: string;
  /** "card": a card in the middle of the area (the window, panels, views); "line": one line (statusbar, widget). */
  look?: "card" | "line";
  /** The reload button's text: "Reload" (widgets keep their "Retry", AC-M9-06). */
  reloadLabel?: string;
  /** More text on the card: what Reload does where that matters (the window). */
  note?: ReactNode;
  /** Shown beside the card only, outside what threw: the window's close questions. */
  alongside?: ReactNode;
  /** Classes on the line (`look="line"`) or on the card's centring host. */
  className?: string;
  children?: ReactNode;
}

interface BoundaryState {
  error: string | null;
  /** Reload renders the children with a new key: they mount anew. */
  attempt: number;
}

/** The first line of the error, for the card (the whole text goes to the log). */
const headline = (e: unknown): string =>
  e instanceof Error ? e.message || e.name : describe(e).split("\n")[0]!;

export class ErrorBoundary extends Component<ErrorBoundaryProps, BoundaryState> {
  static contextType = CrashHost;
  declare context: CrashServices | null;
  state: BoundaryState = { error: null, attempt: 0 };

  static getDerivedStateFromError(e: unknown): Partial<BoundaryState> {
    return { error: headline(e) };
  }

  componentDidCatch(e: unknown, info: ErrorInfo) {
    const stack = info.componentStack ? `\nComponent stack:${info.componentStack}` : "";
    try {
      this.context?.log(`Render error in ${this.props.area}: ${describe(e)}${stack}`);
    } catch {
      // The log is best effort: the card shows either way.
    }
  }

  private reload = () => this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));

  render() {
    const { error, attempt } = this.state;
    if (error === null) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    return (
      <>
        <CrashCard
          {...this.props}
          error={error}
          diagnostics={this.context?.diagnostics}
          onReload={this.reload}
        />
        {this.props.alongside}
      </>
    );
  }
}

function CrashCard({
  area,
  look = "card",
  reloadLabel = "Reload",
  note,
  className,
  error,
  diagnostics,
  onReload,
}: ErrorBoundaryProps & {
  error: string;
  diagnostics: DiagnosticsServices | undefined;
  onReload(): void;
}) {
  const [showing, setShowing] = useState(false);
  const title = `${area} stopped working`;
  const open = () => setShowing(true);
  const dialog = showing && diagnostics && (
    <DiagnosticsDialog services={diagnostics} onClose={() => setShowing(false)} />
  );
  if (look === "line")
    return (
      <div className={`crash-line${className ? ` ${className}` : ""}`} role="alert">
        <span className="crash-line__text" title={error}>
          {title}: {error}
        </span>
        <button type="button" className="crash-line__button" onClick={onReload}>
          {reloadLabel}
        </button>
        {diagnostics && (
          <button type="button" className="crash-line__button" onClick={open}>
            Copy diagnostics
          </button>
        )}
        {dialog}
      </div>
    );
  return (
    <div role="alert" className="crash-card">
      <DialogCard
        tone="danger"
        centred
        hostClassName={className}
        title={title}
        actions={
          <>
            <DialogButton kind="accent" onClick={onReload}>
              {reloadLabel}
            </DialogButton>
            {diagnostics && (
              <DialogButton kind="neutral" onClick={open}>
                Copy diagnostics
              </DialogButton>
            )}
          </>
        }
      >
        <p className="crash-card__error">{error}</p>
        {note && <p>{note}</p>}
        <p>
          {diagnostics
            ? "The error is in Kodare's local log; Copy diagnostics shows what to add to a bug report."
            : "The error is in Kodare's local log."}
        </p>
      </DialogCard>
      {dialog}
    </div>
  );
}

const WINDOW_NOTE =
  "Reload draws the window again; the terminals start anew, so a program running in them ends. Closing the window still asks about unsaved documents first.";

/**
 * The main window's root boundary: its card fills the window, and the close questions stay beside it — the close
 * flow runs from the stores, so the window's close button still asks about unsaved documents and running jobs.
 */
export function WindowBoundary({
  closeFlow,
  children,
}: {
  closeFlow: CloseFlowStoreApi;
  children: ReactNode;
}) {
  return (
    <ErrorBoundary
      area="The window"
      className="crash-window"
      note={WINDOW_NOTE}
      alongside={<CloseDialog flow={closeFlow} />}
    >
      {children}
    </ErrorBoundary>
  );
}
