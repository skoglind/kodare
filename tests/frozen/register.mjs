// Node module hooks (also for require()): apply build/frozenPrototypeFix.ts's rewrites to dependencies as they load,
// like the Vite build does. Used by tests/frozenPrototypeRuntime.test.ts.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { fixForFrozenPrototype } from "../../build/frozenPrototypeFix.ts";

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith("file:") || !url.includes("/node_modules/")) return result;
    const path = fileURLToPath(url);
    if (!/\.(m?js|cjs)$/.test(path)) return result;
    const source = result.source ?? readFileSync(path);
    const fixed = fixForFrozenPrototype(String(source), path);
    if (!fixed) return result;
    if (fixed.problems.length > 0) throw new Error(fixed.problems.join("\n"));
    return { ...result, source: fixed.code, shortCircuit: true };
  },
});
