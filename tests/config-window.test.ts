// @vitest-environment node
// The content security policy: no remote origin, and Tauri's protections on.
import { describe, expect, it } from "vitest";
import { rust, rustFiles, security, tauriConf } from "./helpers/repo";

type Csp = Record<string, string>;
const csp: Csp = security.csp;
const devCsp: Csp = security.devCsp;
const tokens = (policy: Csp) =>
  Object.values(policy).flatMap((v) => v.split(/\s+/).filter(Boolean));

// Anywhere in a policy. Anything else (remote origins, wildcards) is a violation.
const ALLOWED = [
  "'self'",
  "'none'",
  "'unsafe-inline'",
  "blob:",
  "data:",
  "ipc:",
  "http://ipc.localhost",
  // The rendered HTML view's sandboxed frame; only in frame-src.
  "kodare-page://localhost",
];

describe("content security policy", () => {
  it("names no remote origin and no wildcard; development adds the local server only", () => {
    expect(tokens(csp).filter((t) => !ALLOWED.includes(t))).toEqual([]);
    expect(tokens(devCsp).filter((t) => ![...ALLOWED, "ws://127.0.0.1:1420"].includes(t))).toEqual(
      [],
    );
  });

  it("runs the app's own scripts only, and frames only the HTML view's project pages", () => {
    expect(csp["script-src"]).toBe("'self'");
    for (const policy of [csp, devCsp]) {
      expect(policy["default-src"]).toBe("'self'");
      expect(policy["object-src"]).toBe("'none'");
      expect(policy["frame-src"]).toBe("kodare-page://localhost");
      for (const [directive, value] of Object.entries(policy))
        if (directive !== "frame-src") expect(value, directive).not.toContain("kodare-page");
    }
  });

  it("the HTML view's frame cannot learn the invoke key, and commands answer only Kodare's page", () => {
    // Tauri's own scripts, with the invoke key, run in the main frame only; a script of Kodare's
    // for all frames would hand the key to project pages.
    for (const src of rustFiles().map(rust)) {
      expect(src).not.toMatch(/for_main_frame_only|all_frames/);
      // The one initialization script is the look's: main frame only, no secret.
      expect(src.replaceAll(".initialization_script(look.init_script())", "")).not.toContain(
        "initialization_script",
      );
    }
    const appearance = rust("src-tauri/src/appearance.rs");
    const script = appearance.slice(appearance.indexOf("pub fn init_script"));
    expect(script.slice(0, script.indexOf("\n    }\n"))).not.toMatch(/__TAURI|invoke|ipc/i);
    expect(rust("src-tauri/src/lib.rs")).toMatch(
      /\.invoke_handler\(nav_guard::app_only\(tauri::generate_handler!\[/,
    );
  });

  it("Tauri's own protections are not turned off", () => {
    expect(security.dangerousDisableAssetCspModification).toBeUndefined();
    expect(tauriConf.app.withGlobalTauri ?? false).toBe(false);
    expect(security.freezePrototype).toBe(true);
  });
});
