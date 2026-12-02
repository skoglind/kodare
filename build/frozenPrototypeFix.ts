// Vite plugin: makes xterm.js, Mermaid's dependencies and the editor's stream grammars work with Tauri's
// `freezePrototype` (D-020).
//
// xterm 6 and its WebGL addon bundle a VS Code namespace that assigns `ns.toString = fn` on a plain object. With
// Object.prototype frozen, that assignment hits the inherited read-only `toString` and throws in strict mode (the
// "override mistake"), so the app never starts. The assignment is rewritten to Object.defineProperty, which defines
// an own property instead. The expected number of rewrites per file is fixed: if an xterm update changes the code,
// the build fails instead of the app failing at runtime.
import type { Plugin } from "vite";

/** Files to patch, matched by path suffix, with the rewrite and the exact number of changes expected in each. */
export const FROZEN_PROTOTYPE_TARGETS: Record<
  string,
  { rewrite: "toString" | "inherited" | "replace"; count: number; from?: string; to?: string }
> = {
  "@xterm/xterm/lib/xterm.mjs": { rewrite: "toString", count: 1 },
  "@xterm/addon-webgl/lib/addon-webgl.mjs": { rewrite: "toString", count: 1 },
  // Mermaid's dependencies (T-M3-09): prototypes and plain objects get `toString` / `valueOf` / `constructor` by
  // assignment.
  "dayjs/dayjs.min.js": { rewrite: "inherited", count: 2 },
  "dayjs/plugin/duration.js": { rewrite: "inherited", count: 1 },
  "d3-color/dist/d3-color.mjs": { rewrite: "inherited", count: 1 },
  "d3-format/dist/d3-format.mjs": { rewrite: "inherited", count: 2 },
  // lodash (F-T-M3-09-07): `mixin` copies every enumerable static method onto `lodash.prototype`, which inherits the
  // frozen `toString`, so the static `lodash.toString` would make it throw. It is defined non-enumerable instead, so
  // `mixin` skips it. Known cost: `_.chain(x).toString()` gives "[object Object]" (nothing in the bundle uses it).
  // Must come before the "inherited" entry for the same file.
  "lodash-es/lodash.default.js#toString": {
    rewrite: "replace",
    count: 1,
    from: "lodash.toString = lang.toString;",
    to: 'Object.defineProperty(lodash, "toString", { value: lang.toString, writable: true, configurable: true });',
  },
  // `lodash.prototype.valueOf = …` on the wrapper prototype.
  "lodash-es/lodash.default.js": { rewrite: "inherited", count: 1 },
  // elkjs (GWT-compiled, Mermaid's ELK layout): java.lang.Object's prototype gets `toString`.
  "elkjs/lib/elk.bundled.js": { rewrite: "inherited", count: 1 },
  // Mermaid's bundled js-yaml (YAMLException).
  "mermaid/dist/chunks/mermaid.core/chunk-HPSUCWAI.mjs": { rewrite: "inherited", count: 2 },
  // Mermaid's parser bundle: vscode-jsonrpc's `Trace.toString = …` on a namespace object, chevrotain's
  // `derivedConstructor.prototype.constructor = …` on a plain object.
  "@mermaid-js/parser/dist/chunks/mermaid-parser.core/chunk-NGNAAXSQ.mjs": {
    rewrite: "inherited",
    count: 3,
  },
  // chevrotain itself (Mermaid's usecase diagram imports it directly): the same CST visitor code.
  "chevrotain/lib/src/parse/cst/cst_visitor.js": { rewrite: "inherited", count: 2 },
  // layout-base (cose-bilkent / fcose layouts: mindmap, architecture), both installed copies.
  "layout-base/layout-base.js": { rewrite: "inherited", count: 1 },
  // The C-family stream modes (T-INV-62): `words()` builds keyword sets by assignment, and Kotlin's and Scala's sets
  // hold "constructor", so the module throws on load. Defined as own enumerable properties instead (`contains()` asks
  // `propertyIsEnumerable`).
  "@codemirror/legacy-modes/mode/clike.js": {
    rewrite: "replace",
    count: 1,
    from: "obj[words[i]] = true;",
    to: "Object.defineProperty(obj, words[i], { value: true, writable: true, enumerable: true, configurable: true });",
  },
  // cytoscape copies selector methods onto Selector.prototype with Object.assign, including "toString".
  "cytoscape/dist/cytoscape.esm.mjs": {
    rewrite: "replace",
    count: 1,
    from: "var selfn = Selector.prototype;",
    to: 'var selfn = Object.defineProperty(Selector.prototype, "toString", { value: void 0, writable: true, configurable: true });',
  },
};

/** Rewrites `x.toString=y` (minified, identifier receivers) as `Object.defineProperty(...)`. */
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

/**
 * Lets `r.toString = …` (also `valueOf`, `toLocaleString`, `constructor`; `r` an identifier or a member chain like
 * `F.prototype`) succeed when the inherited property is read-only: the receiver gets an own writable property first.
 * `Object.defineProperty` returns its object, so `Object.defineProperty(r,…).toString = …` stays one assignment and
 * keeps chains like `a.valueOf = b.valueOf = c` intact.
 */
export function rewriteInheritedAssignments(code: string): { code: string; count: number } {
  let count = 0;
  const out = code.replace(
    /(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.(toString|valueOf|toLocaleString|constructor)\s*=(?!=)/g,
    (_m, target: string, name: string) => {
      count++;
      return `Object.defineProperty(${target},"${name}",{value:void 0,writable:!0,configurable:!0}).${name}=`;
    },
  );
  return { code: out, count };
}

/** Replaces an exact snippet, counting occurrences. */
export function replaceExact(
  code: string,
  from: string,
  to: string,
): { code: string; count: number } {
  const parts = code.split(from);
  return { code: parts.join(to), count: parts.length - 1 };
}

/** The rewrites for one module, or null when it is not a target. `problems` lists counts that did not match. */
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
      rewrite === "toString"
        ? rewriteToStringAssignments(out)
        : rewrite === "inherited"
          ? rewriteInheritedAssignments(out)
          : replaceExact(out, from!, to!);
    if (result.count !== expected) {
      problems.push(
        `${target}: expected ${expected} change(s) for freezePrototype, found ${result.count} ` +
          "(the package changed; update build/frozenPrototypeFix.ts, see D-020)",
      );
    }
    out = result.code;
  }
  return { code: out, targets: targets.map(([t]) => t), problems };
}

/**
 * The plugin. In a build, every target must have been transformed: a renamed chunk after a dependency update would
 * otherwise slip through and fail only at runtime (F-T-M3-09-06).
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
          `freezePrototype targets never transformed (renamed or no longer bundled? see D-020): ${missing.join(", ")}`,
        );
      }
    },
  };
}

/**
 * The same rewrites for Vite's dependency optimizer (Rolldown), which pre-bundles Mermaid and its CommonJS
 * dependencies for `tauri dev` without running the plugin above (F-T-M3-09-03).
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
