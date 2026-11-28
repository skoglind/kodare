// D-020: xterm and Mermaid's dependencies must run with Object.prototype frozen (Tauri `freezePrototype`). Checks the
// rewrites on the installed bundles and that the patched code no longer hits the frozen prototype; loading and parsing
// under a real frozen prototype is tests/frozenPrototypeRuntime.test.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fixForFrozenPrototype,
  FROZEN_PROTOTYPE_TARGETS,
  rewriteInheritedAssignments,
  rewriteToStringAssignments,
} from "../build/frozenPrototypeFix";

describe("frozenPrototypeFix", () => {
  const files = [...new Set(Object.keys(FROZEN_PROTOTYPE_TARGETS).map((t) => t.split("#")[0]!))];
  it.each(files)("rewrites exactly the expected assignments in %s", (file) => {
    const code = readFileSync(join(import.meta.dirname, "..", "node_modules", file), "utf8");
    const result = fixForFrozenPrototype(code, `/x/node_modules/${file}`);
    expect(result?.problems).toEqual([]);
    expect(result?.targets).toEqual(
      Object.keys(FROZEN_PROTOTYPE_TARGETS).filter((t) => t.split("#")[0] === file),
    );
  });

  it("leaves member-expression receivers and used values alone", () => {
    expect(rewriteToStringAssignments("a.b.toString=c;").count).toBe(0);
    expect(rewriteToStringAssignments("f(a.toString=c)").count).toBe(0);
    expect(rewriteToStringAssignments("x=1;a.toString=c,b()").count).toBe(1);
  });

  it("the rewritten form works where the assignment throws under a frozen prototype", () => {
    const run = (src: string) => {
      // A fresh object whose prototype has a read-only toString, like Object.prototype after freezing.
      const frozenProto = Object.freeze({ toString: () => "inherited" });
      return new Function("ns", "fn", `"use strict"; ${src}; return ns.toString();`)(
        Object.create(frozenProto),
        () => "own",
      );
    };
    expect(() => run("ns.toString=fn")).toThrow(TypeError);
    const { code, count } = rewriteToStringAssignments("ns.toString=fn;");
    expect(count).toBe(1);
    expect(run(code)).toBe("own");
  });

  it("dayjs-style prototype assignments work under a frozen prototype after the rewrite", () => {
    const run = (src: string) => {
      const frozenProto = Object.freeze({ valueOf: () => 0, toString: () => "inherited" });
      return new Function(
        "proto",
        `"use strict"; var m = proto; ${src}; return [m.valueOf(), m.toString()];`,
      )(Object.create(frozenProto));
    };
    const src = "m.valueOf=function(){return 7},m.toString=function(){return 's'}";
    expect(() => run(src)).toThrow(TypeError);
    const { code, count } = rewriteInheritedAssignments(src);
    expect(count).toBe(2);
    expect(run(code)).toEqual([7, "s"]);
    expect(rewriteInheritedAssignments("x == y.toString; a.valueOf == b").count).toBe(0);
    // Member-chain receivers and chained assignments keep their meaning.
    const chained = rewriteInheritedAssignments(
      "F.prototype.toJSON = F.prototype.valueOf = F.prototype.value = v; p.constructor = C;",
    );
    expect(chained.count).toBe(2);
    const F = function () {} as unknown as { prototype: Record<string, unknown> };
    Object.setPrototypeOf(F.prototype, Object.freeze({ valueOf: () => 0, constructor: Object }));
    const p = Object.create(Object.freeze({ constructor: Object }));
    new Function("F", "p", "C", "v", `"use strict"; ${chained.code}`)(F, p, F, "V");
    expect([F.prototype.toJSON, F.prototype.valueOf, F.prototype.value, p.constructor]).toEqual([
      "V",
      "V",
      "V",
      F,
    ]);
  });
});
