// Kodare's own version as the statusbar and About show it (T-UI-02, T-UI-03, D-153). The values are fixed at build
// time (build/buildInfo.ts): the version is YY.Q.BBBB ("26.4.0307"), BBBB the build number (commits since the
// project's start). A release build came from build/install-local.sh or build/release.sh; anything else is a
// development build, marked "-dev"; a release build from a tree with uncommitted changes is marked "-dirty".

export type AppBuild = typeof __APP_BUILD__;

export const APP_BUILD: AppBuild = __APP_BUILD__;

/** The build number with (at least) four digits: 307 → "0307"; past 9999 it grows. */
export const padBuild = (n: number): string => String(n).padStart(4, "0");

/** The full version: "26.4.0307", "26.4.0307-dirty", or "26.4.0307-dev" for a development build. */
export const fullVersion = (b: AppBuild): string =>
  `${b.display}${!b.release ? "-dev" : b.dirty ? "-dirty" : ""}`;

/** The statusbar's text: "v26.4.0307" (with the marker of fullVersion). */
export const buildText = (b: AppBuild): string => `v${fullVersion(b)}`;

/** The commit: "abc1234", "abc1234-dirty" when built with uncommitted changes, "unknown" without git. */
export const commitText = (b: AppBuild): string =>
  b.commit === null ? "unknown" : `${b.commit}${b.dirty ? "-dirty" : ""}`;

/** "2026-11-28 14:03 UTC" from the ISO build time (the time as is when it does not parse). */
export function dateText(iso: string): string {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

/** "Build 0307" or "Development build (build 0307)". */
const buildKind = (b: AppBuild): string =>
  b.release ? `Build ${padBuild(b.build)}` : `Development build (build ${padBuild(b.build)})`;

/** The hover text: the full version (and the package version), the build, the commit and the build time. */
export const buildDetails = (b: AppBuild): string =>
  [
    `Kodare ${fullVersion(b)} (package ${b.version})`,
    buildKind(b),
    `Commit ${commitText(b)}`,
    `Built ${dateText(b.date)}`,
  ].join("\n");

/** About's line: "Build 0307, commit abc1234, built 2026-11-28 14:03 UTC". */
export const buildSummary = (b: AppBuild): string =>
  `${buildKind(b)}, commit ${commitText(b)}, built ${dateText(b.date)}`;
