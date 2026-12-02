// M0 smoke test.
// AC-M0-01: native window title "Kodare" and dark background (visual quality remains a manual check).
// AC-M0-03: the E2E harness can drive the app.
// AC-M0-08: WebGL probe — recorded in the log, deliberately not asserted.
// Architecture (CSP): runtime-injected styles must work under the production CSP (xterm/CodeMirror need it).

declare global {
  interface Window {
    __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
  }
}

describe("app shell (M0 smoke)", () => {
  before(async () => {
    await $("#app-root").waitForExist({ timeout: 10_000 });
  });

  it("native window is titled Kodare (after the active project's name, T-INV-57)", async () => {
    const title = await browser.execute(() =>
      window.__TAURI_INTERNALS__.invoke("plugin:window|title", { label: "main" }),
    );
    expect(title).toMatch(/^(.+ — )?Kodare$/);
  });

  it("the page cannot call commands outside the capability allowlist (REQ-SEC-03, D-024)", async () => {
    // Both would be harmless if they ran; what matters is that they are refused.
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
    // Refused by the ACL ("not allowed"), not merely "not found": app commands are gated (F-T-M2-08-01).
    expect(outcomes[1]).toMatch(/not allowed/);
    expect(outcomes[2]).toBe("allowed");
  });

  it("document is titled Kodare and the app root is rendered", async () => {
    await expect(browser).toHaveTitle("Kodare");
    await expect($("#app-root")).toBeExisting();
  });

  it("renders the kodare.se background colour #0b1017", async () => {
    const bg = await browser.execute(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(11, 16, 23)");
  });

  it("applies runtime-injected <style> elements and style attributes under the CSP", async () => {
    const colours = await browser.execute(() => {
      const style = document.createElement("style");
      style.textContent = "#e2e-style-probe { color: rgb(1, 2, 3); }";
      document.head.append(style);
      const probe = document.createElement("div");
      probe.id = "e2e-style-probe";
      const inline = document.createElement("span");
      inline.style.color = "rgb(4, 5, 6)";
      probe.append(inline);
      document.body.append(probe);
      const result = [getComputedStyle(probe).color, getComputedStyle(inline).color];
      probe.remove();
      style.remove();
      return result;
    });
    expect(colours).toEqual(["rgb(1, 2, 3)", "rgb(4, 5, 6)"]);
  });

  it("probe: WebGL availability (logged, not asserted)", async () => {
    const info = await browser.execute(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return { webgl2: false, renderer: null };
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      return {
        webgl2: true,
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      };
    });
    console.log(`[platform] WebGL2=${info.webgl2} renderer=${info.renderer}`);
  });
});

export {};
