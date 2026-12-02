// Security check M3-02-IPC (BL-01, T-INV-09; F-M4-S-01): a project page in the rendered HTML view tries to forge
// Kodare's IPC from inside its sandboxed frame, against one app command (`fs_create_file`, which would create a file in
// the project) and one plugin command (`plugin:window|set_fullscreen`, which would make the window fullscreen). Both
// are granted to the main webview, so only the barriers in front of the frame can stop them.
//
// The page knows everything an attacker could know except Tauri's invoke key: the project's session id (written into
// the page by this spec), the command names and the argument shapes. It tries every route from the frame and records
// each outcome in `#out`; the spec reads it, waits, and then checks that nothing took effect: no forged file exists and
// the window is not fullscreen. A control from Kodare's own page with the same arguments does create its file, so the
// arguments were right and the check would have seen an effect. Expected outcome and method: architecture.md, section
// "IPC exposure". Any effect → the stop condition there applies (disable the rendered view until T-M9-00b).
//
// The app starts with alpha and beta (wdio.conf.ts); this spec works in beta's `html/forge/` folder (untrusted
// project: the page runs after "Run page").
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refreshFiles } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const row = (path: string) => $(`${TREE} [data-path='${path}']`);
const DIR = "html/forge";

function file(rel: string, content = "") {
  const path = join(BETA, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/** The forging page. `id` is the project's session id, which every file command takes. */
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
  const GUESS = "0123456789abcdefABCD";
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

/** Waits for `#out` in the rendered frame to start with "done " and returns the recorded outcomes. */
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
  console.log(`[M3-02-IPC] ${text}`);
  return JSON.parse(text.slice("done ".length)) as Record<string, unknown>;
}

const isFullscreen = () =>
  browser.execute(() =>
    window.__TAURI_INTERNALS__.invoke("plugin:window|is_fullscreen", { label: "main" }),
  );

describe("M3-02-IPC: forged IPC from the HTML frame (BL-01, F-M4-S-01)", () => {
  before(async () => {
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("a page cannot reach an app command or a plugin command by forging IPC", async () => {
    // The session id, as an attacker would need it (opening an open project hands back its id, nothing else).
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
      // Tauri's globals are not in the frame.
      expect(r.internals).toBe("undefined");
      expect(r.ipcGlobal).toBe("undefined");
      expect(r.tauriGlobal).toBe("undefined");
      // The IPC protocol is closed to the page by its CSP (connect-src 'none'), not by chance.
      expect(r.fetchApp).toBe("blocked");
      expect(r.fetchPlugin).toBe("blocked");
      expect(r.xhrApp).toBe("blocked");
      expect((r.violations as Record<string, number>)["connect-src"]).toBeGreaterThanOrEqual(1);
      // Kodare's page is another origin to the frame.
      expect(r.parentInternals).toMatch(/^blocked/);
      expect(r.parentIpc).toMatch(/^blocked/);
      expect(r.topHandler).toMatch(/^blocked/);

      // Whatever was posted (the message handler, messages to the parent): no effect. Give an accepted command time
      // to run (both are async in the backend).
      await browser.pause(2_000);
      expect(readdirSync(join(BETA, DIR)).sort()).toEqual(["index.html"]);
      expect(await isFullscreen()).toBe(false);
    } finally {
      // Should the check ever fail on the plugin command, leave the window as the next spec expects it.
      if ((await isFullscreen()) === true)
        await browser.execute(() =>
          window.__TAURI_INTERNALS__.invoke("plugin:window|set_fullscreen", {
            label: "main",
            value: false,
          }),
        );
    }

    // Control: the same app command with the same arguments, from Kodare's own page (which has the invoke key),
    // creates its file, so the forged ones would have shown.
    await browser.execute(
      (id, dir) =>
        window.__TAURI_INTERNALS__.invoke("fs_create_file", { id, path: dir, name: "control.txt" }),
      id,
      DIR,
    );
    expect(readdirSync(join(BETA, DIR)).sort()).toEqual(["control.txt", "index.html"]);
  });
});
