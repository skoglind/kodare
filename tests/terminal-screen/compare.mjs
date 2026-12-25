// The app's model of a terminal's screen (src-tauri/crates/kodare-terminals/src/pty/screen/) against Kodare's own xterm.js, without a page.
//
//   npm run test:screen [-- points per recording: 60] [seed: 1] [part of a name: all]
//
// Each recording (recordings/, made by record.mjs) and each of the short outputs in cases.mjs is cut at random byte
// offsets, also inside sequences and characters. At each: the model shows what xterm shows and has given the same
// answers; a new xterm given the model's snapshot shows it too, and still does at every later point and at the end,
// changes of size included. Exits with 1 when something differs; a whole run without a difference writes compared.json,
// which tests/terminal-screen.test.ts holds against the versions in use. Known and not counted: marked below.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { answerStatusQuery } from "../../src/terminal/programStatus.ts";
import { cases } from "./cases.mjs";
import { COMPARED_FILE, versionsInUse } from "./versions.ts";
import { newTerminal } from "./widths.ts";

const here = import.meta.dirname;
const target =
  process.env.CARGO_TARGET_DIR ?? path.join(here, "../../.kodare/build/terminal-screen");
const [count, seed] = [Number(process.argv[2] ?? 60), Number(process.argv[3] ?? 1)];
const only = process.argv[4] ?? "";
const SCROLLBACK = 5000;
const SEP = "\x01";

function terminal(cols, rows) {
  const t = newTerminal({ cols, rows, scrollback: SCROLLBACK, cursorBlink: true, logLevel: "off" });
  t.answers = "";
  t.onData((d) => (t.answers += d));
  answerStatusQuery(t);
  return t;
}
const write = (t, bytes) => new Promise((done) => t.write(bytes, done));

function read(text) {
  const lines = text.trim().split("\n").map(JSON.parse);
  const events = lines
    .filter((l) => l.b || l.resize)
    .map((l) => (l.b ? Buffer.from(l.b, "base64") : l.resize));
  return { size: lines[0].size, events };
}

const color = (mode, c) => {
  if (mode === 0) return "-";
  return mode === 0x3000000 ? `#${c.toString(16).padStart(6, "0")}` : String(c);
};

function style(c, links) {
  let s = "";
  const extended = c.hasExtendedAttrs();
  if (c.isBold()) s += "b";
  if (c.isDim()) s += "d";
  if (c.isItalic()) s += "i";
  let underline = c.getUnderlineStyle();
  // xterm says "dashed" for every underlined link; the program's own style is below it.
  if (underline && extended && c.extended.urlId)
    underline = (c.extended._ext & 0x1c000000) >>> 26 || 1;
  if (underline) s += `u${underline}`;
  if (c.isInverse()) s += "v";
  if (c.isInvisible()) s += "h";
  if (c.isStrikethrough()) s += "s";
  if (extended && !c.isUnderlineColorDefault())
    s += `U${color(c.isUnderlineColorRGB() ? 0x3000000 : 1, c.getUnderlineColor())}`;
  const uri = extended && c.extended.urlId && links.getLinkData(c.extended.urlId)?.uri;
  if (uri) s += `L${uri}`;
  return `${color(c.getFgColorMode(), c.getFgColor())}/${color(c.getBgColorMode(), c.getBgColor())}/${s}`;
}

function grid(t, buffer) {
  const cell = t.buffer.active.getNullCell();
  const rows = [];
  for (let y = 0; y < buffer.lines.length; y++) {
    const line = buffer.lines.get(y);
    const [text, styles] = [[], []];
    for (let x = 0; x < t.cols; x++) {
      line.loadCell(x, cell);
      text.push(cell.getWidth() === 0 ? "" : cell.getChars() || " ");
      styles.push(style(cell, t._core._oscLinkService));
    }
    rows.push([text.join(SEP), styles.join(SEP), line.isWrapped]);
  }
  return { rows, x: buffer.x, y: buffer.y, h: buffer.ybase };
}

const MOUSE = { NONE: 0, X10: 9, VT200: 1000, DRAG: 1002, ANY: 1003 };
const ENCODING = { DEFAULT: 0, SGR: 1006, SGR_PIXELS: 1016 };

/** What `state` in src/main.rs says of the model. */
function state(t) {
  const { coreService, coreMouseService, _bufferService, _inputHandler, _oscLinkService } = t._core;
  const { normal, alt, active } = _bufferService.buffers;
  const m = coreService.decPrivateModes;
  return {
    main: grid(t, normal),
    alt: active === alt ? grid(t, alt) : null,
    title: _inputHandler._windowTitle,
    region: [active.scrollTop, active.scrollBottom],
    tabs: Object.keys(active.tabs)
      .map(Number)
      .filter((c) => active.tabs[c] && c < t.cols),
    pen: style(_inputHandler._curAttrData, _oscLinkService),
    modes: {
      appCursor: m.applicationCursorKeys,
      appKeypad: m.applicationKeypad,
      paste: m.bracketedPasteMode,
      origin: m.origin,
      focus: m.sendFocus,
      wrap: m.wraparound,
      insert: coreService.modes.insertMode,
      hidden: coreService.isCursorHidden,
      mouse: MOUSE[coreMouseService.activeProtocol],
      enc: ENCODING[coreMouseService.activeEncoding],
      sync: m.synchronizedOutput,
      revwrap: m.reverseWraparound,
      blinks: t.options.cursorBlink,
    },
  };
}

