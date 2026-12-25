import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";

/**
 * Removes a D-Bus session's runtime folder once nothing is mounted in it (gvfsd-fuse, the document
 * portal); mounts that stay are unmounted lazily. With one still there the folder is left: never a
 * recursive delete through a mount.
 */
export function removeRuntimeDir(dir: string) {
  if (!existsSync(dir)) return;
  const mounts = () =>
    readFileSync("/proc/mounts", "utf8")
      .split("\n")
      .map((line) => line.split(" ")[1] ?? "")
      .filter((point) => point.startsWith(`${dir}/`));
  for (const point of mounts())
    if (spawnSync("fusermount3", ["-u", "-z", point]).status !== 0)
      spawnSync("fusermount", ["-u", "-z", point]);
  const left = mounts();
  if (left.length > 0) {
    console.error(`e2e: ${left.join(", ")} still mounted: ${dir} is left in place`);
    return;
  }
  rmSync(dir, { recursive: true, force: true });
}
