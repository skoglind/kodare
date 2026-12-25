// @vitest-environment node
// build/signing-key.sh with keys made here: which key the release accepts.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gpgHome } from "./helpers/gpg";
import { root } from "./helpers/repo";

describe.skipIf(process.platform !== "linux")("build/signing-key.sh", () => {
  let owner: ReturnType<typeof gpgHome>;
  let key: string;
  let whole: string;
  let subkeyOnly: string;

  /** A job: a home without keys, the secret and the release key's fingerprint. */
  const job = (secret: string, fingerprint: string) => {
    const ci = gpgHome();
    const env = {
      ...ci.env,
      RUNNER_TEMP: ci.dir,
      GITHUB_ENV: join(ci.dir, "env"),
      RPM_GPG_PRIVATE_KEY: secret,
      RPM_GPG_PASSPHRASE: "",
      RELEASE_SIGNER_FINGERPRINT: fingerprint,
    };
    const run = (...args: string[]) => {
      const r = spawnSync(join(root, "build/signing-key.sh"), args, { env, encoding: "utf8" });
      return { status: r.status, said: r.stdout + r.stderr };
    };
    return { ...ci, env, run };
  };

  beforeAll(() => {
    owner = gpgHome();
    key = owner.makeKey("release@example.com");
    owner.gpg("--quick-add-key", key, "ed25519", "sign", "never");
    const subkey = owner.fingerprints(key)[1]!;
    whole = owner.gpg("--armor", "--export-secret-keys", key);
    subkeyOnly =
      owner.gpg("--armor", "--export", key) +
      owner.gpg("--armor", "--export-secret-subkeys", `${subkey}!`);
  });
  afterAll(() => owner.remove());

  it("takes the signing subkey alone, and signs the sums with it", () => {
    const ci = job(subkeyOnly, key);
    try {
      const imported = ci.run("import");
      expect(imported.said).toContain(`Release key ${key} imported`);
      expect(imported.status).toBe(0);
      const handed = readFileSync(ci.env.GITHUB_ENV, "utf8");
      expect(handed).toContain(`RPM_SIGN_KEY=${key}\n`);
      const sums = join(ci.dir, "SHA256SUMS");
      writeFileSync(sums, "sums\n");
      Object.assign(ci.env, {
        RPM_SIGN_KEY: key,
        RPM_SIGN_PASSPHRASE_FILE: join(ci.dir, "rpm-passphrase"),
      });
      const signed = ci.run("sign-sums", sums);
      expect(signed.said).toContain("signature good: SHA256SUMS");
      expect(signed.said).toContain(owner.fingerprints(key)[1]);
      writeFileSync(sums, "changed\n");
      expect(ci.run("check-sums", sums).status).not.toBe(0);
    } finally {
      ci.remove();
    }
  });

  it("stops at a secret that holds the primary key", () => {
    const ci = job(whole, key);
    try {
      const r = ci.run("import");
      expect(r.status).not.toBe(0);
      expect(r.said).toContain(
        "::error::RPM_GPG_PRIVATE_KEY holds the release key's primary secret key",
      );
      // Nothing is handed to the steps after.
      expect(existsSync(ci.env.GITHUB_ENV)).toBe(false);
    } finally {
      ci.remove();
    }
  });

  it("stops at another key", () => {
    const ci = job(subkeyOnly, "A".repeat(40));
    try {
      const r = ci.run("import");
      expect(r.status).not.toBe(0);
      expect(r.said).toContain("not the release key");
    } finally {
      ci.remove();
    }
  });

  it("sums signed by a subkey that has expired are refused, though gpgv takes them", () => {
    const old = ["--faked-system-time", "20250101T000000!"];
    const who = "expired@example.com";
    owner.gpg(...old, "--quick-gen-key", who, "ed25519", "sign", "never");
    const [primary] = owner.fingerprints(who);
    owner.gpg(...old, "--quick-add-key", primary!, "ed25519", "sign", "1d");
    const sums = join(owner.dir, "SHA256SUMS");
    writeFileSync(sums, "sums\n");
    owner.gpg(...old, "-u", `${owner.fingerprints(who)[1]}!`, "--detach-sign", "--armor", sums);
    const env = { ...owner.env, RELEASE_SIGNER_FINGERPRINT: primary };
    const args = ["check-sums", sums];
    const r = spawnSync(join(root, "build/signing-key.sh"), args, { env, encoding: "utf8" });
    expect(r.stderr).toContain("not a good signature by a valid subkey");
    expect(r.status).not.toBe(0);
  });
});
