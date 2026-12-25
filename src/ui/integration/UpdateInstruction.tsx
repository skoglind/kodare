// For a file that may hold the user's text, which Kodare never replaces itself.
import type { RenderedPrompt } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { visible } from "../../text/visible";
import { DeliverLine } from "./DeliverLine";
import { deliveredText, initLine } from "./initDelivery";
import type { InitServices } from "./IntegrationSection";

export interface SectionUpdate {
  /** Renders the instruction for the file's `text` into the project. */
  render(projectId: string, text: string): Promise<RenderedPrompt>;
  /** The instruction reached the agent. */
  delivered?(projectId: string): Promise<void>;
}

export function UpdateInstruction({
  projectId,
  init,
  instruction,
  name,
  onClose,
  onDone,
}: {
  projectId: string;
  init: InitServices;
  instruction: RenderedPrompt;
  name: string;
  onClose(): void;
  /** `said` tells how it reached the agent. */
  onDone(said: string): void | Promise<unknown>;
}) {
  const agent = useAgent(projectId).name;
  return (
    <DeliverLine
      tone="info"
      title={`Give ${agent} this line?`}
      projectId={projectId}
      init={init}
      line={initLine(instruction)}
      path={instruction.path}
      onClose={onClose}
      onDone={(how) => onDone(deliveredText(how, projectId))}
    >
      <p>What you wrote in {visible(name)} stays.</p>
    </DeliverLine>
  );
}
