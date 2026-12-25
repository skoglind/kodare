// `npm run deps` shows what is behind (npm and cargo, majors too); `npm run deps -- --update` takes
// what the version requirements allow, but nothing published in the last 3 days: a bad release is
// usually pulled by then. A new major is a changed requirement, by hand.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const rust = join(root, "src-tauri");
const before = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
const run = (cmd: string, args: string[], cwd = root) =>
  spawnSync(cmd, args, { cwd, stdio: "inherit" }).status === 0;
/** `name@version` of every crates.io crate in Cargo.lock. */
const crates = () => {
  const entry = /^name = "(.+)"\nversion = "(.+)"\nsource = "registry/gm;
  const lock = readFileSync(join(rust, "Cargo.lock"), "utf8");
  return [...lock.matchAll(entry)].map((m) => `${m[1]}@${m[2]}`);
};

/**
 * The newest compatible release that is old enough ("none" without one); null when `version` itself
 * is.
 */
async function older(name: string, version: string): Promise<string | null> {
  const dir = name.length > 3 ? `${name.slice(0, 2)}/${name.slice(2, 4)}` : `${name.length}`;
  const path = `${dir}/${name.length === 3 ? `${name[0]}/` : ""}${name}`.toLowerCase();
  const index = await (await fetch(`https://index.crates.io/${path}`)).text();
  type Release = { vers: string; yanked: boolean; pubtime: string };
  const all = index.trim().split("\n");
  const releases = all.map((l) => JSON.parse(l) as Release).filter((r) => r.pubtime <= before);
  if (releases.some((r) => r.vers === version)) return null;
  const line = /^(0\.0\.\d+|0\.\d+|\d+)\b/.exec(version)![0];
  const fits = releases.filter((r) => !r.yanked && r.vers.startsWith(`${line}.`));
  return fits.filter((r) => !r.vers.split("+")[0]!.includes("-")).at(-1)?.vers ?? "none";
}

if (process.argv.includes("--update")) {
  const had = new Set(crates());
  run("npm", ["update", `--before=${before}`]);
  run("cargo", ["update"], rust);
  // Twice: one crate's older release may be what lets another go back.
  for (const _pass of [1, 2])
    for (const crate of crates().filter((c) => !had.has(c))) {
      const [name = "", version = ""] = crate.split("@");
      const to = await older(name, version);
      if (to) run("cargo", ["update", crate, "--precise", to], rust);
    }
}
console.log("\nnpm:");
run("npm", ["outdated", `--before=${before}`]);
console.log(
  "\ncargo (also lists what is younger than 3 days, and crates that another crate pins):",
);
run("cargo", ["update", "--dry-run", "--verbose"], rust);
