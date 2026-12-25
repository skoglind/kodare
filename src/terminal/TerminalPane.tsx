// A terminal's view; its shell session is terminalSession.ts's and outlives it. It is never fitted while hidden: a
// hidden element measures 0×0, which would shrink the PTY. WebGL only while the project is visible: the browser
// allows few contexts.
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SearchAddon } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { Button } from "../ui/common/Button";
import { ConfirmCard } from "../ui/common/DialogCard";
import { useOtherSiteQuestion } from "../ui/documents/linkQuestion";
import { useToldWhenShown } from "../ui/announce";
import { ContextMenu } from "../ui/ContextMenu";
import { attachClipboard } from "./clipboard";
import { isShiftEnter, terminalKeyAction } from "./keys";
import { agentInfo, wordsOf } from "../state/agents";
import { keyText, keyTextFor, shortcutLabel } from "../state/shortcuts";
import {
  attachTerminalSession,
  type SessionIpc,
  type TerminalSessionProps,
  type WithheldResume,
} from "./terminalSession";
import type { Ipc } from "../ipc/commands";
import type {
  AgentId,
  AgentInfo,
  Interrupted,
  InterruptedChoice,
  OutdatedClaude,
  SessionStatus,
} from "../ipc/types";
import { toIpcError } from "../ipc/errors";
import { homeFolders, tildePath } from "../state/homeFolder";
import { answerStatusQuery } from "./programStatus";
import { minimumContrast, terminalTheme } from "./terminalTheme";
import { MONO_FONT, themeStore } from "../ui/appearance";
import { SHOW_END, TERMINAL_ACT, type TerminalAct } from "../ui/focusReturn";
import { visible } from "../text/visible";
import { attachLinks, type TerminalLinkTarget } from "./links";
import { HIGHLIGHT_LIMIT, TerminalFind } from "./TerminalFind";
import { asksTrust, type ProjectTrustStore } from "../state/projectTrust";
import { useTrusted } from "../ui/useTrusted";

export type TerminalIpc = SessionIpc &
  Pick<Ipc, "clipboardRead" | "clipboardWrite" | "worklogResumeLine">;

interface TerminalPaneProps extends TerminalSessionProps {
  title: string;
  fontSize: number;
  scrollback: number;
  ipc: TerminalIpc;
  zoomed: boolean;
  toggleZoom(): void;
  /** Without it links are not shown. */
  links?: TerminalLinks;
  /** Without it the project counts as untrusted. */
  trust: ProjectTrustStore;
}

export interface TerminalLinks {
  isFile(projectId: string, path: string): Promise<boolean>;
  open(projectId: string, target: TerminalLinkTarget): void;
}

interface PaneActions {
  copy(): void;
  paste(which: "clipboard" | "primary"): void;
  restart(): void;
  foreground(): SessionStatus["foreground"];
  choose(choice: InterruptedChoice): void;
  clear(): void;
  hasSelection(): boolean;
  find(): void;
}

/** `request` counts up to refocus the field. */
interface FindState {
  initial: string;
  request: number;
}

interface Withheld extends WithheldResume {
  sending: boolean;
}

/** It waits for an answer over the terminal, so it never resizes the PTY. */
function AnswerBar(props: { name: string; active: boolean; text: ReactNode; children: ReactNode }) {
  const bar = useRef<HTMLFieldSetElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  useToldWhenShown(bar, text, { shown: props.active });
  return (
    // The name is on a plain box around the row: see the rows in controls.css.
    <fieldset ref={bar} className="terminal-resume" aria-label={props.name} data-keeps-focus="">
      <div className="terminal-resume__row">
        <span ref={text} className="terminal-resume__text">
          {props.text}
        </span>
        {props.children}
      </div>
    </fieldset>
  );
}

const DismissBar = ({ onDismiss }: { onDismiss(): void }) => (
  <Button kind="icon" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
    ×
  </Button>
);

