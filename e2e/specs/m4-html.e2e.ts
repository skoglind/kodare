// M4 end-to-end coverage of the rendered HTML view (T-M4-12, AC-M4-18): the page shows in its sandboxed frame,
// with its own stylesheet, and cannot reach Kodare. A page runs only after "Run page", and has no network and no
// `eval` (J1, AC-M3-47'). The last test trusts beta (D-135, T-TRUST-01): its pages then run on open; revoking brings
// the gate back. Every test before it runs in the untrusted project (a fresh config folder per spec).
//
// The app starts with alpha and beta (wdio.conf.ts); this spec works in beta's `html/` folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCKED, clickElement, pngPixel, refreshFiles } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const TREE = `${B} [role='tree'][aria-label='Files']`;
const row = (path: string) => $(`${TREE} [data-path='${path}']`);

function file(rel: string, content = "") {
  const path = join(BETA, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/** Clicks the "Run page" gate of the shown HTML tab. */
async function runPage(): Promise<void> {
  const run = $(`${B} .documents__html-gate button`);
  await run.waitForClickable({ timeout: 10_000 });
  await run.click();
}

/** Waits for the probe element `#out` in the rendered frame to start with "done " and returns its text. */
async function probeResult(title: string): Promise<string> {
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
      { timeout: 15_000, timeoutMsg: "the probe did not finish" },
    );
  } finally {
    await browser.switchFrame(null);
  }
  return text;
}

/** The text of the rendered frame's body, or why there is none. */
async function frameText(title: string): Promise<string> {
  const frame = $(`${B} iframe[title='Rendered ${title}']`);
  await frame.waitForExist({ timeout: 10_000 });
  await browser.switchFrame(frame);
  try {
    let text = "";
    await browser.waitUntil(
      async () => {
        text = await browser.execute(() => document.body?.innerText ?? "");
        return text.trim().length > 0;
      },
      { timeout: 10_000, timeoutMsg: "the rendered page stayed empty" },
    );
    return text;
  } finally {
    await browser.switchFrame(null);
  }
}

