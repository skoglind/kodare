// The usage rules of all projects, a Documents tab. In each table a row is a level and each action one radio group
// down its column: the action holds from the chosen row up, so no level can jump.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type {
  UsageAfterReset,
  UsageMode,
  UsageQuota,
  UsageQuotaRules,
  UsageRules,
} from "../../ipc/types";
import type { UsageControlState, UsageControlStore } from "./usageControl";
import { Button } from "../../ui/common/Button";
import { Dropdown } from "../../ui/common/Dropdown";
import {
  createAutosave,
  FieldInput,
  Row,
  SaveStatusContext,
  type SaveState,
  type SaveStatus,
  withState,
} from "../../ui/settings/fields";
import type { SettingsViewServices } from "../../ui/settings/services";
import { StatusLine } from "../../ui/settings/StatusLine";
import { Info } from "../../ui/common/Info";
import { useAgent } from "../../state/agents";
import { EFFORTS, MODELS } from "./ClaudeWidget";
import { LIMITED, MAX_AGENTS_INFO, MAX_AGENTS_OPTIONS, maxAgentsOf } from "./maxAgents";
import {
  addRow,
  choose,
  hasRuns,
  removeRow,
  rowAt,
  runsAt,
  setFrom,
  inWords,
  setMaxAgents,
  setRuns,
  USAGE_ACTIONS,
  USAGE_MAX_AGENTS,
  USAGE_RUNS,
  USAGE_WHO,
  type Edit,
} from "./usageRules";
import { Loading } from "../../ui/common/loadStates";

const NO_USAGE_CONTROL: UsageControlStore = createStore<UsageControlState>(() => ({
  byProject: {},
}));

const modes = (agent: string): readonly { value: UsageMode; label: string }[] => [
  { value: "off", label: "Off" },
  { value: "advise", label: `Tell ${agent}` },
  { value: "enforce", label: "Tell and refuse" },
];

/** No mode that only tells: what is refused is what keeps the memory from running out. */
const COMPUTER = modes("").filter((m) => m.value !== "advise");

const AFTER: readonly { value: UsageAfterReset; label: string }[] = [
  { value: "resume", label: "Continue" },
  { value: "ask", label: "Ask me" },
  { value: "nothing", label: "Do nothing" },
];

const QUOTAS: readonly { id: UsageQuota; title: string }[] = [
  { id: "fiveHour", title: "5-hour quota" },
  { id: "sevenDay", title: "7-day quota" },
];

/** The Claude widget's, but those that name no model or effort of their own. */
const OFFERED = {
  model: MODELS.filter((m) => m !== "default"),
  effort: EFFORTS.filter((e) => e !== "auto"),
};
const KIND = { model: "Model", effort: "Effort" };

/** List prices, 2026-12: an Opus session of 150,000 tokens moved to Sonnet. */
const SWITCH_COST =
  "A new model reads the whole conversation again, which takes some 20 to 40 steps to earn back. Claude Code also starts new sessions with it until Kodare has changed it back.";

