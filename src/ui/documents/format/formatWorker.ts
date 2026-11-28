// Formats JavaScript for the View (REQ-DOC-22, D-059) off the UI thread: Prettier's standalone build with its Babel
// and estree plugins, loaded only when a JavaScript file is first viewed. The file itself is never touched.
import type { FormatRequest, FormatResponse } from "./formatter";

const loaded = Promise.all([
  import("prettier/standalone"),
  import("prettier/plugins/babel"),
  import("prettier/plugins/estree"),
]);

self.onmessage = async (e: MessageEvent<FormatRequest>) => {
  const { id, text } = e.data;
  let reply: FormatResponse;
  try {
    const [prettier, babel, estree] = await loaded;
    const formatted = await prettier.format(text, {
      parser: "babel",
      plugins: [babel, estree],
      printWidth: 100,
    });
    reply = { id, ok: true, text: formatted };
  } catch (err) {
    const loc = (err as { loc?: { start?: { line?: number } } }).loc;
    const message = err instanceof Error ? err.message.split("\n")[0]! : String(err);
    reply = { id, ok: false, message, line: loc?.start?.line ?? null };
  }
  (self as unknown as Worker).postMessage(reply);
};