/**
 * For a resume line withheld in an untrusted project. Trusting the project does not reach the Claude Code that already
 * runs, so the bar stays then.
 */
function ResumeBar(props: {
  active: boolean;
  agent: string;
  sending: boolean;
  /** It was not when this session started. */
  trusted: boolean;
  onResume(): void;
  /** Without it there is nothing that asks. */
  onTrust?(): void;
  onDismiss(): void;
}) {
  return (
    <AnswerBar
      name="Worklog resume"
      active={props.active}
      text={
        props.trusted
          ? `${props.agent} started before you trusted this project and has not read the worklog.`
          : `This project is not trusted, so ${props.agent} has not read the worklog.`
      }
    >
      <Button
        busy={props.sending}
        title={`${props.agent} reads the worklog, tells you where the work stopped and waits for you. It is the project's own text: choose this if you know who wrote it.`}
        onClick={props.onResume}
      >
        {props.sending ? "Asking…" : "Read the worklog"}
      </Button>
      {!props.trusted && props.onTrust && <Button onClick={props.onTrust}>Trust…</Button>}
      <DismissBar onDismiss={props.onDismiss} />
    </AnswerBar>
  );
}

/** The agent was killed; its shell waits below until the user chose. */
function InterruptedBar(props: {
  active: boolean;
  agent: string;
  working: boolean;
  onChoose(choice: InterruptedChoice): void;
}) {
  return (
    <AnswerBar
      name="Interrupted session"
      active={props.active}
      text={
        props.working
          ? `${props.agent} was ended in the middle of its work.`
          : `${props.agent} was ended without being closed.`
      }
    >
      <Button kind="primary" onClick={() => props.onChoose("goOn")}>
        Continue
      </Button>
      <Button onClick={() => props.onChoose("fresh")}>Start fresh</Button>
    </AnswerBar>
  );
}

/** It runs without Kodare's hooks. */
function OutdatedBar(props: {
  active: boolean;
  agent: AgentInfo;
  version: OutdatedClaude;
  onRestart(): void;
  onDismiss(): void;
}) {
  return (
    <AnswerBar
      name={`Old ${props.agent.name}`}
      active={props.active}
      text={
        <>
          {props.agent.name} {props.version.version} is too old: Kodare needs {props.version.needed}
          . Run <code className="selectable">{wordsOf(props.agent).update}</code>, then restart.
        </>
      }
    >
      <Button onClick={props.onRestart}>Restart shell</Button>
      <DismissBar onDismiss={props.onDismiss} />
    </AnswerBar>
  );
}

/** The selection, when it is one short line. */
function findSeed(selection: string): string {
  return selection.length > 0 && selection.length <= 200 && !/[\r\n]/.test(selection)
    ? selection
    : "";
}

/**
 * Draws all rows at once: a resize clears xterm's canvas and its own redraw waits for the next frame, which
 * flickers during a splitter drag. Uses xterm's private render service, as the fit addon does; without it the
 * debounced redraw still follows.
 */
function renderNow(t: Terminal): void {
  type Core = {
    _core?: { _renderService?: { _renderRows?: (start: number, end: number) => void } };
  };
  try {
    (t as unknown as Core)._core?._renderService?._renderRows?.(0, t.rows - 1);
  } catch {
    // The debounced redraw follows.
  }
}

/** A hidden element measures 0×0. */
function canFit(width: number, height: number): boolean {
  return width > 0 && height > 0;
}

/**
 * The home folder as `~`, control and invisible characters made visible. `shell`, the shell's own folder
 * (absolute, anywhere), wins over the recorded `cwd`.
 */
function headerDir(
  root: string | undefined,
  cwd: string | null,
  homes: readonly string[] = homeFolders(),
  shell: string | null = null,
): string {
  const rel = cwd ?? ".";
  const dir = shell ?? (!root ? rel : rel === "." ? root : `${root}/${rel}`);
  return visible(tildePath(dir, homes).replace(/[\x00-\x1f\x7f-\x9f]/g, "?"));
}