describe("M4 rendered HTML", () => {
  before(async () => {
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("a bare HTML fragment is shown rendered (AC-M4-18)", async () => {
    file("html/bare.html", "<h1>hejsan</h1>");
    await refreshFiles(B);
    await row("html").waitForExist({ timeout: 10_000 });
    await row("html").click();
    await row("html/bare.html").waitForExist({ timeout: 5_000 });
    await row("html/bare.html").click();
    await runPage();
    expect(await frameText("bare.html")).toContain("hejsan");
    // Visible: the frame fills the panel (a frame of no height looks like an empty view).
    const frame = $(`${B} iframe[title='Rendered bare.html']`);
    const size = await frame.getSize();
    expect(size.height).toBeGreaterThan(200);
    expect(size.width).toBeGreaterThan(200);
    // Screenshots hang on a locked screen (D-048): the colour is checked in an unlocked run.
    if (LOCKED) return;
    // On a white canvas, as in a browser: WebKitGTK painted the webview's dark loading colour under the frame, so
    // the black text was invisible and the view looked empty.
    const shot = await browser.takeElementScreenshot(await frame.elementId);
    expect(await pngPixel(shot, Math.round(size.width / 2), Math.round(size.height - 20))).toEqual([
      255, 255, 255,
    ]);
  });

  it("a full page loads its own stylesheet and runs its script; it cannot reach Kodare (AC-M4-18)", async () => {
    file("html/site/style.css", "h1 { color: rgb(1, 2, 3); }\n");
    file(
      "html/site/index.html",
      `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head>
<body><h1>Rubrik</h1><p id="out">waiting</p>
<script>
  const ipc = typeof window.__TAURI_INTERNALS__;
  let parentReach = "blocked";
  try { void parent.document.title; parentReach = "open"; } catch (e) {}
  document.getElementById("out").textContent = "ran ipc=" + ipc + " parent=" + parentReach;
</script></body></html>`,
    );
    await row("html/site").waitForExist({ timeout: 5_000 });
    await row("html/site").click();
    await row("html/site/index.html").waitForExist({ timeout: 5_000 });
    await row("html/site/index.html").click();
    await runPage();
    const text = await frameText("index.html");
    expect(text).toContain("Rubrik");
    expect(text).toContain("ran ipc=undefined parent=blocked");
    const frame = $(`${B} iframe[title='Rendered index.html']`);
    await browser.switchFrame(frame);
    try {
      const color = await browser.execute(
        () => getComputedStyle(document.querySelector("h1")!).color,
      );
      expect(color).toBe("rgb(1, 2, 3)");
    } finally {
      await browser.switchFrame(null);
    }
  });

  it("a page's script cannot read other project files or reach Kodare's IPC (gap assessment M3-02, AC-M3-46)", async () => {
    file(".env", "SECRET=TOPSECRET-ENV\n");
    file("html/probe/secret.txt", "TOPSECRET-SIBLING");
    file(
      "html/probe/index.html",
      `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="out">waiting</pre>
<script>
  const results = {};
  const leak = (t) => typeof t === "string" && t.includes("TOPSECRET");
  const tryFetch = async (name, url) => {
    try { const r = await fetch(url); const t = await r.text(); results[name] = leak(t) ? "READ" : "status " + r.status; }
    catch (e) { results[name] = "blocked"; }
  };
  const tryXhr = (name, url) => new Promise((done) => {
    try {
      const x = new XMLHttpRequest();
      x.onload = () => { results[name] = leak(x.responseText) ? "READ" : "status " + x.status; done(); };
      x.onerror = () => { results[name] = "blocked"; done(); };
      x.open("GET", url); x.send();
    } catch (e) { results[name] = "blocked"; done(); }
  });
  (async () => {
    await tryFetch("fetchSibling", new URL("secret.txt", location.href).href);
    await tryFetch("fetchEnv", new URL("../../.env", location.href).href);
    await tryXhr("xhrSibling", new URL("secret.txt", location.href).href);
    await tryXhr("xhrEnv", new URL("../../.env", location.href).href);
    const handlers = window.webkit && window.webkit.messageHandlers;
    results.webkitHandlers = handlers ? "present" : "absent";
    let ipc = "no handler";
    try {
      const h = handlers && (handlers.ipc || handlers.__TAURI_IPC__ || handlers["ipc"]);
      if (h) { h.postMessage(JSON.stringify({ cmd: "fs_read_file" })); ipc = "posted"; }
    } catch (e) { ipc = "blocked"; }
    results.forgedIpc = ipc;
    results.tauri = typeof window.__TAURI_INTERNALS__;
    document.getElementById("out").textContent = "done " + JSON.stringify(results);
  })();
</script></body></html>`,
    );
    await refreshFiles(B);
    await row("html/probe").waitForExist({ timeout: 5_000 });
    await row("html/probe").click();
    await row("html/probe/index.html").waitForExist({ timeout: 5_000 });
    await row("html/probe/index.html").click();
    await runPage();
    const text = await probeResult("index.html");
    console.log(`[M3-02 probe] ${text}`);
    expect(text).not.toContain("READ");
    expect(text).toContain('"tauri":"undefined"');
  });

  it("a page does not run until Run page; then it has no network and no eval (J1, AC-M3-47')", async () => {
    file(
      "html/net/index.html",
      `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="out">waiting</pre>
<script>
  const results = {};
  const violations = [];
  document.addEventListener("securitypolicyviolation", (e) => violations.push(e.effectiveDirective));
  const load = (tag, url) => new Promise((done) => {
    const el = document.createElement(tag);
    el.onload = () => done("loaded");
    el.onerror = () => done("blocked");
    el.src = url;
    document.body.appendChild(el);
  });
  (async () => {
    try { const r = await fetch("https://example.com/"); results.fetch = "status " + r.status; }
    catch (e) { results.fetch = "blocked"; }
    results.img = await load("img", "https://example.com/favicon.ico");
    results.script = await load("script", "https://example.com/probe.js");
    try { eval("1 + 1"); results.eval = "ran"; } catch (e) { results.eval = "threw"; }
    try { new Function("return 1")(); results.newFunction = "ran"; } catch (e) { results.newFunction = "threw"; }
    results.violations = violations.length;
    document.getElementById("out").textContent = "done " + JSON.stringify(results);
  })();
</script></body></html>`,
    );
    await refreshFiles(B);
    await row("html/net").waitForExist({ timeout: 5_000 });
    await row("html/net").click();
    await row("html/net/index.html").waitForExist({ timeout: 5_000 });
    // A single click (a preview tab): the gate, and no frame at all, so no script of the page has run.
    await row("html/net/index.html").click();
    const run = $(`${B} .documents__html-gate button`);
    await run.waitForExist({ timeout: 10_000 });
    expect(await run.getText()).toBe("Run page");
    // Give a page that would run on open time to appear.
    await browser.pause(1_000);
    expect(await $(`${B} iframe[src*='html/net/index.html']`).isExisting()).toBe(false);
    await runPage();
    const text = await probeResult("index.html");
    console.log(`[AC-M3-47' probe] ${text}`);
    const results = JSON.parse(text.slice("done ".length)) as Record<string, unknown>;
    expect(results.fetch).toBe("blocked");
    expect(results.img).toBe("blocked");
    expect(results.script).toBe("blocked");
    expect(results.eval).toBe("threw");
    expect(results.newFunction).toBe("threw");
    // Blocked by the page's CSP, not by chance (an offline machine would fail the requests too).
    expect(results.violations).toBeGreaterThanOrEqual(3);
  });

  it("a trusted project runs its pages on open; revoking brings the gate back (D-135, T-TRUST-01)", async () => {
    const rightTabs = $(`${B} [role='tablist'][aria-label='Right panel']`);
    const trustSection = $(`${B} .settings section[aria-labelledby='settings-project-trust']`);
    // Untrusted so far: the one question shows in the notice strip at the top (TASK-000085).
    await $(".notice-strip [role='group'][aria-label='Trust this project']").waitForExist({
      timeout: 10_000,
    });
    // Trusted in Settings › Project (the Project tab is the one shown first).
    await rightTabs.$("button=Settings").click();
    await trustSection.waitForDisplayed({ timeout: 10_000 });
    await clickElement(trustSection.$("button=Trust this project"));
    await expect(trustSection.$("[role='status']")).toHaveText(
      expect.stringContaining("Trusted at"),
      { wait: 10_000 },
    );
    expect(
      await $(".notice-strip [role='group'][aria-label='Trust this project']").isExisting(),
    ).toBe(false);
    await rightTabs.$("button=Documents").click();

    file(
      "html/trusted/index.html",
      `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="out">waiting</pre>
<script>
  let net = "open";
  (async () => {
    try { await fetch("https://example.com/"); } catch (e) { net = "blocked"; }
    let ev = "ran";
    try { eval("1"); } catch (e) { ev = "threw"; }
    document.getElementById("out").textContent = "done net=" + net + " eval=" + ev;
  })();
</script></body></html>`,
    );
    await refreshFiles(B);
    await row("html/trusted").waitForExist({ timeout: 5_000 });
    await row("html/trusted").click();
    await row("html/trusted/index.html").waitForExist({ timeout: 5_000 });
    // A single click: the page runs without Run page; the CSP is the same as untrusted.
    await row("html/trusted/index.html").click();
    expect(await probeResult("index.html")).toBe("done net=blocked eval=threw");
    expect(await $(`${B} .documents__html-gate`).isExisting()).toBe(false);

    // Revoked: the shown page goes back behind its gate at once.
    await rightTabs.$("button=Settings").click();
    await trustSection.waitForDisplayed({ timeout: 10_000 });
    await clickElement(trustSection.$("button=Revoke trust"));
    await expect(trustSection.$("[role='status']")).toHaveText(
      expect.stringContaining("Not trusted"),
      { wait: 10_000 },
    );
    await rightTabs.$("button=Documents").click();
    const run = $(`${B} .documents__html-gate button`);
    await run.waitForExist({ timeout: 10_000 });
    expect(await run.getText()).toBe("Run page");
    expect(await $(`${B} iframe[src*='html/trusted/index.html']`).isExisting()).toBe(false);
  });
});
