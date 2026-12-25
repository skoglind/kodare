import { expect, it } from "vitest";
import { escapeHtml } from "./escapeHtml";

it("escapes the four characters HTML reads", () => {
  expect(escapeHtml(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
});
