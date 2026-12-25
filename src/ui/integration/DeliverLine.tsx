import type { ReactNode } from "react";
import { useAgent, useNextAgent } from "../../state/agents";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { useAction } from "../useAction";
import { deliveryChoice, type DeliveryHow } from "./initDelivery";
import type { InitServices } from "./IntegrationSection";

/** Without `copy` there is no "Copy line". */
export type DeliverServices = Pick<InitServices, "upperState" | "send" | "start" | "copy">;

export function DeliverLine({
  title,
  tone,
  projectId,
  init,
  line,
  path,
  onClose,
  onDone,
  children,
}: {
  title: string;
  tone: "info" | "warning";
  projectId: string;
  init: DeliverServices;
  line: string;
  path: string;
  onClose(): void;
  onDone(how: DeliveryHow): void | Promise<unknown>;
  children?: ReactNode;
}) {
  const { busy, error: failed, run } = useAction();
  const agent = useAgent(projectId);
  const next = useNextAgent(projectId).name;
  const choice = deliveryChoice(init.upperState(projectId), agent);
  const deliver = (how: DeliveryHow) =>
    run(() => {
      const give =
        how === "sent"
          ? init.send(projectId, line, [path])
          : how === "started"
            ? init.start(projectId, line, [path])
            : (init.copy?.(line) ?? Promise.reject(new Error("Kodare cannot copy here.")));
      return give.then(() => onDone(how));
    });
  return (
    <DialogCard
      modal
      tone={tone}
      title={title}
      onEscape={onClose}
      actions={
        <>
          {choice.kind === "send" && (
            <Button kind="primary" busy={busy} onClick={() => deliver("sent")}>
              Send
            </Button>
          )}
          {choice.kind === "start" && (
            <Button kind="primary" busy={busy} onClick={() => deliver("started")}>
              Start {next}
            </Button>
          )}
          {init.copy && (
            <Button busy={busy} onClick={() => deliver("copied")}>
              Copy line
            </Button>
          )}
          <Button busy={busy} onClick={onClose}>
            Cancel
          </Button>
        </>
      }
      error={failed}
    >
      {children}
      <pre className="settings__line">{visible(line)}</pre>
      {choice.kind === "explain" && <p className="settings__note">{choice.why}</p>}
    </DialogCard>
  );
}
