// Vite plugin (D-047, T-M4-08): the built app embeds npm packages and Rust crates, so their licences ship with it. At
// build time this emits `third-party-licenses.txt` next to index.html (shown by the About dialog): every npm package
// that has a module in the bundle, then every crate the backend links (`cargo metadata` for this platform, normal
// dependencies only), each with its name, version, declared licence and the text of its licence (and notice) files.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

export const LICENSES_FILE = "third-party-licenses.txt";

/** The package root of a module id inside node_modules (the innermost one), or null. */
export function packageRoot(id: string): string | null {
  const m = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id.split("?")[0]!.replace(/\\/g, "/"));
  return m ? m[1]! : null;
}

/** The licence listing for package roots, sorted by name and version. */
export function licensesText(roots: Iterable<string>): string {
  const entries = new Map<string, string>();
  for (const root of roots) {
    const pkgFile = join(root, "package.json");
    if (!existsSync(pkgFile)) continue;
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as {
      name?: string;
      version?: string;
      license?: string;
    };
    const key = `${pkg.name ?? root}@${pkg.version ?? "?"}`;
    if (entries.has(key)) continue;
    const texts = readdirSync(root)
      .filter((f) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f))
      .sort()
      .map((f) => readFileSync(join(root, f), "utf8").trim());
    entries.set(
      key,
      [
        `${pkg.name ?? root} ${pkg.version ?? ""}`.trim(),
        `License: ${pkg.license ?? "see the package"}`,
        "",
        texts.length > 0 ? texts.join("\n\n") : "(no licence file in the package)",
      ].join("\n"),
    );
  }
  const sorted = [...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return [
    "Third-party software in Kodare's frontend bundle",
    "",
    ...sorted.map(([, text]) => `${"=".repeat(78)}\n${text}\n`),
  ].join("\n");
}

/** Licence and notice files in a directory: LICENSE, LICENSE-MIT, COPYING.txt, NOTICE, … */
const LICENCE_FILE = /^(licen[cs]e|copying|notice)([-._].*)?$/i;

export interface Crate {
  name: string;
  version: string;
  license: string | null;
  /** The crate's source directory (its Cargo.toml's folder). */
  dir: string;
}

interface CargoMetadata {
  packages: {
    id: string;
    name: string;
    version: string;
    license: string | null;
    manifest_path: string;
  }[];
  resolve: {
    root: string;
    nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[];
  };
  workspace_members: string[];
}

/**
 * The crates linked into the binary built from `manifestPath` for the host platform: everything reachable from the
 * root through normal dependencies (build scripts' and tests' dependencies are not shipped), workspace members
 * excluded.
 */
export function rustCrates(manifestPath: string): Crate[] {
  const host = /^host: (.+)$/m.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))?.[1];
  const args = ["metadata", "--format-version", "1", "--locked", "--manifest-path", manifestPath];
  if (host) args.push("--filter-platform", host);
  // Not `--offline`: on a fresh clone the crates are fetched here, before `tauri build` runs cargo (F-T-M4-08-02).
  let out: string;
  try {
    out = execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  } catch (e) {
    throw new Error(
      `The licence list needs the Rust toolchain and the backend's crates (cargo metadata failed): ${String(e)}`,
    );
  }
  const meta = JSON.parse(out) as CargoMetadata;
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>([meta.resolve.root]);
  const queue = [meta.resolve.root];
  while (queue.length > 0) {
    const node = nodes.get(queue.pop()!);
    for (const dep of node?.deps ?? []) {
      if (seen.has(dep.pkg) || !dep.dep_kinds.some((k) => k.kind === null)) continue;
      seen.add(dep.pkg);
      queue.push(dep.pkg);
    }
  }
  const members = new Set(meta.workspace_members);
  return meta.packages
    .filter((p) => seen.has(p.id) && !members.has(p.id))
    .map((p) => ({
      name: p.name,
      version: p.version,
      license: p.license,
      dir: dirname(p.manifest_path),
    }));
}

/**
 * The crates' listing, sorted by name and version. Licence texts are often identical (the Apache-2.0 text in hundreds
 * of crates), so each distinct text is printed once at the end and referenced by number.
 */
export function cratesText(crates: readonly Crate[]): string {
  // Compared without regard to whitespace (line wrapping and indentation differ between copies of the same text).
  const texts: string[] = [];
  const keys = new Map<string, number>();
  const numberOf = (text: string) => {
    const key = text.replace(/\s+/g, " ");
    let n = keys.get(key);
    if (n === undefined) {
      n = texts.push(text);
      keys.set(key, n);
    }
    return n;
  };
  const unique = new Map(crates.map((c) => [`${c.name}@${c.version}`, c]));
  const sorted = [...unique.values()].sort((a, b) =>
    a.name === b.name ? (a.version < b.version ? -1 : 1) : a.name < b.name ? -1 : 1,
  );
  const lines = sorted.map((c) => {
    const files = existsSync(c.dir)
      ? readdirSync(c.dir)
          .filter((f) => LICENCE_FILE.test(f))
          .sort()
      : [];
    const refs = files.map((f) => `[${numberOf(readFileSync(join(c.dir, f), "utf8").trim())}]`);
    return [
      `${c.name} ${c.version}`,
      `License: ${c.license ?? "see the crate"}`,
      refs.length > 0
        ? `Text: ${refs.join(" ")}`
        : "(no licence file in the crate: the standard text of its licence applies)",
    ].join("\n");
  });
  return [
    "Third-party Rust crates in Kodare's backend",
    "",
    ...lines.map((l) => `${"-".repeat(78)}\n${l}\n`),
    `${"=".repeat(78)}\nLicence texts\n`,
    ...texts.map((t, i) => `${"-".repeat(78)}\n[${i + 1}]\n\n${t}\n`),
  ].join("\n");
}

/** Packages bundled into Web Workers (built separately, before the app's chunks are written; T-M4-13). */
const workerRoots = new Set<string>();

/** Collects the packages of worker bundles (Vite's `worker.plugins`), so their licences ship too. */
export function workerLicenseCollector(): Plugin {
  return {
    name: "kodare-worker-licenses",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of output.moduleIds ?? Object.keys(output.modules ?? {})) {
          const root = packageRoot(id);
          if (root) workerRoots.add(root);
        }
      }
    },
  };
}

export function thirdPartyLicenses(
  manifestPath = join(import.meta.dirname, "..", "src-tauri", "Cargo.toml"),
): Plugin {
  return {
    name: "kodare-third-party-licenses",
    apply: "build",
    generateBundle(_options, bundle) {
      const roots = new Set<string>(workerRoots);
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        const ids = output.moduleIds ?? Object.keys(output.modules ?? {});
        for (const id of ids) {
          const root = packageRoot(id);
          if (root) roots.add(root);
        }
      }
      // A build without the Rust toolchain fails: the licences of what the app links must ship with it.
      const crates = cratesText(rustCrates(manifestPath));
      this.emitFile({
        type: "asset",
        fileName: LICENSES_FILE,
        source: `${licensesText(roots)}\n\n${crates}`,
      });
    },
  };
}
