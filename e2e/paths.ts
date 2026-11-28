// Paths shared by the E2E configuration and the specs. Everything lives under e2e/.tmp, which is recreated per run.
import { join, resolve } from "node:path";

export const E2E_ROOT = resolve(import.meta.dirname, "..");
export const E2E_TMP = join(E2E_ROOT, "e2e/.tmp");
/** Debug build under test, in its own cargo target dir so a normal `cargo build` never replaces it. */
export const E2E_TARGET_DIR = join(E2E_ROOT, "src-tauri/target/e2e");
export const E2E_APPLICATION = join(E2E_TARGET_DIR, "debug/kodare");
/** The decision CLI of the same build (T-M7-07), as Claude Code runs it next to Kodare. */
export const E2E_DECISION_CLI = join(E2E_TARGET_DIR, "debug/kodare-decision");
/** Project folders for the specs; the first launch gets alpha and beta as arguments (`kodare alpha beta`). */
export const E2E_PROJECTS = ["alpha", "beta", "gamma"].map((n) => join(E2E_TMP, "projects", n));
