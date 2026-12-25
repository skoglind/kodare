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
import { Button } from "./common/Button";
import { DialogCard } from "./common/DialogCard";
import { DiagnosticsDialog, type DiagnosticsServices } from "./DiagnosticsDialog";

export interface CrashServices {
  log(message: string): void;
  /** Absent where the window cannot gather the report. */
  diagnostics?: DiagnosticsServices;
}

export const CrashHost = createContext<CrashServices | null>(null);

interface ErrorBoundaryProps {
  area: string;
  look?: "card" | "line";
  reloadLabel?: string;
  note?: ReactNode;
  alongside?: ReactNode;
  className?: string;
  children?: ReactNode;
}

interface BoundaryState {
  error: string | null;
  /** Reload renders the children with a new key: they mount anew. */
  attempt: number;
}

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
        <Button onClick={onReload}>{reloadLabel}</Button>
        {diagnostics && <Button onClick={open}>Copy diagnostics</Button>}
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
            <Button kind="primary" onClick={onReload}>
              {reloadLabel}
            </Button>
            {diagnostics && <Button onClick={open}>Copy diagnostics</Button>}
          </>
        }
      >
        <p className="crash-card__error">{error}</p>
        {note && <p>{note}</p>}
      </DialogCard>
      {dialog}
    </div>
  );
}

const WINDOW_NOTE = "Reload ends the programs running in the terminals.";

/** The close flow runs from the stores, so its questions still work beside the window's card. */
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