/** `dir`: where the running shell is, also outside the project; without it the recorded folder. */
export function TerminalHeader(props: {
  title: string;
  root?: string;
  cwd: string | null;
  dir?: string | null;
}) {
  return (
    <div className="terminal__header">
      <span className="terminal__name">{props.title}</span>
      <span className="terminal__dir">
        {headerDir(props.root, props.cwd, undefined, props.dir)}
      </span>
    </div>
  );
}

export function TerminalPane(props: TerminalPaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const webgl = useRef<WebglAddon | null>(null);
  /** Also after a font change, which changes the cell size. */
  const refit = useRef<(() => void) | null>(null);
  const actions = useRef<PaneActions | null>(null);
  const restartAsked = useRef(() => {});
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The program that a restart would end; null: not asked. */
  const [ends, setEnds] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<AgentId>("claude");
  const agent = agentInfo(agentId);
  const search = useRef<SearchAddon | null>(null);
  const [find, setFind] = useState<FindState | null>(null);
  const [withheld, setWithheld] = useState<Withheld | null>(null);
  const [interrupted, setInterrupted] = useState<Interrupted | null>(null);
  const [outdated, setOutdated] = useState<OutdatedClaude | null>(null);
  /** Null: not known yet. */
  const [shellDir, setShellDir] = useState<string | null>(null);
  const trusted = useTrusted(props.trust, props.projectId);
  const trustOpen = useStore(
    props.trust,
    (s) => s.byProject[props.projectId]?.kind === "loading" || asksTrust(s, props.projectId),
  );
  const finding = useRef(false);
  finding.current = find !== null;
  const latest = useRef(props);
  latest.current = props;
  const otherSite = useOtherSiteQuestion(
    async (url) => latest.current.links?.open(props.projectId, { kind: "url", url }),
    props.notify,
    () => term.current?.focus(),
  );
  const asks = useRef(otherSite.ask);
  asks.current = otherSite.ask;
  const theme = useStore(themeStore, (s) => s.theme);
  const colours = useStore(themeStore, (s) => s.colours);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const { projectId, ipc, scrollback, fontSize } = latest.current;
    const t = new Terminal({
      fontFamily: MONO_FONT,
      cursorStyle: "block",
      cursorBlink: !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
      fontSize,
      scrollback,
      theme: terminalTheme(),
      minimumContrastRatio: minimumContrast(themeStore.getState().theme),
      // The search addon's decorations are proposed API to xterm.
      allowProposedApi: true,
    });
    // An emoji takes two cells, as the programs count; xterm's own table says one.
    t.loadAddon(new Unicode11Addon());
    t.unicode.activeVersion = "11";
    answerStatusQuery(t);
    const fit = new FitAddon();
    t.loadAddon(fit);
    const finder = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT });
    t.loadAddon(finder);
    search.current = finder;
    t.open(el);
    term.current = t;

    const onAgent = (id: AgentId) => {
      setAgentId(id);
      latest.current.onAgent?.(id);
    };
    const report = (what: string, e: unknown) =>
      latest.current.notify(`${what}: ${toIpcError(e).message}`);
    const session = attachTerminalSession(t, () => ({ ...latest.current, onAgent }), {
      withheld: (resume) => setWithheld(resume && { ...resume, sending: false }),
      interrupted: setInterrupted,
      outdated: setOutdated,
      shellDir: setShellDir,
      restored: () => refit.current?.(),
      report,
    });

    const measure = () => {
      const r = el.getBoundingClientRect();
      if (!canFit(r.width, r.height) || session.restoring()) return;
      const [cols, rows] = [t.cols, t.rows];
      fit.fit();
      // Drawn at once, so a splitter drag shows no blank frame.
      if (t.cols !== cols || t.rows !== rows) renderNow(t);
    };
    refit.current = measure;
    measure();
    // Also in a hidden project: at xterm's default size until the pane is first shown.
    session.begin();

    const clipboard = attachClipboard(t, el, {
      ipc,
      promptKeys: session.promptKeys,
      send: session.send,
      finding: () => finding.current,
      report,
      inform: (text) => latest.current.notify(text),
    });
    t.attachCustomKeyEventHandler((e) => {
      const newline = isShiftEnter(e) && session.promptKeys()?.newline;
      if (newline) {
        if (e.type === "keydown") {
          e.preventDefault();
          session.send(newline);
        }
        return false;
      }
      const action = terminalKeyAction(e, t.hasSelection());
      if (!action) return true;
      if (e.type === "keydown") {
        e.preventDefault();
        if (action === "find") actions.current?.find();
        else if (action === "copy") {
          clipboard.copy();
          // The next Ctrl+C interrupts again.
          if (!e.shiftKey) t.clearSelection();
        } else if (action === "contextPaste") clipboard.contextPaste();
        else clipboard.paste("clipboard");
      }
      return false;
    });

    let detachLinks = () => {};
    if (latest.current.links)
      detachLinks = attachLinks(t, {
        root: () => latest.current.root,
        cwd: session.cwd,
        isFile: (path) => latest.current.links?.isFile(projectId, path) ?? Promise.resolve(false),
        open: (target) => latest.current.links?.open(projectId, target),
        ask: (url) => asks.current?.(url),
        refuse: (reason) => latest.current.notify(`Could not follow the link: ${reason}`),
        hint: (text) => {
          if (text === null) el.removeAttribute("title");
          else el.title = text;
        },
      });
    // Never xterm's own OSC 8 handling (a confirm() and window.open).
    else t.options.linkHandler = { activate: () => undefined };

    actions.current = {
      copy: clipboard.copy,
      paste: clipboard.paste,
      find: () =>
        setFind((f) => ({
          initial: f?.initial ?? findSeed(t.getSelection()),
          request: (f?.request ?? 0) + 1,
        })),
      clear: session.clear,
      hasSelection: () => t.hasSelection(),
      restart: session.restart,
      foreground: session.foreground,
      choose: session.choose,
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const showEnd = () => t.scrollToBottom();
    el.addEventListener(SHOW_END, showEnd);
    const act = (e: Event) => {
      if ((e as CustomEvent<TerminalAct>).detail === "restart") restartAsked.current();
      else {
        session.clear();
        t.focus();
      }
    };
    el.addEventListener(TERMINAL_ACT, act);

    return () => {
      el.removeEventListener(SHOW_END, showEnd);
      el.removeEventListener(TERMINAL_ACT, act);
      session.dispose();
      observer.disconnect();
      clipboard.dispose();
      detachLinks();
      search.current = null;
      refit.current = null;
      actions.current = null;
      webgl.current = null;
      term.current = null;
      t.dispose();
    };
  }, []);

  useEffect(() => {
    const t = term.current;
    if (!t) return;
    if (props.active && !webgl.current) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          if (webgl.current === addon) webgl.current = null;
        });
        t.loadAddon(addon);
        webgl.current = addon;
      } catch {
        webgl.current = null; // DOM renderer
      }
    } else if (!props.active && webgl.current) {
      webgl.current.dispose();
      webgl.current = null;
    }
  }, [props.active]);

  useEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.fontSize = props.fontSize;
    t.options.scrollback = props.scrollback;
    // For E2E: the WebGL renderer draws no text in the DOM.
    if (host.current) host.current.dataset.fontSize = String(t.options.fontSize);
    refit.current?.();
  }, [props.fontSize, props.scrollback]);

  useEffect(() => {
    term.current?.textarea?.setAttribute("aria-label", `${props.title} terminal`);
  }, [props.title]);

  // `<html>` has the new palette before the store changes, so xterm reads it here.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.theme = terminalTheme();
    t.options.minimumContrastRatio = minimumContrast(theme);
    // For E2E, as above.
    if (host.current) host.current.dataset.theme = theme;
  }, [theme, colours]);

  const a = actions.current;
  const askRestart = () => {
    const runs = actions.current?.foreground();
    if (runs === "claude") setEnds(agent.name);
    else if (runs === "other") setEnds("A program");
    else {
      actions.current?.restart();
      term.current?.focus();
    }
  };
  restartAsked.current = askRestart;
  return (
    <>
      <TerminalHeader title={props.title} root={props.root} cwd={props.cwd} dir={shellDir} />
      {/* The find bar floats over the terminal: opening it never resizes the PTY. */}
      <div className="terminal__body">
        <div
          ref={host}
          className="terminal__xterm"
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY });
          }}
        />
        {interrupted && (
          <InterruptedBar
            active={props.active}
            agent={agent.name}
            working={interrupted.working}
            onChoose={(choice) => {
              actions.current?.choose(choice);
              term.current?.focus();
            }}
          />
        )}
        {outdated && (
          <OutdatedBar
            active={props.active}
            agent={agent}
            version={outdated}
            onRestart={askRestart}
            onDismiss={() => {
              setOutdated(null);
              term.current?.focus();
            }}
          />
        )}
        {withheld && agent.abilities.told && !trustOpen && !interrupted && !outdated && (
          <ResumeBar
            active={props.active}
            agent={agent.name}
            sending={withheld.sending}
            trusted={trusted}
            onTrust={() => props.trust.getState().ask(props.projectId)}
            onResume={() => {
              const w = withheld;
              const worklog = latest.current.worklog;
              if (!worklog || w.sending) return;
              setWithheld({ ...w, sending: true });
              const { ipc, projectId } = latest.current;
              // The AI workspace may have been switched since the session started.
              ipc
                .worklogResumeLine(projectId, w.cwd)
                .then((line) => worklog.resume(w.sessionId, line))
                .then(
                  () => setWithheld((cur) => (cur?.sessionId === w.sessionId ? null : cur)),
                  (e: unknown) => {
                    setWithheld((cur) =>
                      cur?.sessionId === w.sessionId ? { ...cur, sending: false } : cur,
                    );
                    latest.current.notify(
                      `Could not ask ${agent.name} to read the worklog: ${toIpcError(e).message}`,
                    );
                  },
                );
            }}
            onDismiss={() => {
              setWithheld(null);
              term.current?.focus();
            }}
          />
        )}
        {find && search.current && (
          <TerminalFind
            search={search.current}
            initial={find.initial}
            request={find.request}
            theme={theme}
            onClose={() => {
              setFind(null);
              term.current?.focus();
            }}
          />
        )}
      </div>
      {ends !== null && a && (
        <ConfirmCard
          modal
          tone="danger"
          title="Restart the shell and end what runs?"
          confirm="Restart"
          onConfirm={() => {
            setEnds(null);
            a.restart();
            term.current?.focus();
          }}
          onCancel={() => {
            setEnds(null);
            term.current?.focus();
          }}
        >
          <p>{ends} runs in this terminal. The restart ends it.</p>
        </ConfirmCard>
      )}
      {otherSite.dialog}
      {menu && a && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`${props.title} terminal`}
          back={null}
          onClose={() => {
            setMenu(null);
            // The menu took the focus from the terminal.
            term.current?.focus();
          }}
          items={[
            {
              label: "Copy",
              hint: keyText("Mod+C"),
              disabled: !a.hasSelection(),
              onSelect: a.copy,
            },
            {
              label: "Paste",
              hint: keyTextFor("Mod+Shift+V", "Mod+V"),
              onSelect: () => a.paste("clipboard"),
            },
            { label: "Find…", hint: keyTextFor("Mod+Shift+F", "Mod+F"), onSelect: a.find },
            {
              label: props.zoomed ? "Restore split" : "Zoom",
              hint: shortcutLabel("zoomTerminal") || undefined,
              onSelect: props.toggleZoom,
            },
            { label: "Restart shell", onSelect: askRestart },
            { label: "Clear", onSelect: a.clear },
          ]}
        />
      )}
    </>
  );
}
