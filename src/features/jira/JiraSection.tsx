// Only the current step has controls. The token is written once and never read back or shown.
import { StatusLine } from "../../ui/settings/StatusLine";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "../../ui/common/Button";
import { toIpcError } from "../../ipc/errors";
import type { JiraTest, TokenStatus } from "../../ipc/types";
import { visible } from "../../text/visible";
import { notSetUpText } from "./setup";
import { type StatusNote, useStatusNote } from "../../ui/settings/statusNote";
import type { WidgetScope } from "../../ui/settings/widgetScope";
import type { SettingsViewServices } from "../../ui/settings/services";
import { ErrorLine } from "../../ui/common/loadStates";

const TOKEN_TEXT: Record<TokenStatus["kind"], string> = {
  keyring: "In the system's credential store",
  env: "From KODARE_JIRA_TOKEN (not stored)",
  none: "Not set",
  unavailable: "The credential store is not available",
  unconfirmed: "Not used until the site is confirmed",
};

/** As the backend keys tokens by it ("" when there is none). */
function siteHost(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Where an Atlassian account makes API tokens. */
const ATLASSIAN_TOKEN_URL = "https://id.atlassian.com/manage-profile/security/api-tokens";

interface JiraForm {
  url: string;
  email: string;
  /** The project's own; "" uses the built query. */
  jql: string;
}

/** `JQL_MAX` in the backend. */
const JQL_MAX = 2000;

/** `Client::DEFAULT_JQL` in the backend. */
const DEFAULT_JQL =
  'assignee = currentUser() AND statusCategory in ("To Do", "In Progress") ORDER BY updated DESC';

type StepId = "site" | "token" | "test" | "filter";

/** Holds for the site, e-mail and token it was run with (`key`). */
interface TestState {
  key: string;
  kind: "running" | "ok" | "failed";
  text: string;
  hint?: string;
}

function testOutcome(r: JiraTest): Omit<TestState, "key"> {
  if (r.kind === "ok") return { kind: "ok", text: `Connected as ${visible(r.displayName)}` };
  if (r.kind === "notConfigured")
    return { kind: "failed", text: `Not set up: ${visible(notSetUpText(r))}.` };
  if (r.kind === "unconfirmed")
    return { kind: "failed", text: `Confirm the site ${visible(r.host)} first.` };
  const hint = r.error.kind === "offline" ? "Check the site's address and the network." : undefined;
  return { kind: "failed", text: r.message, hint };
}

type StepNote = StatusNote & { step: StepId };

/**
 * The token is kept per host: a changed site asks for its own, and `set` takes the host the user
 * saw (refused when the site is another one now).
 */
export function JiraSection({
  services,
  scope,
  projectId,
}: {
  services: SettingsViewServices;
  scope: WidgetScope;
  projectId: string;
}) {
  const siteHint = useId();
  const jira = scope.settings?.jira;
  const site = jira?.url ?? null;
  const host = siteHost(site);
  const email = jira?.email?.trim() ?? "";
  const tokens = services.jiraToken;
  const jiraTest = services.jiraTest;

  // Asked again when the site changes (the token is per site).
  const [token, setToken] = useState<{ site: string | null; status: TokenStatus } | null>(null);
  useEffect(() => {
    if (!tokens) return;
    let live = true;
    tokens.status(projectId).then(
      (s) => live && setToken({ site, status: s }),
      (e: unknown) =>
        live && setToken({ site, status: { kind: "unavailable", reason: toIpcError(e).message } }),
    );
    return () => {
      live = false;
    };
  }, [tokens, projectId, site]);
  const status = token !== null && token.site === site ? token.status : null;
  const loading = tokens !== undefined && status === null;
  const unconfirmed = status?.kind === "unconfirmed" ? status.host : null;

  const [form, setForm] = useState<JiraForm | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useStatusNote<StepNote>();
  // Opened again with Change; null: the current step is the first one not done.
  const [editing, setEditing] = useState<StepId | null>(null);
  const [test, setTest] = useState<TestState | null>(null);
  // Test the connection once the token's status for the saved site is known.
  const [testPending, setTestPending] = useState(false);
  // A first set-up (opened without a site, e-mail or token) ends with "What to show" open.
  const [guided, setGuided] = useState<boolean | null>(null);
  const [filterOpen, setFilterOpen] = useState(true);

  const current: JiraForm = form ?? {
    url: jira?.url ?? "",
    email: jira?.email ?? "",
    jql: jira?.jql ?? "",
  };

  const siteDone = host !== "" && email !== "" && unconfirmed === null;
  const tokenOk = !tokens || status?.kind === "keyring" || status?.kind === "env";
  const tokenDone = siteDone && !loading && tokenOk;
  const testKey = `${site ?? ""}|${email}|${status?.kind ?? ""}`;
  const shownTest = test !== null && test.key === testKey ? test : null;
  const testBlocks = shownTest !== null && shownTest.kind !== "ok";

  useEffect(() => {
    if (guided === null && scope.settings && !loading) setGuided(!tokenDone);
  }, [guided, scope.settings, loading, tokenDone]);

  const runTest = useCallback(() => {
    if (!jiraTest) return;
    const key = testKey;
    setTest({ key, kind: "running", text: "Testing…" });
    jiraTest(projectId).then(
      (r) => setTest({ key, ...testOutcome(r) }),
      (e: unknown) => setTest({ key, kind: "failed", text: toIpcError(e).message }),
    );
  }, [jiraTest, projectId, testKey]);

  useEffect(() => {
    if (!testPending || loading) return;
    setTestPending(false);
    if (tokenDone) runTest();
  }, [testPending, loading, tokenDone, runTest]);

  let step: StepId | null = editing;
  if (step === null) {
    if (!siteDone) step = "site";
    else if (!tokenOk && !loading) step = "token";
    else if (jiraTest && testBlocks) step = "test";
    else if (tokenDone && guided && filterOpen) step = "filter";
  }
  // On a done step while no other step is open, and beside a failed test (it may need a change).
  const canChange = step === null || (step === "test" && shownTest?.kind === "failed");

  const set = (patch: Partial<JiraForm>) => {
    setForm({ ...current, ...patch });
    setNote(null);
  };
  const open = (id: StepId) => {
    setForm(null);
    setDraft("");
    setNote(null);
    setEditing(id);
  };
  const close = () => {
    setForm(null);
    setDraft("");
    setEditing(null);
    // Closing "What to show" ends a first set-up's guidance; cancelling another step does not.
    if (step === "filter") setFilterOpen(false);
  };
  const failed = (at: StepId) => (e: unknown) =>
    setNote({ step: at, error: true, text: toIpcError(e).message });

  const saveSite = async () => {
    // Written only when the user changed it, so Save never copies a global site into the project's
    // files.
    const url = current.url.trim() || null;
    const urlChanged = url !== (jira?.url?.trim() || null);
    const saved = await scope.save([
      ...(urlChanged ? [{ key: "jira.url" as const, value: url }] : []),
      { key: "jira.email", value: current.email.trim() || null },
    ]);
    if (saved.kind === "failed") {
      setNote({ step: "site", error: true, text: saved.message });
      return;
    }
    setForm(null);
    setEditing(null);
    setNote({ step: "site", error: false, text: "Saved." });
    setTestPending(true);
  };

  const saveFilter = async () => {
    // Emptied, it is removed (the default search again).
    const jql = current.jql.trim() || null;
    const jqlChanged = jql !== (jira?.jql?.trim() || null);
    const saved = await scope.save([
      ...(jqlChanged ? [{ key: "jira.jql" as const, value: jql }] : []),
    ]);
    if (saved.kind === "failed") {
      setNote({ step: "filter", error: true, text: saved.message });
      return;
    }
    close();
    setNote({ step: "filter", error: false, text: "Saved." });
  };

  const tokenAct = (
    run: () => Promise<TokenStatus>,
    done: string,
    after?: (s: TokenStatus) => void,
  ) => {
    setNote(null);
    run().then((s) => {
      setToken({ site, status: s });
      setNote({ step: "token", error: false, text: done });
      after?.(s);
    }, failed("token"));
  };

  const tokenText =
    status === null
      ? "…"
      : status.kind === "unavailable"
        ? `${TOKEN_TEXT.unavailable}: ${status.reason}`
        : TOKEN_TEXT[status.kind];

  const noteFor = (at: StepId) => note?.step === at && <StatusLine note={note} as="span" />;

  const tokenLink = services.openUrl ? (
    <button
      type="button"
      className="settings__link"
      onClick={() => void services.openUrl?.(ATLASSIAN_TOKEN_URL)}
    >
      id.atlassian.com
    </button>
  ) : (
    "id.atlassian.com"
  );

  const filterSummary = jira?.jql?.trim()
    ? `Own search: ${visible(jira.jql.trim())}`
    : "Open issues assigned to you";

  const stateOf = (id: StepId, done: boolean): StepState =>
    id === step ? "current" : done ? "done" : "locked";

  const steps: ReactNode[] = [];
  const number = () => steps.length + 1;

  steps.push(
    <Step
      key="site"
      n={number()}
      title="Site and e-mail"
      state={stateOf("site", siteDone)}
      summary={`${visible(host)} · ${visible(email)}`}
      change={canChange ? () => open("site") : undefined}
      note={noteFor("site")}
    >
      {/* A site only the project's file names is confirmed here before it is used. */}
      {tokens && unconfirmed !== null && (
        <fieldset className="settings__row settings__row--attention" aria-label="Jira site">
          <span className="settings__label" role="alert">
            <span>
              Site from this project&apos;s file: <code>{visible(unconfirmed)}</code>
            </span>
            <span className="settings__hint">
              <span id={siteHint}>Not used until you confirm it</span>
            </span>
          </span>
          <span className="settings__control">
            <Button
              aria-describedby={siteHint}
              onClick={() =>
                tokenAct(
                  () => tokens.confirmSite(unconfirmed, projectId),
                  "Site confirmed.",
                  () => setTestPending(true),
                )
              }
            >
              Confirm site
            </Button>
          </span>
        </fieldset>
      )}
      <form
        className="settings__form"
        aria-label="Jira site and e-mail"
        onSubmit={(e) => {
          e.preventDefault();
          void saveSite();
        }}
      >
        <label>
          Site{" "}
          <input
            type="url"
            placeholder="https://your-site.atlassian.net"
            value={current.url}
            onChange={(e) => set({ url: e.target.value })}
          />
        </label>
        <label>
          E-mail{" "}
          <input
            type="email"
            placeholder="name@example.com"
            value={current.email}
            onChange={(e) => set({ email: e.target.value })}
          />
        </label>
        <div className="settings__actions">
          <Button type="submit" disabled={form === null}>
            Save
          </Button>
          {editing === "site" && <Button onClick={close}>Cancel</Button>}
          {noteFor("site")}
        </div>
      </form>
    </Step>,
  );

  if (tokens)
    steps.push(
      <Step
        key="token"
        n={number()}
        title="API token"
        state={stateOf("token", tokenDone)}
        summary={tokenDone ? tokenText : loading && siteDone ? "…" : null}
        change={canChange ? () => open("token") : undefined}
        note={noteFor("token")}
      >
        <p className="settings__note">
          Create one at {tokenLink}. It is kept in the system&apos;s credential store for{" "}
          {visible(host)}, never shown again.
        </p>
        {status?.kind !== "none" && <p className="settings__note">{tokenText}</p>}
        <form
          className="settings__actions"
          aria-label="Jira API token"
          onSubmit={(e) => {
            e.preventDefault();
            if (host === "") return;
            const value = draft;
            // The field is cleared only when the token is stored: a refused one can be corrected.
            tokenAct(
              () => tokens.set(value, host, projectId),
              "Token saved.",
              () => {
                setDraft("");
                setEditing(null);
                setTestPending(true);
              },
            );
          }}
        >
          <label>
            API token{" "}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={draft.trim() === ""}>
            Save token
          </Button>
          {status?.kind === "keyring" && (
            <Button
              onClick={() =>
                tokenAct(
                  () => tokens.remove(projectId),
                  "Token removed.",
                  () => setEditing(null),
                )
              }
            >
              Remove token
            </Button>
          )}
          {editing === "token" && <Button onClick={close}>Cancel</Button>}
          {noteFor("token")}
        </form>
      </Step>,
    );

  if (jiraTest)
    steps.push(
      <Step
        key="test"
        n={number()}
        title="Connection"
        state={stateOf("test", tokenDone)}
        checked={shownTest?.kind === "ok"}
        summary={tokenDone ? (shownTest?.text ?? "Not tested") : null}
        change={step === null ? runTest : undefined}
        changeLabel={shownTest ? "Test again" : "Test"}
      >
        {shownTest?.kind === "running" ? (
          <p className="settings__status" role="status">
            {shownTest.text}
          </p>
        ) : (
          <>
            {shownTest && <ErrorLine>{shownTest.text}</ErrorLine>}
            {shownTest?.hint && <p className="settings__note">{shownTest.hint}</p>}
            <div className="settings__actions">
              <Button onClick={runTest}>Test again</Button>
            </div>
          </>
        )}
      </Step>,
    );

  steps.push(
    <Step
      key="filter"
      n={number()}
      title="What to show"
      state={stateOf("filter", tokenDone)}
      summary={tokenDone ? filterSummary : null}
      change={canChange ? () => open("filter") : undefined}
      note={noteFor("filter")}
    >
      <form
        className="settings__form"
        aria-label="Jira issues shown"
        onSubmit={(e) => {
          e.preventDefault();
          void saveFilter();
        }}
      >
        <label>
          Own search (JQL){" "}
          <textarea
            className="settings__jql"
            rows={2}
            maxLength={JQL_MAX}
            spellCheck={false}
            placeholder={`Empty: ${DEFAULT_JQL}`}
            value={current.jql}
            // One line: Jira's JQL needs no line breaks, and the backend refuses them.
            onChange={(e) => set({ jql: e.target.value.replace(/[\r\n]+/g, " ") })}
          />
        </label>
        <div className="settings__actions">
          <Button type="submit" disabled={form === null}>
            Save
          </Button>
          <Button onClick={close}>{form === null ? "Close" : "Cancel"}</Button>
          {noteFor("filter")}
        </div>
      </form>
    </Step>,
  );

  return (
    <div className="settings__widget-body">
      <ol className="jira-steps" aria-label="Jira set-up">
        {steps}
      </ol>
    </div>
  );
}

type StepState = "current" | "done" | "locked";

/** The current one with its controls, a done one as one line, one not reached yet as its title. */
function Step({
  n,
  title,
  state,
  checked = state === "done",
  summary,
  change,
  changeLabel = "Change",
  note,
  children,
}: {
  n: number;
  title: string;
  state: StepState;
  /** A done step; the test only when Jira accepted the account. */
  checked?: boolean;
  summary: ReactNode;
  /** Change (or Test again): offered on a done step while no other step is open. */
  change?: () => void;
  changeLabel?: string;
  /** The step's outcome line while it is collapsed. */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li
      className={`jira-step jira-step--${state}${checked ? " jira-step--checked" : ""}`}
      aria-current={state === "current" ? "step" : undefined}
    >
      <section role="group" aria-label={`Step ${n}: ${title}`}>
        <div className="jira-step__head">
          <span className="jira-step__n" aria-hidden="true">
            {checked && state !== "current" ? "✓" : n}
          </span>
          <span className="jira-step__title">{title}</span>
          {state !== "current" && summary && <span className="jira-step__summary">{summary}</span>}
          {state === "done" && (
            <Button
              className="jira-step__change"
              disabled={change === undefined}
              aria-label={changeLabel === "Change" ? `Change: ${title}` : undefined}
              onClick={change}
            >
              {changeLabel}
            </Button>
          )}
        </div>
        {state === "current" ? <div className="jira-step__body">{children}</div> : note}
      </section>
    </li>
  );
}