function RunsTable({
  title,
  rules,
  at,
  onChange,
}: {
  title: string;
  rules: UsageQuotaRules;
  at: number | null;
  onChange(edit: (q: UsageQuotaRules) => Edit): void;
}) {
  return (
    <table className="usage-rules usage-rules--runs" aria-label={`${title}: model and effort`}>
      <thead>
        <tr>
          <th scope="col" rowSpan={2}>
            From %
          </th>
          {USAGE_WHO.map((w) => (
            <th key={w.id} scope="colgroup" colSpan={2}>
              {w.name}
              {w.id === "main" && <Info label="About changing the model" text={SWITCH_COST} />}
            </th>
          ))}
        </tr>
        <tr>
          {USAGE_WHO.flatMap((w) =>
            USAGE_RUNS.map((kind) => (
              <th key={`${w.id}-${kind}`} scope="col">
                {KIND[kind]}
              </th>
            )),
          )}
        </tr>
      </thead>
      <tbody>
        {rules.rows.map((row, i) => (
          <tr key={i} aria-current={row.from === at ? "true" : undefined}>
            <td>{row.from}</td>
            {USAGE_WHO.flatMap((w) =>
              USAGE_RUNS.map((kind) => {
                const runs = runsAt(rules, i, w.id, kind);
                const own = runs?.own ? runs.value : "";
                const above = i > 0 ? runsAt(rules, i - 1, w.id, kind) : null;
                const offered = OFFERED[kind];
                return (
                  <td key={`${w.id}-${kind}`} data-in-force={runs !== null || undefined}>
                    <Dropdown
                      className="usage-rules__runs"
                      label={`${title}, from ${row.from} %: ${w.name}, ${KIND[kind].toLowerCase()}`}
                      value={own}
                      options={[
                        { value: "", label: above ? "As above" : "–" },
                        // One set by hand in the settings file.
                        ...(own && !offered.includes(own) ? [own, ...offered] : offered).map(
                          (value) => ({ value, label: value }),
                        ),
                      ]}
                      onChange={(value) => onChange((q) => setRuns(q, i, w.id, kind, value))}
                    />
                  </td>
                );
              }),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * One after another, each on the rules the one before it leaves: a field's blur and the click that caused it are
 * both kept.
 */
function useRuleEdits(rules: UsageRules, onSave: (rules: UsageRules) => Promise<SaveState>) {
  const latest = useRef(rules);
  const shown = useRef(rules);
  shown.current = rules;
  const waiting = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  if (waiting.current === 0) latest.current = rules;
  const save = useRef(onSave);
  save.current = onSave;
  return {
    now: () => latest.current,
    put(next: UsageRules): Promise<SaveState> {
      latest.current = next;
      waiting.current += 1;
      const run = queue.current
        .then(() => save.current(next))
        .then((state) => {
          // Refused: the next edit starts from what is in force, not from what was refused.
          if (state.kind === "failed" && waiting.current === 1) latest.current = shown.current;
          return state;
        })
        .finally(() => {
          waiting.current -= 1;
        });
      queue.current = run.catch(() => undefined);
      return run;
    },
  };
}

/** An arrow only moves the focus up and down the column: a choice holds for every project at once. */
function moveOnly(e: KeyboardEvent<HTMLInputElement>): void {
  const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (by === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  const column = [
    ...e.currentTarget
      .closest("table")!
      .querySelectorAll<HTMLInputElement>(`input[name="${CSS.escape(e.currentTarget.name)}"]`),
  ];
  column[column.indexOf(e.currentTarget) + by]?.focus();
}

function QuotaTable({
  title,
  rules,
  now: current,
  percent,
  onSave,
}: {
  title: string;
  rules: UsageQuotaRules;
  /** With the edits still being written. */
  now(): UsageQuotaRules;
  percent: number | undefined;
  onSave(rules: UsageQuotaRules): Promise<SaveState>;
}) {
  const name = useId();
  const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
  /** The rules before the last removed level, until the next change. */
  const [removed, setRemoved] = useState<UsageQuotaRules | null>(null);
  const [asked, setAsked] = useState(false);
  const chosen = hasRuns(rules);
  const now = percent === undefined ? null : rowAt(rules, percent);
  const apply = (edit: Edit, what = ""): Promise<SaveState> => {
    if ("problem" in edit) {
      const message = `${what}${edit.problem}`;
      setSaid({ error: true, text: `Not changed: ${message}.` });
      return Promise.resolve({ kind: "failed", message });
    }
    setSaid(edit.note ? { error: false, text: edit.note } : null);
    setRemoved(null);
    return onSave(edit.rules);
  };
  // An emptied field is no number: refused, not 0.
  const number = (text: string) => (text.trim() === "" ? NaN : Number(text));
  return (
    <div className="usage-rules__quota">
      <table className="usage-rules" aria-label={`${title}: levels`}>
        <caption>
          {title}
          {percent !== undefined && (
            <span className="settings__hint">{Math.floor(percent)} % used now</span>
          )}
        </caption>
        <thead>
          <tr>
            <th scope="col">From %</th>
            <th scope="col">Max agents</th>
            {USAGE_ACTIONS.map((a) => (
              <th key={a.id} scope="col" title={a.name}>
                {a.head}
              </th>
            ))}
            <th scope="col">
              <span className="visually-hidden">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rules.rows.map((row, i) => (
            // By place: a row keeps its fields and the focus when its percent changes.
            <tr key={i} aria-current={row.from === now ? "true" : undefined}>
              <td>
                {i === 0 ? (
                  <span title="Always from 0 %">0</span>
                ) : (
                  <FieldInput
                    label={`${title}, level ${i + 1}: from percent`}
                    kind="number"
                    min={1}
                    max={100}
                    value={String(row.from)}
                    onSave={(v) => apply(setFrom(current(), i, number(v)), "the percent ")}
                  />
                )}
              </td>
              <td>
                <FieldInput
                  label={`${title}, from ${row.from} %: max agents`}
                  kind="number"
                  min={0}
                  max={USAGE_MAX_AGENTS}
                  value={String(row.maxAgents)}
                  onSave={(v) => apply(setMaxAgents(current(), i, number(v)), "max agents ")}
                />
              </td>
              {USAGE_ACTIONS.map((a) => (
                <td key={a.id} data-in-force={row.from >= rules[a.id] || undefined}>
                  <label title={`${a.name} from ${row.from} %`}>
                    <input
                      type="radio"
                      name={`${name}-${a.id}`}
                      aria-label={`${a.name} from ${row.from} %`}
                      checked={rules[a.id] === row.from}
                      onKeyDown={moveOnly}
                      onChange={() => void apply(choose(current(), a.id, row.from))}
                    />
                  </label>
                </td>
              ))}
              <td>
                {i > 0 && (
                  <Button
                    kind="icon"
                    aria-label={`${title}: remove the level from ${row.from} %`}
                    title="Remove this level"
                    onClick={() => {
                      const before = current();
                      void apply(removeRow(before, i));
                      setRemoved(before);
                    }}
                  >
                    ×
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {said && <StatusLine note={said} />}
      <div className="settings__actions">
        <Button onClick={() => void apply(addRow(current()))}>+ Add level</Button>
        {removed && (
          <Button onClick={() => void apply({ rules: removed })}>Undo the removal</Button>
        )}
        {!chosen && (
          <Button
            aria-expanded={asked}
            aria-label={`${title}: model and effort`}
            onClick={() => setAsked(!asked)}
          >
            Model and effort
          </Button>
        )}
      </div>
      {(asked || chosen) && (
        <RunsTable
          title={title}
          rules={rules}
          at={now}
          onChange={(edit) => {
            // The last choice taken away leaves the table where it is.
            setAsked(true);
            void apply(edit(current()));
          }}
        />
      )}
      <Row label="Stopped work after the reset">
        <Dropdown
          label={`${title}: stopped work after the reset`}
          value={rules.afterReset}
          options={AFTER}
          onChange={(afterReset) => void apply({ rules: { ...current(), afterReset } })}
        />
      </Row>
    </div>
  );
}

function UsageRulesForm({
  agent,
  rules,
  percents,
  onSave,
}: {
  /** Its name. */
  agent: string;
  rules: UsageRules;
  /** How much of each quota is used now, when known. */
  percents: Record<UsageQuota, number | undefined>;
  onSave(rules: UsageRules): Promise<SaveState>;
}) {
  const edits = useRuleEdits(rules, onSave);
  /** Both are one settings key: "Saved" stands at the one that was changed. */
  const [switched, setSwitched] = useState(false);
  const [levels, setLevels] = useState(false);
  const levelsId = useId();
  const put = (next: UsageRules, computer = false) => {
    setSwitched(computer);
    return edits.put(next);
  };
  return (
    <>
      <Row
        label="When the computer runs short"
        info={`Of memory or processor: ${LIMITED} start no new agents in any project. With almost no memory left, ${agent} saves and waits, the project you look at last.`}
        at={switched ? "claude.usageRules" : undefined}
      >
        <Dropdown
          label="When the computer runs short"
          value={rules.computer ? "enforce" : "off"}
          options={COMPUTER}
          onChange={(v) => void put({ ...edits.now(), computer: v !== "off" }, true)}
        />
      </Row>
      <Row label="When usage runs low" at={switched ? undefined : "claude.usageRules"}>
        <Dropdown
          label="When usage runs low"
          value={rules.mode}
          options={modes(agent)}
          onChange={(mode) => void put({ ...edits.now(), mode })}
        />
      </Row>
      {rules.mode !== "off" && (
        <>
          {QUOTAS.map((q) => (
            <p key={q.id} className="settings__hint usage-rules__words">
              {q.title}, {inWords(rules[q.id])}.
            </p>
          ))}
          <div className="settings__actions">
            <Button
              aria-expanded={levels}
              aria-controls={levels ? levelsId : undefined}
              onClick={() => setLevels(!levels)}
            >
              Change the levels
            </Button>
          </div>
        </>
      )}
      {rules.mode !== "off" && levels && (
        <div id={levelsId} className="usage-rules__quotas">
          {QUOTAS.map((q) => (
            <QuotaTable
              key={q.id}
              title={q.title}
              rules={rules[q.id]}
              percent={percents[q.id]}
              now={() => edits.now()[q.id]}
              onSave={(next) => put({ ...edits.now(), [q.id]: next })}
            />
          ))}
        </div>
      )}
    </>
  );
}

/** `projectId`: whose figures mark the level in force. */
export function UsageRulesView({
  services,
  projectId,
}: {
  services: Pick<SettingsViewServices, "store" | "write" | "usageControl">;
  projectId: string;
}) {
  const [status, setStatus] = useState<SaveStatus | null>(null);
  /** The rules before they were restored, until the next change. */
  const [replaced, setReplaced] = useState<UsageRules | null>(null);
  const claude = useStore(services.store, (s) => s.settings?.claude);
  const { name } = useAgent(projectId);
  const now = useStore(services.usageControl ?? NO_USAGE_CONTROL, (s) => s.byProject[projectId]);
  const save = useMemo(() => createAutosave(services), [services]);
  if (!claude) return <Loading className="documents__note" />;
  const put = (key: "claude.maxAgents" | "claude.usageRules", value: unknown) =>
    withState(
      (state, at) => setStatus({ state, at }),
      key,
      () => save(key, value),
    );
  return (
    <SaveStatusContext.Provider value={status}>
      <section
        className="settings usage-rules-view"
        data-view-place="page"
        aria-labelledby={`usage-rules-${projectId}`}
        data-settings-tab="usage-rules"
      >
        <h2 id={`usage-rules-${projectId}`} className="settings__title">
          Usage rules · all projects
        </h2>
        <Row label="Max agents" info={MAX_AGENTS_INFO} at="claude.maxAgents">
          <Dropdown
            label="Max agents"
            value={String(claude.maxAgents)}
            options={MAX_AGENTS_OPTIONS}
            onChange={(v) => void put("claude.maxAgents", maxAgentsOf(v))}
          />
        </Row>
        <UsageRulesForm
          agent={name}
          rules={claude.usageRules}
          percents={{
            fiveHour: now?.inForce.fiveHour?.percent,
            sevenDay: now?.inForce.sevenDay?.percent,
          }}
          onSave={(rules) => {
            setReplaced(null);
            return put("claude.usageRules", rules);
          }}
        />
        <div className="settings__actions">
          <Button
            onClick={() => {
              setReplaced(claude.usageRules);
              void put("claude.usageRules", null);
            }}
          >
            Restore default rules
          </Button>
          {replaced && (
            <Button
              onClick={() => {
                setReplaced(null);
                void put("claude.usageRules", replaced);
              }}
            >
              Undo the restore
            </Button>
          )}
        </div>
      </section>
    </SaveStatusContext.Provider>
  );
}
