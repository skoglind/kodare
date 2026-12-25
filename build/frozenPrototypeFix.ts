// Makes xterm.js and the editor's stream grammars work with Tauri's `freezePrototype`: assigning an
// inherited property, such as `ns.toString = fn` on a plain object, throws in strict mode when
// Object.prototype is frozen. Each assignment becomes an Object.defineProperty. The number of
// rewrites per file is fixed, so a changed dependency fails the build instead of the app.
import type { Plugin } from "vite";

/** By path suffix, with the exact number of changes expected in each. */
export const FROZEN_PROTOTYPE_TARGETS: Record<
  string,
  { rewrite: "toString" | "inherited" | "replace"; count: number; from?: string; to?: string }
> = {
  "@xterm/xterm/lib/xterm.mjs": { rewrite: "toString", count: 1 },
  "@xterm/addon-webgl/lib/addon-webgl.mjs": { rewrite: "toString", count: 1 },
  // `words()` builds keyword sets by assignment, and Kotlin's and Scala's sets hold "constructor".
  // Enumerable, as `contains()` asks `propertyIsEnumerable`.
  "@codemirror/legacy-modes/mode/clike.js": {
    rewrite: "replace",
    count: 1,
    from: "obj[words[i]] = true;",
    to: "Object.defineProperty(obj, words[i], { value: true, writable: true, enumerable: true, configurable: true });",
  },
};

/** `x.toString=y` as minified, with identifier receivers. */
export function rewriteToStringAssignments(code: string): { code: string; count: number } {
  let count = 0;
  const out = code.replace(
    /(?<![\w$.])([A-Za-z_$][\w$]*)\.toString=([A-Za-z_$][\w$]*)(?=[;,}])/g,
    (_m, target: string, value: string) => {
      count++;
      return `Object.defineProperty(${target},"toString",{value:${value},writable:!0,configurable:!0,enumerable:!0})`;
    },
  );
  return { code: out, count };
}

/** Counts the occurrences. */
function replaceExact(code: string, from: string, to: string): { code: string; count: number } {
  const parts = code.split(from);
  return { code: parts.join(to), count: parts.length - 1 };
}

/** Null when the module is not a target. `problems` lists counts that did not match. */
export function fixForFrozenPrototype(
  code: string,
  id: string,
): { code: string; targets: string[]; problems: string[] } | null {
  const path = id.split("?")[0]!.replace(/\\/g, "/");
  const targets = Object.entries(FROZEN_PROTOTYPE_TARGETS).filter(([t]) =>
    path.endsWith(t.split("#")[0]!),
  );
  if (targets.length === 0) return null;
  let out = code;
  const problems: string[] = [];
  for (const [target, { rewrite, count: expected, from, to }] of targets) {
    const result =
      rewrite === "toString" ? rewriteToStringAssignments(out) : replaceExact(out, from!, to!);
    if (result.count !== expected) {
      problems.push(
        `${target}: expected ${expected} change(s) for freezePrototype, found ${result.count} ` +
          "(the package changed; update build/frozenPrototypeFix.ts)",
      );
    }
    out = result.code;
  }
  return { code: out, targets: targets.map(([t]) => t), problems };
}

/**
 * In a build, every target must have been transformed: a renamed chunk after a dependency update
 * would otherwise fail only at runtime.
 */
export function frozenPrototypeFix(): Plugin {
  let building = false;
  const seen = new Set<string>();
  return {
    name: "kodare-frozen-prototype-fix",
    enforce: "pre",
    configResolved(config) {
      building = config.command === "build" && !config.build.watch;
    },
    transform(code, id) {
      const result = fixForFrozenPrototype(code, id);
      if (!result) return null;
      if (result.problems.length > 0) this.error(result.problems.join("\n"));
      for (const t of result.targets) seen.add(t);
      return { code: result.code, map: null };
    },
    buildEnd(error) {
      if (!building || error) return;
      const missing = Object.keys(FROZEN_PROTOTYPE_TARGETS).filter((t) => !seen.has(t));
      if (missing.length > 0) {
        this.error(
          `freezePrototype targets never transformed (renamed or no longer bundled?): ${missing.join(", ")}`,
        );
      }
    },
  };
}

/**
 * For Vite's dependency optimizer (Rolldown), which pre-bundles the grammars for `tauri dev`
 * without running the plugin above.
 */
export function frozenPrototypeFixForOptimizer() {
  return {
    name: "kodare-frozen-prototype-fix-deps",
    transform(code: string, id: string) {
      const result = fixForFrozenPrototype(code, id);
      if (!result) return null;
      if (result.problems.length > 0) throw new Error(result.problems.join("\n"));
      return { code: result.code, map: null };
    },
  };
}
