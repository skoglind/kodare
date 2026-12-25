import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A GnuPG home of its own in a folder of its own. The name is short: gpg-agent's socket lies in it. */
export function gpgHome() {
  const dir = mkdtempSync(join(tmpdir(), "kdr-"));
  const home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    GNUPGHOME: home,
    TMPDIR: dir,
  };
  const gpg = (...args: string[]) =>
    execFileSync("gpg", ["--batch", "--pinentry-mode", "loopback", "--passphrase", "", ...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  /** The fingerprints of the key and its subkeys. */
  const fingerprints = (key: string) =>
    [...gpg("--with-colons", "--list-keys", key).matchAll(/^fpr:+([0-9A-F]{40}):/gm)].map(
      (m) => m[1]!,
    );
  return {
    dir,
    env,
    gpg,
    fingerprints,
    /** A signing key without a passphrase; its fingerprint. */
    makeKey(who: string) {
      gpg("--quick-gen-key", who, "ed25519", "sign");
      return fingerprints(who)[0]!;
    },
    remove() {
      spawnSync("gpgconf", ["--kill", "all"], { env });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