/** The styles of a row; the text colour of a blank does not show. */
function styles(row) {
  const text = row[0].split(SEP);
  return row[1].split(SEP).map((s, x) => {
    const [, bg, rest] = s.split("/");
    return text[x] === " " && !/[uvsL]/.test(rest) ? `*/${bg}/` : s;
  });
}

function differences(a, b) {
  const found = [];
  const same = (what, x, y) => {
    if (JSON.stringify(x) !== JSON.stringify(y)) found.push([what, x, y]);
  };
  for (const screen of ["main", "alt"]) {
    const [p, q] = [a[screen], b[screen]];
    same(`${screen} shown`, !!p, !!q);
    if (!p || !q) continue;
    same(`${screen} scrollback`, p.h, q.h);
    same(`${screen} cursor`, [p.x, p.y], [q.x, q.y]);
    for (let i = 1; i <= Math.min(p.rows.length, q.rows.length); i++) {
      const [r, s] = [p.rows.at(-i), q.rows.at(-i)];
      if (r[0] !== s[0]) same(`${screen} text`, r[0].replaceAll(SEP, ""), s[0].replaceAll(SEP, ""));
      else {
        const [f, g] = [styles(r), styles(s)];
        const x = f.findIndex((v, n) => v !== g[n]);
        if (x >= 0) {
          // Known: xterm gives the blank it leaves of half a wide character the current style, the model none.
          const blank = r[0].split(SEP)[x] === " ";
          // Known: xterm drops the address of a link with the row it began in, also when other rows still show it.
          const link = f[x].replace(/L.*/, "") === g[x].replace(/L.*/, "");
          const known = blank ? "known: blank in " : link ? "known: link in " : "";
          same(`${known}${screen} style`, f[x], g[x]);
        }
      }
      if (i < p.rows.length && i < q.rows.length) same(`${screen} wrapped`, r[2], s[2]);
    }
  }
  for (const k of ["title", "pen", "region", "tabs"]) same(k, a[k], b[k]);
  for (const k of Object.keys(a.modes)) same(`mode ${k}`, a.modes[k], b.modes[k]);
  return found;
}

function randomPoints(total) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const at = Array.from({ length: count - 1 }, () => 1 + Math.floor(next() * (total - 1)));
  return [...new Set([...at, total])].sort((a, b) => a - b);
}

async function compare(name, text, tmp) {
  const { size, events } = read(text);
  const total = events.filter(Buffer.isBuffer).reduce((n, b) => n + b.length, 0);
  const plain = path.join(tmp, "recording.jsonl");
  writeFileSync(plain, text);
  const args = ["points", plain, randomPoints(total).join(",")];
  const points = execFileSync(path.join(target, "release/terminal-screen"), args, {
    maxBuffer: 2 ** 32,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map(JSON.parse);

  const found = {};
  const note = (what, list) => {
    for (const [k, x, y] of list) {
      const e = (found[`${what}: ${k}`] ??= { n: 0, first: JSON.stringify([x, y]).slice(0, 200) });
      e.n++;
    }
  };
  const whole = terminal(...size);
  const attached = [];
  const all = async (bytes) => {
    for (const t of [whole, ...attached]) await write(t, bytes);
  };
  let [at, next] = [0, 0];
  for (const e of events) {
    if (!Buffer.isBuffer(e)) {
      for (const t of [whole, ...attached]) t.resize(...e);
      continue;
    }
    let from = 0;
    while (next < points.length && points[next].at <= at + e.length) {
      const p = points[next++];
      await all(e.subarray(from, p.at - at));
      from = p.at - at;
      const real = state(whole);
      note("model", differences(p.state, real));
      if (p.answers !== whole.answers) note("model", [["answers", p.answers, whole.answers]]);
      if (attached.length) note("attached earlier", differences(state(attached.at(-1)), real));
      const t = terminal(p.cols, p.rows);
      await write(t, Buffer.from(p.snap, "base64"));
      note("snapshot", differences(state(t), real));
      attached.push(t);
    }
    await all(e.subarray(from));
    at += e.length;
  }
  for (const t of attached) note("attached, at the end", differences(state(t), state(whole)));
  const cut = points.filter((p) => p.inside).length;
  console.log(
    `${name}: ${total} bytes, ${points.length} points, ${cut} inside a sequence or character`,
  );
  for (const [k, { n, first }] of Object.entries(found))
    console.log(`  ${k}: ${n}, first ${first}`);
  return Object.keys(found).some((k) => !k.includes("known: "));
}

const manifest = path.join(here, "Cargo.toml");
execFileSync("cargo", ["build", "--release", "-j", "4", "--manifest-path", manifest], {
  env: { ...process.env, CARGO_TARGET_DIR: target },
  stdio: "inherit",
});
const tmp = mkdtempSync(path.join(tmpdir(), "terminal-screen-"));
let failed = false;
try {
  const recording = (name) => gunzipSync(readFileSync(path.join(here, "recordings", name)));
  const recorded = readdirSync(path.join(here, "recordings")).map((n) => [n, `${recording(n)}`]);
  for (const [name, text] of [...cases, ...recorded])
    if (name.includes(only)) failed = (await compare(name, text, tmp)) || failed;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? "Differences found." : "No differences.");
if (!failed && only === "")
  writeFileSync(COMPARED_FILE, `${JSON.stringify(versionsInUse(), null, 2)}\n`);
process.exit(failed ? 1 : 0);
