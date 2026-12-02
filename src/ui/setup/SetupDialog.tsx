// The set-up question for the shown project (TASK-000065, D-326): a dialog card in the notice strip at the top of the
// window (TASK-000085) — not modal, so it covers nothing and blocks nothing — asked once per session, only while the
// project is the one shown.
// "Set up" creates the AI workspace's folders and files (setupOffer.ts); "Later" (or Escape) leaves everything as it
// is and asks again at the next start.
import { useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { runSetup, type SetupServices } from "./setupOffer";

export function SetupDialog({
  projectId,
  name,
  services,
}: {
  projectId: string;
  name: string;
  services: SetupServices;
}) {
  const offer = useStore(services.offers, (s) => s.byProject[projectId] ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!offer) return null;
  const notNow = () => services.offers.getState().dismiss(projectId);
  const setUp = () => {
    setBusy(true);
    setError(null);
    runSetup(projectId, offer, services).then(
      (done) => {
        services.offers.getState().dismiss(projectId);
        services.notify(done);
      },
      (e: unknown) => {
        setBusy(false);
        setError(toIpcError(e).message);
      },
    );
  };
  return (
    <DialogCard
      tone="info"
      className="setup-offer"
      title={`Set ${name} up for Kodare?`}
      onEscape={notNow}
      actions={
        <>
          <DialogButton kind="success" disabled={busy} onClick={setUp}>
            Set up
          </DialogButton>
          <DialogButton disabled={busy} onClick={notNow}>
            Later
          </DialogButton>
        </>
      }
      after={
        error !== null ? (
          <p className="dialog-card__error" role="alert">
            Could not set it up: {visible(error)}
          </p>
        ) : null
      }
    >
      {offer.kind === "new" ? (
        <p>
          This folder is new to Kodare. Kodare can set up its AI workspace in <code>.kodare/</code>:
          the folders for requirements and plans, decisions, tasks, memory, documentation, the
          worklog and the changelog, each with a short <code>INDEX.md</code>, and KODARE.md with
          Kodare&apos;s block for Claude Code in <code>.claude/CLAUDE.md</code>. Nothing else in the
          project is changed, and nothing of it goes to Git until you share it.
        </p>
      ) : (
        <p>
          The project&apos;s AI workspace <code>{visible(offer.shown)}</code> does not exist. Kodare
          can create it with its folders and files, and KODARE.md and the CLAUDE.md block where they
          do not exist. Nothing that exists is changed.
        </p>
      )}
    </DialogCard>
  );
}
