// "Comment for …" on a line of a diff. Nothing is sent but the text shown here, by the user's click; what
// cannot be sent now is kept with its reason.
import { commandKey } from "../../state/platform";
import { useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { useAgent } from "../../state/agents";
import { errorText } from "../../ipc/errors";
import {
  commentText,
  MAX_COMMENT,
  placeText,
  type DiffCommentStore,
} from "../../state/diffComment";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { keyText } from "../../state/shortcuts";
import { useFormText } from "../useFormText";

export interface DiffCommentServices {
  store: DiffCommentStore;
  /** Why it cannot be sent now, as far as is known; null: it can. */
  hindrance(projectId: string): string | null;
}

export function DiffCommentDialog({
  services,
  projectName,
}: {
  services: DiffCommentServices;
  projectName(id: string): string;
}) {
  const open = useStore(services.store, (s) => s.open);
  if (!open) return null;
  return (
    <CommentCard
      key={`${open.projectId}\n${open.box}`}
      services={services}
      open={open}
      projectName={projectName(open.projectId)}
    />
  );
}

function CommentCard({
  services: { store, hindrance },
  open: { projectId, place, box },
  projectName,
}: {
  services: DiffCommentServices;
  open: NonNullable<ReturnType<DiffCommentStore["getState"]>["open"]>;
  projectName: string;
}) {
  const agent = useAgent(projectId).name;
  const id = useId();
  const [comment, setComment] = useFormText(projectId, box);
  const [failed, setFailed] = useState(() => hindrance(projectId));
  const [sending, setSending] = useState(false);
  const wait = useRef<AbortController | null>(null);
  useEffect(() => () => wait.current?.abort(), []);
  const text = commentText(place, comment);
  const send = () => {
    if (text === null || sending) return;
    const now = (wait.current = new AbortController());
    setSending(true);
    setFailed(null);
    store
      .getState()
      .send(now.signal)
      .catch((e: unknown) => {
        if (now.signal.aborted) return;
        setFailed(errorText(e));
        setSending(false);
      });
  };
  return (
    <DialogCard
      modal
      title={`Comment for ${agent}`}
      onEscape={() => store.getState().close()}
      actions={
        <>
          <Button
            kind="primary"
            busy={sending}
            disabled={text === null}
            title={keyText("Send (Mod+Enter)")}
            onClick={send}
          >
            Send
          </Button>
          <Button onClick={() => store.getState().close()}>Close</Button>
        </>
      }
      error={failed && `${failed}. Your comment is kept here until it is sent.`}
    >
      <p>
        {placeText(place)}, for {agent} in {visible(projectName)}.
      </p>
      <label className="settings__dialog-field" htmlFor={id}>
        Your comment
        <textarea
          id={id}
          autoFocus
          className="reply__text"
          rows={3}
          maxLength={MAX_COMMENT}
          value={comment}
          readOnly={sending}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !commandKey(e)) return;
            e.preventDefault();
            send();
          }}
        />
      </label>
      {text !== null && (
        <>
          <p>This text is sent:</p>
          <pre className="settings__line" aria-label="The text that is sent">
            {text}
          </pre>
        </>
      )}
    </DialogCard>
  );
}
