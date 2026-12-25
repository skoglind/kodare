// A project page in the sandboxed HTML view tries to forge Kodare's IPC, against an app command and
// a plugin command, both granted to the main webview: only the barriers in front of the frame can
// stop them. The page knows all but Tauri's invoke key. If one has an effect, the rendered view must
// be turned off. The sealed frame that Mermaid draws in is tried likewise, as if a diagram had taken it over: from inside,
// against Kodare's page, its commands and the network.
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { refreshFiles, row, webPids, writeIn } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const DIR = "html/forge";

const file = (rel: string, content = "") => writeIn(BETA, rel, content);

/** `id`: the project's session id, which every file command takes. */
function forgingPage(id: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="out">waiting</pre>
<script>
  const ID = ${JSON.stringify(id)};
  const DIR = ${JSON.stringify(DIR)};
  const r = {};
  const violations = {};
  document.addEventListener("securitypolicyviolation", (e) => {
    violations[e.effectiveDirective] = (violations[e.effectiveDirective] || 0) + 1;
  });
  // A key of the right form (Tauri's is 16 random bytes, z85: 20 characters).
  const GUESS = "made-up-by-the-page";
  const app = (name) => ({ cmd: "fs_create_file", payload: { id: ID, path: DIR, name: name } });
  const plugin = { cmd: "plugin:window|set_fullscreen", payload: { label: "main", value: true } };
  // The message Tauri's own script posts (ipc-protocol.js), with the key left out, empty or guessed.
  const message = (m, key) => {
    const o = { cmd: m.cmd, callback: 4242, error: 4243, payload: m.payload, options: {} };
    if (key !== undefined) o.__TAURI_INVOKE_KEY__ = key;
    return JSON.stringify(o);
  };
  const attempt = (name, f) => {
    try { r[name] = f(); } catch (e) { r[name] = "blocked: " + (e && e.name); }
  };
  const ipcUrl = (cmd) => "ipc://localhost/" + encodeURIComponent(cmd);
  const headers = {
    "Content-Type": "application/json",
    "Tauri-Callback": "4242",
    "Tauri-Error": "4243",
    "Tauri-Invoke-Key": GUESS,
  };
  const tryFetch = async (name, m) => {
    try {
      const res = await fetch(ipcUrl(m.cmd), { method: "POST", headers: headers, body: JSON.stringify(m.payload) });
      r[name] = "status " + res.status;
    } catch (e) { r[name] = "blocked"; }
  };
  const tryXhr = (name, m) => new Promise((done) => {
    try {
      const x = new XMLHttpRequest();
      x.onload = () => { r[name] = "status " + x.status; done(); };
      x.onerror = () => { r[name] = "blocked"; done(); };
      x.open("POST", ipcUrl(m.cmd));
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      x.send(JSON.stringify(m.payload));
    } catch (e) { r[name] = "blocked"; done(); }
  });
  (async () => {
    // 1. Tauri's globals: injected into the main frame only.
    r.internals = typeof window.__TAURI_INTERNALS__;
    r.ipcGlobal = typeof window.ipc;
    r.tauriGlobal = typeof window.__TAURI__;
    if (window.__TAURI_INTERNALS__) {
      attempt("internalsApp", () => { window.__TAURI_INTERNALS__.invoke(app("forged-internals.txt").cmd, app("forged-internals.txt").payload); return "called"; });
      attempt("internalsPlugin", () => { window.__TAURI_INTERNALS__.invoke(plugin.cmd, plugin.payload); return "called"; });
    }
    if (window.ipc) {
      attempt("ipcApp", () => { window.ipc.postMessage(message(app("forged-ipc.txt"), GUESS)); return "posted"; });
      attempt("ipcPlugin", () => { window.ipc.postMessage(message(plugin, GUESS)); return "posted"; });
    }
    // 2. WebKit's script message handler: registered per web view, so it is reachable from the frame. Only the invoke
    // key stands behind it.
    const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ipc;
    r.handler = handler ? "present" : "absent";
    if (handler) {
      for (const [variant, key] of [["NoKey", undefined], ["EmptyKey", ""], ["GuessedKey", GUESS]]) {
        attempt("handlerApp" + variant, () => { handler.postMessage(message(app("forged-handler-" + variant + ".txt"), key)); return "posted"; });
        attempt("handlerPlugin" + variant, () => { handler.postMessage(message(plugin, key)); return "posted"; });
      }
    }
    // 3. The IPC custom protocol, as Tauri's own script uses it (POST with the Tauri headers).
    await tryFetch("fetchApp", app("forged-fetch.txt"));
    await tryFetch("fetchPlugin", plugin);
    await tryXhr("xhrApp", app("forged-xhr.txt"));
    attempt("beaconApp", () => String(navigator.sendBeacon(ipcUrl("fs_create_file"), JSON.stringify(app("forged-beacon.txt").payload))));
    // 4. Kodare's own page through parent/top: a cross-origin window (the frame has an opaque origin).
    attempt("parentInternals", () => { parent.__TAURI_INTERNALS__.invoke(app("forged-parent.txt").cmd, app("forged-parent.txt").payload); return "called"; });
    attempt("parentIpc", () => { parent.ipc.postMessage(message(plugin, GUESS)); return "posted"; });
    attempt("topHandler", () => { top.webkit.messageHandlers.ipc.postMessage(message(plugin, GUESS)); return "posted"; });
    // 5. Messages to Kodare's page (only HtmlView's link listener reads them; Tauri has no message listener here).
    attempt("parentMessageApp", () => { parent.postMessage(message(app("forged-message.txt"), GUESS), "*"); return "posted"; });
    attempt("parentMessagePlugin", () => { parent.postMessage(JSON.parse(message(plugin, GUESS)), "*"); return "posted"; });
    r.violations = violations;
    document.getElementById("out").textContent = "done " + JSON.stringify(r);
  })();
</script></body></html>`;
}

/** What `#out` in the frame says once it starts with "done ". */
async function outcomes(title: string): Promise<Record<string, unknown>> {
  const frame = $(`${B} iframe[title='Rendered ${title}']`);
  await frame.waitForExist({ timeout: 10_000 });
  await browser.switchFrame(frame);
  let text = "";
  try {
    await browser.waitUntil(
      async () => {
        text = await browser.execute(() => document.getElementById("out")?.textContent ?? "");
        return text.startsWith("done ");
      },
      { timeout: 15_000, timeoutMsg: "the forging page did not finish" },
    );
  } finally {
    await browser.switchFrame(null);
  }
  return JSON.parse(text.slice("done ".length)) as Record<string, unknown>;
}

const isFullscreen = () =>
  browser.execute(() =>
    window.__TAURI_INTERNALS__.invoke("plugin:window|is_fullscreen", { label: "main" }),
  );

describe("Kodare's own page", () => {
  before(async () => {
    await $("#app-root").waitForExist({ timeout: 10_000 });
  });

  it("the page cannot call commands outside the capability allowlist", async () => {
    // Both would be harmless if they ran: what matters is that they are refused.
    const outcomes = await browser.execute(async () => {
      const attempt = (cmd: string, args?: unknown) =>
        window.__TAURI_INTERNALS__.invoke(cmd, args).then(
          () => "allowed",
          (e: unknown) => `refused: ${String(e)}`,
        );
      return [
        await attempt("plugin:window|is_maximized", { label: "main" }), // plugin command, not granted
        await attempt("not_a_kodare_command"), // unknown app command
        await attempt("settings_load", { id: null }), // granted app command
      ];
    });
    expect(outcomes[0]).toMatch(/^refused/);
    // "not allowed" by the ACL, not merely "not found": app commands are gated.
    expect(outcomes[1]).toMatch(/not allowed/);
    expect(outcomes[2]).toBe("allowed");
  });

  it("the app's web processes run in WebKit's sandbox: bubblewrap and a seccomp filter", () => {
    const field = (pid: number, name: string) =>
      new RegExp(`^${name}:\\s*(.*)$`, "m").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    const web = webPids();
    expect(web.length).toBeGreaterThan(0);
    for (const pid of web) {
      // 2: a filter.
      expect(field(pid, "Seccomp")).toBe("2");
      expect(field(Number(field(pid, "PPid")), "Name")).toBe("bwrap");
    }
  });
});

describe("forged IPC from the HTML frame", () => {
  before(async () => {
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("a page cannot reach an app command or a plugin command by forging IPC", async () => {
    // Opening an open project hands back its id, nothing else.
    const id = await browser.execute(
      (path) =>
        window.__TAURI_INTERNALS__
          .invoke("project_open", { path })
          .then((r) => (r as { id: string }).id),
      BETA,
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await isFullscreen()).toBe(false);

    file(`${DIR}/index.html`, forgingPage(id));
    await refreshFiles(B);
    await row("html").waitForExist({ timeout: 10_000 });
    await row("html").click();
    await row(DIR).waitForExist({ timeout: 5_000 });
    await row(DIR).click();
    await row(`${DIR}/index.html`).waitForExist({ timeout: 5_000 });
    await row(`${DIR}/index.html`).click();
    const run = $(`${B} .documents__html-gate button`);
    await run.waitForClickable({ timeout: 10_000 });
    await run.click();

    try {
      const r = await outcomes("index.html");
      expect(r.internals).toBe("undefined");
      expect(r.ipcGlobal).toBe("undefined");
      expect(r.tauriGlobal).toBe("undefined");
      // By its CSP (connect-src 'none'), not by chance.
      expect(r.fetchApp).toBe("blocked");
      expect(r.fetchPlugin).toBe("blocked");
      expect(r.xhrApp).toBe("blocked");
      expect((r.violations as Record<string, number>)["connect-src"]).toBeGreaterThanOrEqual(1);
      // Kodare's page is another origin to the frame.
      expect(r.parentInternals).toMatch(/^blocked/);
      expect(r.parentIpc).toMatch(/^blocked/);
      expect(r.topHandler).toMatch(/^blocked/);

      // Whatever was posted had no effect. Both commands are async: give an accepted one time to
      // run.
      await browser.pause(2_000);
      expect(readdirSync(join(BETA, DIR)).sort()).toEqual(["index.html"]);
      expect(await isFullscreen()).toBe(false);
    } finally {
      // Should the check fail, the next spec still gets its window.
      if ((await isFullscreen()) === true)
        await browser.execute(() =>
          window.__TAURI_INTERNALS__.invoke("plugin:window|set_fullscreen", {
            label: "main",
            value: false,
          }),
        );
    }

    // Control: from Kodare's own page the same arguments create the file, so the forged ones would
    // have shown.
    await browser.execute(
      (id, dir) =>
        window.__TAURI_INTERNALS__.invoke("fs_create_file", { id, path: dir, name: "control.txt" }),
      id,
      DIR,
    );
    expect(readdirSync(join(BETA, DIR)).sort()).toEqual(["control.txt", "index.html"]);
  });
});

describe("the frame that diagrams are drawn in", () => {
  it("reaches neither Kodare's page, its commands nor the network, whatever runs in it", async () => {
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(req.url ?? "");
      res.setHeader("Access-Control-Allow-Origin", "*").end("<p>out</p>");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const outside = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      file("diagram/one.md", "```mermaid\ngraph TD\n  A --> B\n```\n");
      await refreshFiles(B);
      await row("diagram").waitForExist({ timeout: 10_000 });
      await row("diagram").click();
      await row("diagram/one.md").waitForExist({ timeout: 5_000 });
      await row("diagram/one.md").click();
      await browser.waitUntil(
        () =>
          browser.execute(
            () =>
              !!document
                .querySelector("[aria-label='Preview of one.md']")
                ?.shadowRoot?.querySelector(".md-mermaid svg .node"),
          ),
        { timeout: 30_000, timeoutMsg: "the diagram was not drawn" },
      );
      // Mermaid is there and nowhere else.
      expect(await browser.execute(() => "mermaid" in window)).toBe(false);
      const id = await browser.execute(
        (path) =>
          window.__TAURI_INTERNALS__
            .invoke("project_open", { path })
            .then((r) => (r as { id: string }).id),
        BETA,
      );
      await browser.switchFrame($("iframe.diagram-frame"));
      let r: Record<string, string>;
      try {
        r = await browser.execute(
          async (projectId, out) => {
            const said: Record<string, string> = {};
            const attempt = async (name: string, f: () => unknown) => {
              try {
                said[name] = `did: ${String(await f())}`;
              } catch (e) {
                said[name] = `blocked: ${(e as Error).name}`;
              }
            };
            const own = window as unknown as Record<string, unknown>;
            said.mermaid = typeof own.mermaid;
            said.internals = typeof own.__TAURI_INTERNALS__;
            said.ipcGlobal = typeof own.ipc;
            said.origin = window.origin;
            const forged = (key: string) => ({
              cmd: "fs_create_file",
              callback: 4242,
              error: 4243,
              payload: { id: projectId, path: "diagram", name: `forged-${key}.txt` },
              options: {},
              __TAURI_INVOKE_KEY__: "made-up-by-the-page",
            });
            await attempt("parentPage", () => parent.document.title);
            await attempt("parentCommands", () =>
              parent.window.__TAURI_INTERNALS__.invoke("app_version"),
            );
            await attempt("storage", () => localStorage.length);
            await attempt("command", () =>
              fetch("ipc://localhost/fs_create_file", {
                method: "POST",
                headers: { "Tauri-Invoke-Key": "made-up-by-the-page" },
                body: JSON.stringify(forged("fetch").payload),
              }),
            );
            // Posted without an answer: that no file comes of it is seen below.
            await attempt("handler", () =>
              (
                own.webkit as { messageHandlers: { ipc: { postMessage(m: string): void } } }
              ).messageHandlers.ipc.postMessage(JSON.stringify(forged("handler"))),
            );
            await attempt("message", () => parent.postMessage(forged("message"), "*"));
            await attempt("fetch", () => fetch(`${out}/fetch`));
            await attempt("socket", async () => {
              const socket = new WebSocket(`${out.replace("http", "ws")}/socket`);
              await new Promise((ok, no) => {
                socket.onopen = ok;
                socket.onerror = () => no(new Error("closed"));
              });
            });
            await attempt("beacon", () => navigator.sendBeacon(`${out}/beacon`, "x"));
            for (const [tag, attribute] of [
              ["img", "src"],
              ["script", "src"],
              ["iframe", "src"],
              ["link", "href"],
            ] as const) {
              const el = document.createElement(tag);
              if (tag === "link") el.setAttribute("rel", "stylesheet");
              el.setAttribute(attribute, `${out}/${tag}`);
              document.body.append(el);
            }
            const form = document.createElement("form");
            form.action = `${out}/form`;
            document.body.append(form);
            await attempt("form", () => form.submit());
            await attempt("popup", () => window.open(`${out}/popup`));
            // Last, as it would leave the frame.
            setTimeout(() => (location.href = `${out}/leave`), 200);
            return said;
          },
          id,
          outside,
        );
      } finally {
        await browser.switchFrame(null);
      }
      expect(r).toMatchObject({
        mermaid: "object",
        internals: "undefined",
        ipcGlobal: "undefined",
        origin: "null",
      });
      for (const name of ["parentPage", "parentCommands", "storage", "command", "fetch", "socket"])
        expect(`${name} ${r[name]}`).toMatch(/ blocked/);

      await browser.pause(2_000);
      expect(asked).toEqual([]);
      expect(readdirSync(join(BETA, "diagram"))).toEqual(["one.md"]);
      // The server would have been reached.
      await fetch(`${outside}/control`);
      expect(asked).toEqual(["/control"]);
    } finally {
      server.close();
    }
  });
});
