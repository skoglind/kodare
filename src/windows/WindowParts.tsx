import { useEffect, useId, type ReactNode } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { SideProject } from "../ipc/types";
import { expires } from "../state/notices";
import { commandKey } from "../state/platform";
import { useNoticeExpiry } from "../state/useNoticeExpiry";
import { Button } from "../ui/common/Button";
import { Dropdown } from "../ui/common/Dropdown";
import { visible } from "../text/visible";
import type { WindowLink, WindowNotices } from "./secondaryWindow";

interface ProjectSwitcherProps {
  projects: readonly SideProject[];
  active: string | null;
  current: string | null;
  choose(projectId: string): void;
  summary(projectId: string): string;
  summaryClass?: string;
}

export function ProjectSwitcher(p: ProjectSwitcherProps) {
  const id = useId();
  if (p.projects.length === 0) return null;
  return (
    <>
      <span className="inbox__label" id={id}>
        Project
      </span>
      <Dropdown
        labelledBy={id}
        className="inbox__select"
        value={p.current ?? ""}
        onChange={p.choose}
        options={p.projects.map((project) => {
          const active = project.id === p.active ? " (active tab)" : "";
          return {
            value: project.id,
            label: `${visible(project.name)}${active}`,
            detail: p.summary(project.id),
          };
        })}
      />
      {p.current !== null && (
        <span className={`inbox__waiting${p.summaryClass ?? ""}`} role="status">
          {p.summary(p.current)}
        </span>
      )}
    </>
  );
}

interface WindowOption {
  on: boolean;
  set(on: boolean): void | Promise<void>;
}

function Check({ label, option }: { label: string; option: WindowOption }) {
  return (
    <label className="inbox__option">
      <input
        type="checkbox"
        checked={option.on}
        onChange={(e) => void option.set(e.target.checked)}
      />
      {label}
    </label>
  );
}

/** The same in every window beside the main one; `children` say which project it shows. */
export function WindowHead({
  title,
  follow,
  alwaysOnTop,
  refresh,
  children,
}: {
  title: string;
  /** For a window that can stay with one project. */
  follow?: WindowOption;
  alwaysOnTop: WindowOption;
  /**
   * For a followed folder: reads it again. A watch that cannot be placed (the inotify limit) or
   * tells nothing (a network folder) gives no error to show.
   */
  refresh?(): void;
  children?: ReactNode;
}) {
  return (
    <header className="inbox__bar">
      <div className="inbox__where">
        <h1 className="inbox__title">{title}</h1>
        {children}
        {refresh && (
          <Button kind="quiet" className="button--compact" onClick={refresh}>
            Refresh
          </Button>
        )}
      </div>
      <div className="inbox__options" role="group" aria-label="Window options">
        {follow && <Check label="Follow the active tab" option={follow} />}
        <Check label="Always on top" option={alwaysOnTop} />
      </div>
    </header>
  );
}

/** Ctrl+W wherever the focus is, also on the page itself after a dialog went. */
export function useCloseKey(win: StoreApi<{ close(): void }>): void {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // Cmd+W on macOS.
      if (commandKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        win.getState().close();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [win]);
}

/** `lasting` is shown while there is no notice. */
export function WindowMessage({
  win,
  lasting = null,
}: {
  win: StoreApi<WindowNotices>;
  lasting?: string | null;
}) {
  const notice = useStore(win, (s) => s.notice);
  const clear = () => win.setState({ notice: null });
  useNoticeExpiry(notice, clear);
  const text = notice?.text ?? lasting;
  if (text === null) return null;
  const info = notice !== null && expires(notice.level);
  const action = notice?.action;
  return (
    <p
      className={`inbox__notice selectable${info ? " inbox__notice--info" : ""}`}
      role={info ? "status" : "alert"}
    >
      {visible(text)}
      {action && (
        <Button
          onClick={() => {
            clear();
            action.run();
          }}
        >
          {action.label}
        </Button>
      )}
    </p>
  );
}

/** In place of the window's body until it is connected and a project is open. */
export function NothingToShow({ link, className }: { link: WindowLink; className: string }) {
  if (link.kind === "failed")
    return (
      <div className={className} role="alert">
        <p>Lost the connection to Kodare ({visible(link.message)}).</p>
        <p>Close this window and open it again.</p>
      </div>
    );
  return (
    <div className={className} role="status">
      {link.kind === "connecting" ? (
        <p>Connecting…</p>
      ) : (
        <p className={`${className}-title`}>No project open</p>
      )}
    </div>
  );
}
