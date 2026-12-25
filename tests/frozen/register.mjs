// Node module hooks, also for require(): build/frozenPrototypeFix.ts's rewrites on dependencies as
// they load, as the Vite build does.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { fixForFrozenPrototype } from "../../build/frozenPrototypeFix.ts";

registerHooks({
  // Kodare's own modules import each other without the `.ts` extension, as Vite allows.
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && context.parentURL?.endsWith(".ts"))
        return nextResolve(`${specifier}.ts`, context);
      throw e;
    }
  },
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
