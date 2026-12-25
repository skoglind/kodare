import { useEffect, useSyncExternalStore } from "react";
import type { ComputerUse, ComputerView } from "../ipc/types";
import { agentOf } from "../state/agents";
import {
  agentsText,
  kodareUse,
  otherMemory,
  percent,
  rowsOf,
  shortageText,
  type ComputerSource,
} from "../state/computer";
import { fileSize } from "../text/fileSize";
import { StatusBox } from "./StatusBox";

/** While the box is open. */
const OPEN_MS = 3_000;

type Projects = readonly { id: string; name: string }[];

export function ComputerField({
  source,
  projects,
  showProject,
}: {
  source: ComputerSource;
  projects: Projects;
  showProject?(projectId: string): void;
}) {
  const state = useSyncExternalStore(source.store.subscribe, source.store.getState);
  useEffect(() => source.show(), [source]);
  const c = state.data?.computer ?? null;
  if (!c) return null;

  const { memory, cpu } = kodareUse(c);
  const free = fileSize(c.available);
  const parts = [
    `Kodare ${percent((memory / c.total) * 100)} mem${cpu === null ? "" : `, ${percent(cpu)} CPU`}`,
    `${free} free`,
  ];
  const shortage = c.level === "fine" ? null : shortageText(c, projects);
  const title = [
    ...(shortage === null ? [] : [shortage]),
    `Kodare and its terminals use ${fileSize(memory)} of ${fileSize(c.total)} memory${cpu === null ? "" : ` and ${percent(cpu)} of the processor`}`,
    `${free} of memory is free`,
  ].join("\n");
  return (
    <StatusBox
      // Short of something, the field stays in a narrow window.
      fit={c.level === "fine" ? "computer" : "short"}
      className={`statusbar__computer statusbar__computer--${c.level}`}
      title={title}
      label="Memory and processor"
      content={c.terminals.length}
      box={(close) => (
        <>
          <Refresh source={source} />
          {shortage !== null && <p className="computer__shortage">{shortage}</p>}
          <MemoryBar computer={c} kodare={memory} />
          <UseTable
            computer={c}
            projects={projects}
            showProject={
              showProject &&
              ((projectId) => {
                close();
                showProject(projectId);
              })
            }
          />
        </>
      )}
    >
      {c.level !== "fine" && (
        <>
          <span aria-hidden="true">{"⚠︎ "}</span>
          <span className="visually-hidden">
            {c.resource === "memory" ? "Short of memory:" : "Processor overloaded:"}
          </span>{" "}
        </>
      )}
      {parts.join(" · ")}
    </StatusBox>
  );
}

function Refresh({ source }: { source: ComputerSource }) {
  useEffect(() => {
    source.trigger();
    const timer = setInterval(() => source.trigger(), OPEN_MS);
    return () => clearInterval(timer);
  }, [source]);
  return null;
}

function MemoryBar({ computer: c, kodare }: { computer: ComputerView; kodare: number }) {
  const other = otherMemory(c);
  const width = (bytes: number) => ({ width: `${Math.min(100, (bytes / c.total) * 100)}%` });
  return (
    <>
      <div className="computer__bar" aria-hidden="true">
        <span className="computer__part computer__part--kodare" style={width(kodare)} />
        <span className="computer__part computer__part--other" style={width(other)} />
      </div>
      <ul className="computer__legend">
        <li className="computer__key computer__key--kodare">Kodare {fileSize(kodare)}</li>
        <li className="computer__key computer__key--other">Other {fileSize(other)}</li>
        <li className="computer__key">Free {fileSize(c.available)}</li>
      </ul>
    </>
  );
}

function UseTable({
  computer: c,
  projects,
  showProject,
}: {
  computer: ComputerView;
  projects: Projects;
  showProject?(projectId: string): void;
}) {
  const rows = rowsOf(c, projects);
  const processor = rows.some((r) => r.cpu !== null);
  const figures = (u: ComputerUse) => (
    <>
      <td>{fileSize(u.memory)}</td>
      {processor && <td>{u.cpu === null ? "" : percent(u.cpu)}</td>}
    </>
  );
  return (
    <table className="computer__table">
      <thead>
        <tr>
          <th scope="col">
            <span className="visually-hidden">Used by</span>
          </th>
          <th scope="col">Memory</th>
          {processor && <th scope="col">CPU</th>}
        </tr>
      </thead>
      {rows.map((r) => (
        <tbody key={r.project ?? ""}>
          <tr>
            <th scope="row">
              {r.project !== null && showProject ? (
                <button
                  type="button"
                  className="computer__project"
                  title={`Show ${r.name}`}
                  onClick={() => showProject(r.project!)}
                >
                  {r.name}
                </button>
              ) : (
                r.name
              )}
            </th>
            {figures(r)}
          </tr>
          {r.terminals.map((t) => (
            <tr key={t.role} className="computer__terminal">
              <th scope="row">
                {t.role === "claude" ? agentOf(t.project).name : "Personal"}
                {agentsText(t) && <span className="computer__agents">{agentsText(t)}</span>}
              </th>
              {figures(t)}
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}
