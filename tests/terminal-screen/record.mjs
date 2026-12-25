// Records a program in a terminal for compare.mjs: its output in the pieces it came in, and the changes of size.
//
//   node tests/terminal-screen/record.mjs <name> <cols> <rows> <steps.json> <program> [arguments]
//
// steps.json: a list of texts to type, numbers (seconds to wait) and {"resize": [cols, rows]}. xterm answers the
// program's questions. Claude Code only against tests/claude-compat/fakeapi.py, with a HOME and CLAUDE_CONFIG_DIR of its
// own as in drive.py there; `{"tui": "default"}` in its settings.json gives the interface without the alternate
// screen. No personal data: neither names nor home folders, nor the computer's name (`ls --hyperlink` writes it).
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { newTerminal } from "./widths.ts";

const here = import.meta.dirname;
const [name, cols, rows, steps, ...command] = process.argv.slice(2);
const size = [Number(cols), Number(rows)];
const lines = [{ size }];
const terminal = newTerminal({ cols: size[0], rows: size[1] });
const host = spawn("python3", ["-I", path.join(here, "ptyhost.py"), cols, rows, ...command], {
  stdio: ["pipe", "pipe", "inherit"],
});
let ended = false;
host.on("exit", () => (ended = true));
host.stdin.on("error", () => undefined);

/** To ptyhost.py: D (keys) or R (a size), the length, the bytes. */
const send = (kind, data) => {
  const bytes = Buffer.from(data);
  const head = Buffer.alloc(5);
  head.write(kind);
  head.writeUInt32BE(bytes.length, 1);
  host.stdin.write(Buffer.concat([head, bytes]));
};
terminal.onData((d) => send("D", d));
host.stdout.on("data", (d) => {
  lines.push({ b: d.toString("base64") });
  terminal.write(d);
});

const wait = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));
for (const step of JSON.parse(readFileSync(steps, "utf8"))) {
  if (ended) break;
  if (typeof step === "number") await wait(step);
  else if (typeof step === "string") {
    send("D", step);
    await wait(0.15);
  } else {
    lines.push(step);
    terminal.resize(...step.resize);
    send("R", step.resize.join(","));
  }
}
host.stdin.end();
await wait(0.7);
const file = path.join(here, "recordings", `${name}.jsonl.gz`);
writeFileSync(file, gzipSync(lines.map((l) => JSON.stringify(l)).join("\n")));
process.exit(0);
