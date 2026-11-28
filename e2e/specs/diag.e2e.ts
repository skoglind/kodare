// Local diagnostics (REQ-DIAG-01, AC-M4-31 "E", D-154): an unhandled error and an unhandled rejection in the window
// are written to the local log, redacted, and shown as a notice; About Kodare › Copy diagnostics shows the exact text
// before it copies it, without the fake token or a home path. (The Rust panic hook and "nothing is sent" are covered
// by `src-tauri/tests/diagnostics.rs` and the unit tests.)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_TMP } from "../paths";

const LOG = join(E2E_TMP, "state/kodare/kodare.log");
const NOTICE = "Kodare ran into an unexpected error.";

// The fake secrets are put together at run time, so this file holds none of their shapes (gitleaks, the export check).
const TOKEN = ["sk", "ant", "api03", "E2EcanaryE2EcanaryE2Ecanary"].join("-");
const OTHER_HOME = ["/home", "/e2e-alice"].join("");
const OWN_HOME_FILE = join(E2E_TMP, "home", "projects/secret-notes.txt");

const logText = () => (existsSync(LOG) ? readFileSync(LOG, "utf8") : "");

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
        (await $$(".notices .notice__text").map((n) => n.getText())).some((t) =>
          t.startsWith(NOTICE),
        ),
      { timeout: 5_000, timeoutMsg: "no notice about the unexpected error" },
    );
    // One notice for both (at most one per 10 s).
    const notices = await $$(".notices .notice__text").map((n) => n.getText());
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
});
