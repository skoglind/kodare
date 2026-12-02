// Local diagnostics (REQ-DIAG-01, AC-M4-31 "E", D-154): an unhandled error and an unhandled rejection in the window
// are written to the local log, redacted, and shown as a notice; About Kodare › Copy diagnostics shows the exact text
// before it copies it, without the fake token or a home path. (The Rust panic hook and "nothing is sent" are covered
// by `src-tauri/tests/diagnostics.rs` and the unit tests.)
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { E2E_APPLICATION, E2E_TMP } from "../paths";

const LOG = join(E2E_TMP, "state/kodare/kodare.log");
const NOTICE = "Kodare ran into an unexpected error.";

// The fake secrets are put together at run time, so this file holds none of their shapes (gitleaks, the export check).
const TOKEN = ["sk", "ant", "api03", "E2EcanaryE2EcanaryE2Ecanary"].join("-");
const OTHER_HOME = ["/home", "/e2e-alice"].join("");
const OWN_HOME_FILE = join(E2E_TMP, "home", "projects/secret-notes.txt");

const logText = () => (existsSync(LOG) ? readFileSync(LOG, "utf8") : "");

/** Every process: its id, parent, short name (`comm`, 15 characters) and seccomp mode (0 = none, 2 = filter). */
function processes(): { pid: number; ppid: number; comm: string; seccomp: number; exe: string }[] {
  const out = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const status = readFileSync(`/proc/${entry}/status`, "utf8");
      const field = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, "m").exec(status)?.[1] ?? "";
      let exe = "";
      try {
        exe = readlinkSync(`/proc/${entry}/exe`);
      } catch {
        // another user's process, or a kernel thread
      }
      out.push({
        pid: Number(entry),
        ppid: Number(field("PPid")),
        comm: field("Name"),
        seccomp: Number(field("Seccomp")),
        exe,
      });
    } catch {
      // gone meanwhile
    }
  }
  return out;
}

