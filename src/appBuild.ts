// Fixed at build time (build/buildInfo.ts): YY.Q.BBBB, BBBB the number of commits; "-dev" marks a
// development build, "-dirty" a release build with uncommitted changes.

export type AppBuild = typeof __APP_BUILD__;

export const APP_BUILD: AppBuild = __APP_BUILD__;

const padBuild = (n: number): string => String(n).padStart(4, "0");

export const fullVersion = (b: AppBuild): string =>
  `${b.display}${!b.release ? "-dev" : b.dirty ? "-dirty" : ""}`;

export const buildText = (b: AppBuild): string => `v${fullVersion(b)}`;

const commitText = (b: AppBuild): string =>
  b.commit === null ? "unknown" : `${b.commit}${b.dirty ? "-dirty" : ""}`;

function dateText(iso: string): string {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

const buildKind = (b: AppBuild): string =>
  b.release ? `Build ${padBuild(b.build)}` : `Development build (build ${padBuild(b.build)})`;

export const buildDetails = (b: AppBuild): string =>
  [
    `Kodare ${fullVersion(b)} (package ${b.version})`,
    buildKind(b),
    `Commit ${commitText(b)}`,
    `Built ${dateText(b.date)}`,
  ].join("\n");

export const buildSummary = (b: AppBuild): string =>
  `${buildKind(b)}, commit ${commitText(b)}, built ${dateText(b.date)}`;
