// In an untrusted project, where a page runs only after "Run page".
import { refreshFiles, row, writeIn } from "../helpers";
import { E2E_PROJECTS } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";

const file = (rel: string, content = "") => writeIn(BETA, rel, content);

/** Of the shown HTML tab. */
async function runPage(): Promise<void> {
  const run = $(`${B} .documents__html-gate button`);
  await run.waitForClickable({ timeout: 10_000 });
  await run.click();
}

/** The text of `#out` once it starts with "done ". */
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

describe("rendered HTML", () => {
  before(async () => {
    await $(`.tab__label[title='${BETA}']`).click();
  });

  it("a page's script cannot read other project files", async () => {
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
    document.getElementById("out").textContent = "done " + JSON.stringify(results);
  })();
</script></body></html>`,
    );
    await refreshFiles(B);
    await row("html").waitForExist({ timeout: 10_000 });
    await row("html").click();
    await row("html/probe").waitForExist({ timeout: 5_000 });
    await row("html/probe").click();
    await row("html/probe/index.html").waitForExist({ timeout: 5_000 });
    await row("html/probe/index.html").click();
    await runPage();
    const text = await probeResult("index.html");
    expect(text).not.toContain("READ");
  });

  it("a page does not run until Run page; then it has no network and no eval", async () => {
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
    // A single click (a preview tab): no frame at all, so no script of the page has run.
    await row("html/net/index.html").click();
    const run = $(`${B} .documents__html-gate button`);
    await run.waitForExist({ timeout: 10_000 });
    expect(await run.getText()).toBe("Run page");
    // Time for a page that would run on open.
    await browser.pause(1_000);
    expect(await $(`${B} iframe[src*='html/net/index.html']`).isExisting()).toBe(false);
    await runPage();
    const text = await probeResult("index.html");
    const results = JSON.parse(text.slice("done ".length)) as Record<string, unknown>;
    expect(results.fetch).toBe("blocked");
    expect(results.img).toBe("blocked");
    expect(results.script).toBe("blocked");
    expect(results.eval).toBe("threw");
    expect(results.newFunction).toBe("threw");
    // Blocked by the page's CSP: an offline machine would fail the requests too.
    expect(results.violations).toBeGreaterThanOrEqual(3);
  });
});