describe("local diagnostics (AC-M4-31)", () => {
  before(async () => {
    await $("#app-root").waitForExist({ timeout: 10_000 });
  });

  it("an unhandled error and an unhandled rejection are logged once each, redacted, with a notice", async () => {
    await browser.execute(
      (token: string, other: string, own: string) => {
        setTimeout(() => {
          throw new Error(`e2e-diag-error token ${token} at ${other}/x and ${own}`);
        }, 0);
        void Promise.reject(new Error(`e2e-diag-rejection ${token} in ${own}`));
      },
      TOKEN,
      OTHER_HOME,
      OWN_HOME_FILE,
    );

    await browser.waitUntil(
      async () =>
        (await $$(".notice__text").map((n) => n.getText())).some((t) => t.startsWith(NOTICE)),
      { timeout: 5_000, timeoutMsg: "no notice about the unexpected error" },
    );
    // One notice for both (at most one per 10 s).
    const notices = await $$(".notice__text").map((n) => n.getText());
    expect(notices.filter((t) => t.startsWith(NOTICE))).toHaveLength(1);

    await browser.waitUntil(
      () => logText().includes("e2e-diag-error") && logText().includes("e2e-diag-rejection"),
      { timeout: 5_000, timeoutMsg: `the log ${LOG} has no entry for the error and the rejection` },
    );
    const log = logText();
    expect(log.split("e2e-diag-error").length - 1).toBe(1);
    expect(log.split("e2e-diag-rejection").length - 1).toBe(1);
    expect(log).toContain("Unhandled rejection");
    expect(log).not.toContain(TOKEN);
    expect(log).not.toContain(OTHER_HOME);
    expect(log).not.toContain(join(E2E_TMP, "home"));
    expect(log).toContain("/home/<user>/x");
    expect(log).toContain("~/projects/secret-notes.txt");
  });

  it("About Kodare › Copy diagnostics shows the redacted text first and copies it on Copy", async () => {
    await $("button[aria-label='About Kodare']").click();
    const about = $("[role='dialog'][aria-labelledby]");
    await about.waitForDisplayed({ timeout: 3_000 });
    await $("button=Copy diagnostics…").click();

    const text = $("pre[aria-label='Diagnostics text']");
    await text.waitForDisplayed({ timeout: 5_000 });
    const shown = await text.getText();
    expect(shown).toContain("Web process sandbox: on (bubblewrap)");
    // T-INV-72: nobody asked for safe rendering; the display's GDK_BACKEND (wdio.conf.ts) is named.
    expect(shown).toMatch(/^Rendering: default \(GPU buffers\)(; .+)?$/m);
    if (process.env.GDK_BACKEND)
      expect(shown).toMatch(
        new RegExp(`^Rendering: .*GDK_BACKEND=${process.env.GDK_BACKEND}`, "m"),
      );
    // The start-up time and the memory (T-INV-71, STAB-19, STAB-21): measured here, printed for the run's record.
    const startup =
      /Start-up: ready in (\d+) ms \(process start to the main window's first paint\)/;
    const memory =
      /Memory: Kodare (\d+) MB, ([1-9]\d*) WebKit process(?:es)? (\d+) MB \(resident\)/;
    expect(shown).toMatch(startup);
    expect(shown).toMatch(memory);
    console.log(`T-INV-71: ${shown.match(startup)![0]}; ${shown.match(memory)![0]}`);
    expect(shown).toContain("e2e-diag-error");
    expect(shown).toContain("e2e-diag-rejection");
    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain(OTHER_HOME);
    expect(shown).not.toContain(join(E2E_TMP, "home"));
    // Nothing on the clipboard before the click.
    expect(await $("p[role='status']").isExisting()).toBe(false);

    await $("button=Copy").click();
    await $("p[role='status']").waitForDisplayed({ timeout: 3_000 });
    await expect($("p[role='status']")).toHaveText(
      expect.stringMatching(/^(Copied to the clipboard\.|Could not copy to the clipboard\.)$/),
    );

    await browser.keys("Escape");
    await text.waitForExist({ reverse: true, timeout: 3_000 });
  });

  it("the app's web processes run in WebKit's sandbox: bubblewrap and a seccomp filter (T-INV-29, SEC-10)", () => {
    const all = processes();
    const app = all.filter((p) => p.exe === E2E_APPLICATION);
    expect(app.length).toBeGreaterThan(0);
    const below = (pid: number): boolean => {
      for (
        let p = all.find((q) => q.pid === pid);
        p && p.ppid > 1;
        p = all.find((q) => q.pid === p!.ppid)
      )
        if (app.some((a) => a.pid === p!.ppid)) return true;
      return false;
    };
    const web = all.filter((p) => p.comm.startsWith("WebKitWebProces") && below(p.pid));
    expect(web.length).toBeGreaterThan(0);
    for (const p of web) {
      expect({ pid: p.pid, seccomp: p.seccomp }).toEqual({ pid: p.pid, seccomp: 2 });
      // Its parent is bubblewrap, not Kodare.
      expect(all.find((q) => q.pid === p.ppid)?.comm).toBe("bwrap");
    }
    // Kodare's own process keeps no filter (terminals start from it), and its terminals do not inherit the switch.
    const environ = (pid: number) => readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    // (`environ` is the environment at exec: Kodare sets the switch later, in `run()`.)
    for (const a of app) expect(a.seccomp).toBe(0);
    const shells = all.filter(
      (p) =>
        app.some((a) => a.pid === p.ppid) && p.comm !== "bwrap" && !p.comm.startsWith("WebKit"),
    );
    expect(shells.length).toBeGreaterThan(0);
    for (const p of shells)
      expect(environ(p.pid).filter((v) => v.startsWith("WEBKIT_FORCE_SANDBOX="))).toEqual([]);
  });
});
