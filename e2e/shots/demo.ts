// Demo projects for the website and manual screenshots (T-PUB-09, TASK-000133): "aurora", a small Rust weather
// forecaster with a short Git history (one commit not pushed to its demo remote), a staged and an unstaged change (for
// the Git widget and the diff), a Markdown spec, a PDF report, a CSV of observations and an AI workspace with a
// worklog, tasks for both assignees in every status and decisions (one blocking a task, normal ones, one for the run
// to answer in Kodare); "nimbus" (a pending decision of its own) and "cirrus", so the project tabs show more than one.
// Everything is made up; the Git identity is an example.com one. The tasks and decisions are made with the app's own
// `kodare-task` and `kodare-decision`, as Claude Code makes them.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The folder of the demo remotes, beside the projects (build/site-screenshots.sh removes it with them). */
export const DEMO_REMOTES = ".remotes";
/** Everything the demo makes in its folder (the marker file aside). */
export const DEMO_ENTRIES = ["aurora", "nimbus", "cirrus", DEMO_REMOTES];
/** The tasks README Kodare writes into a tasks folder that has none (this checkout's template). */
const TASKS_README = join(import.meta.dirname, "../../src-tauri/templates/tasks-README.md");

const README = `# Aurora

A small command-line weather forecaster written in Rust. It fetches a forecast, caches it locally and prints a
compact summary for the next few days.

## Features

- **Fast** — answers from the local cache when the forecast is fresh
- **Offline-friendly** — falls back to the last known forecast
- **Readable** — compact, colour-coded output in any terminal

## Commands

| Command        | What it does             | Default |
| -------------- | ------------------------ | ------- |
| \`aurora now\`   | Current conditions       | —       |
| \`aurora week\`  | Seven-day summary        | 7 days  |
| \`aurora cache\` | Show or clear the cache  | show    |

## Getting started

\`\`\`sh
cargo build --release
./target/release/aurora week --city Uppsala
\`\`\`

> The forecast data comes from a public weather API. See [docs/architecture.md](docs/architecture.md) for how the
> pieces fit together.
`;

const ARCHITECTURE = `# Architecture

Aurora has three parts:

1. **forecast** — fetches the forecast for a city and parses it into days.
2. **cache** — keeps the last forecast per city for 30 minutes (\`~/.cache/aurora\`).
3. **main** — the command line: \`now\`, \`week\` and \`cache\`.

A request first asks the cache; only a missing or stale entry goes to the network. When the network is down, the
last cached forecast is shown with its age.
`;

const MAIN_RS = `mod cache;
mod forecast;

use std::env;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let city = flag(&args, "--city").unwrap_or_else(|| "Uppsala".to_string());
    match args.first().map(String::as_str) {
        Some("now") => print_now(&city),
        Some("week") | None => print_week(&city, 7),
        Some("cache") => cache::show(),
        Some(other) => eprintln!("unknown command: {other}"),
    }
}

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn print_now(city: &str) {
    let today = forecast::get(city, 1);
    if let Some(day) = today.first() {
        println!("{city}: {} {:.0}°C, wind {:.0} m/s", day.icon(), day.temp, day.wind);
    }
}

fn print_week(city: &str, days: usize) {
    for day in forecast::get(city, days) {
        println!("{:<10} {} {:>4.0}°C  {:>3.0} m/s", day.name, day.icon(), day.temp, day.wind);
    }
}
`;

const FORECAST_RS = (withRetry: boolean) => `use crate::cache;

/// One day of the forecast.
#[derive(Debug, Clone)]
pub struct Day {
    pub name: String,
    pub temp: f64,
    pub wind: f64,
    pub rain: f64,
}

impl Day {
    /// A one-character summary of the weather.
    pub fn icon(&self) -> &'static str {
        match (self.rain, self.temp) {
            (r, _) if r > 2.0 => "☂",
            (_, t) if t < 0.0 => "❄",
            (r, _) if r > 0.2 => "☁",
            _ => "☀",
        }
    }
}

/// The forecast for \`city\`, \`days\` days ahead: from the cache when it is fresh, else from the network.
pub fn get(city: &str, days: usize) -> Vec<Day> {
    if let Some(cached) = cache::fresh(city) {
        return cached.into_iter().take(days).collect();
    }
${
  withRetry
    ? `    // Retry once: the weather API drops a request now and then.
    let fetched = fetch(city).or_else(|_| fetch(city));
    match fetched {`
    : `    match fetch(city) {`
}
        Ok(forecast) => {
            cache::store(city, &forecast);
            forecast.into_iter().take(days).collect()
        }
        Err(_) => cache::last(city).unwrap_or_default(),
    }
}

fn fetch(city: &str) -> Result<Vec<Day>, String> {
    // The demo has no network: a fixed forecast.
    let _ = city;
    Ok(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
        .iter()
        .enumerate()
        .map(|(i, name)| Day {
            name: name.to_string(),
            temp: 4.0 + i as f64 * 1.5,
            wind: 3.0 + (i % 3) as f64,
            rain: if i % 4 == 1 { 3.0 } else { 0.0 },
        })
        .collect())
}
`;

const CACHE_RS = `use crate::forecast::Day;

/// How long a cached forecast is fresh, in minutes.
pub const FRESH_MINUTES: u64 = 30;

pub fn fresh(_city: &str) -> Option<Vec<Day>> {
    None
}

pub fn last(_city: &str) -> Option<Vec<Day>> {
    None
}

pub fn store(_city: &str, _forecast: &[Day]) {}

pub fn show() {
    println!("cache: empty (forecasts stay fresh for {FRESH_MINUTES} minutes)");
}
`;

const CARGO = `[package]
name = "aurora"
version = "0.3.0"
edition = "2021"
description = "A small command-line weather forecaster"

[dependencies]
`;

const WORKLOG = `# Worklog

## Current state

- Task: retry a failed forecast request once (\`src/forecast.rs\`), uncommitted.
- Next: a test for the retry; then the \`--units\` flag.

## Entries

- Cache forecasts for 30 minutes (\`src/cache.rs\`); committed.
- AI workspace added.
`;

const NIMBUS_README = `# Nimbus

A tiny web dashboard for Aurora's forecasts.

- \`npm start\` — serve the dashboard on port 8080
- \`npm test\` — run the tests
`;

const UNITS_SPEC = `# The \`--units\` flag

Aurora prints Celsius and metres per second today. This spec adds a flag to choose the units, and a default that
follows the decision on default units (DEC-000001).

> **Note:** the flag only changes how values are printed. The cache keeps SI units, so a cached forecast is never
> converted twice.

## Units

| Flag value   | Temperature   | Wind speed    | Rain |
| ------------ | ------------- | ------------- | ---- |
| \`metric\`   | °C            | m/s           | mm   |
| \`imperial\` | °F            | mph           | in   |
| \`locale\`   | from \`LANG\` | from \`LANG\` | mm   |

## How a value is printed

\`\`\`mermaid
flowchart LR
    A[Forecast in SI units] --> B{--units given?}
    B -- yes --> C[Convert to the flag's units]
    B -- no --> D[Default units] --> C
    C --> E[Print the week]
\`\`\`

## Done when

- [x] The conversions have unit tests
- [x] \`aurora week --units imperial\` prints °F and mph
- [ ] The default follows DEC-000001
- [ ] The README lists the flag
`;

const STATIONS = [
  { name: "Uppsala", lat: 59.86, lon: 17.64, elev: 24, mean: 3.4, rain: 41.2 },
  { name: "Kiruna", lat: 67.85, lon: 20.23, elev: 452, mean: -7.9, rain: 32.6 },
  { name: "Visby", lat: 57.64, lon: 18.29, elev: 47, mean: 5.8, rain: 58.0 },
  { name: "Lund", lat: 55.7, lon: 13.19, elev: 73, mean: 6.1, rain: 63.4 },
  { name: "Umeå", lat: 63.83, lon: 20.26, elev: 14, mean: -1.2, rain: 47.9 },
];

/** 30 observations: five stations, six days. Made up, but plausible for late November. */
export function observations(): string {
  const skies = ["clear", "partly cloudy", "overcast", "light rain", "snow showers", "fog"];
  const lines = ["date,station,temp_c,wind_ms,gust_ms,rain_mm,humidity_pct,pressure_hpa,sky"];
  for (let d = 0; d < 6; d++) {
    STATIONS.forEach((s, i) => {
      const temp = s.mean + Math.sin(d * 1.3 + i) * 2.4;
      const wind = 3 + ((d * 7 + i * 3) % 6) + (i === 2 ? 2.5 : 0);
      const rain = (d + i) % 4 === 1 ? 2 + ((d * 3 + i) % 5) * 0.8 : (d + i) % 3 === 0 ? 0.4 : 0;
      const sky =
        d === 4 && i === 1
          ? skies[5]
          : rain > 1.5
            ? temp < 0
              ? skies[4]
              : skies[3]
            : skies[(d * 2 + i) % 3];
      lines.push(
        [
          `2026-11-${String(23 + d).padStart(2, "0")}`,
          s.name,
          temp.toFixed(1),
          wind.toFixed(1),
          (wind * 1.6).toFixed(1),
          rain.toFixed(1),
          String(Math.round(78 + Math.cos(d + i) * 12)),
          (1012 + Math.sin(d * 0.7 + i * 0.4) * 9).toFixed(1),
          sky,
        ].join(","),
      );
    });
  }
  return `${lines.join("\n")}\n`;
}

/** A PDF string literal: the bytes are WinAnsi (Latin-1 for these characters), with ( ) \ escaped. */
const pdfText = (s: string) => `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;

/**
 * A small, valid PDF (one A4 page, the standard Helvetica fonts, no tool needed): Aurora's November station report,
 * with a heading, a paragraph, a table of the stations and a bar chart of their mean temperatures.
 */
export function stationReportPdf(): Buffer {
  const ops: string[] = [];
  const text = (x: number, y: number, size: number, s: string, bold = false) =>
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${x} ${y} Td ${pdfText(s)} Tj ET`);
  const fill = (r: number, g: number, b: number) => ops.push(`${r} ${g} ${b} rg`);
  const rect = (x: number, y: number, w: number, h: number) => ops.push(`${x} ${y} ${w} ${h} re f`);
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    ops.push(`${x1} ${y1} m ${x2} ${y2} l S`);

  fill(0.11, 0.31, 0.55);
  rect(0, 782, 595, 60);
  fill(1, 1, 1);
  text(48, 806, 22, "Aurora - Station report", true);
  text(440, 806, 12, "November 2026");
  fill(0.15, 0.15, 0.15);
  text(48, 748, 13, "Summary", true);
  [
    "Five stations reported every day from 1 to 30 November. Kiruna stayed below freezing for",
    "most of the month; Lund and Visby were the mildest. Rain was close to the 1991-2020 normal",
    "everywhere except Visby, which had a wet last week. Aurora's forecasts for the next day were",
    "within 1.5 °C of the observed mean on 26 of 30 days.",
  ].forEach((l, i) => text(48, 728 - i * 16, 10.5, l));

  text(48, 642, 13, "Stations", true);
  const cols = [48, 150, 230, 310, 390, 470];
  const heads = ["Station", "Latitude", "Longitude", "Elevation", "Mean temp", "Rain"];
  fill(0.92, 0.94, 0.97);
  rect(44, 606, 507, 24);
  fill(0.15, 0.15, 0.15);
  heads.forEach((h, i) => text(cols[i]!, 614, 10, h, true));
  ops.push("0.75 0.78 0.82 RG 0.6 w");
  STATIONS.forEach((s, r) => {
    const y = 588 - r * 22;
    [
      s.name,
      `${s.lat.toFixed(2)} N`,
      `${s.lon.toFixed(2)} E`,
      `${s.elev} m`,
      `${s.mean.toFixed(1)} °C`,
      `${s.rain.toFixed(1)} mm`,
    ].forEach((v, i) => text(cols[i]!, y, 10, v));
    line(44, y - 7, 551, y - 7);
  });

  text(48, 450, 13, "Mean temperature by station (°C)", true);
  const zero = 330;
  ops.push("0.4 0.4 0.4 RG 0.8 w");
  line(60, zero, 540, zero);
  STATIONS.forEach((s, i) => {
    const x = 90 + i * 90;
    const h = s.mean * 12;
    if (s.mean >= 0) fill(0.85, 0.45, 0.2);
    else fill(0.25, 0.5, 0.8);
    rect(x, Math.min(zero, zero + h), 50, Math.abs(h));
    fill(0.15, 0.15, 0.15);
    text(x + 12, s.mean >= 0 ? zero + h + 6 : zero + h - 14, 10, s.mean.toFixed(1));
    text(x + 4, 192, 10, s.name);
  });
  fill(0.45, 0.45, 0.45);
  text(
    48,
    150,
    9,
    "Observations: data/observations.csv. Normals: the 1991-2020 period. Made-up demo data.",
  );
  text(48, 60, 9, "Aurora 0.3.0 - generated 2026-12-01");
  text(520, 60, 9, "Page 1");

  const content = Buffer.from(ops.join("\n"), "latin1");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R " +
      "/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content.toString("latin1")}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Title (Aurora station report, November 2026) /Author (Aurora Dev) >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** A task the demo creates with `kodare-task new`, and what happens to it afterwards (the CLI's own commands). */
interface DemoTask {
  title: string;
  labels: string[];
  assignee?: "claude" | "user" | "none";
  /** Who creates and moves it (`--as`): Claude Code unless the user. */
  by?: "user";
  description: string;
  doneWhen: string[];
  /** Commands run after `new`, `<id>` replaced by the task's ID. */
  then?: string[][];
}

const TASKS: DemoTask[] = [
  {
    title: "Cache forecasts for 30 minutes",
    labels: ["feature"],
    description:
      "Keep the last forecast per city in `~/.cache/aurora` and answer from it while it is fresh.",
    doneWhen: ["A fresh forecast is read from the cache", "Stale entries go to the network"],
    then: [
      ["start", "<id>"],
      ["done", "<id>", "--summary", "Cache in src/cache.rs, fresh for 30 minutes; tests green"],
    ],
  },
  {
    title: "Fix the wind speed rounding in aurora now",
    labels: ["bug"],
    assignee: "user",
    by: "user",
    description:
      "`aurora now` rounds 3.5 m/s down to 3; it should round half up like `aurora week`.",
    doneWhen: ["Both commands round the same way"],
    then: [
      ["start", "<id>"],
      ["done", "<id>", "--summary", "Fixed with a shared format helper"],
    ],
  },
  {
    title: "Retry a failed forecast request once",
    labels: ["feature"],
    description:
      "The weather API drops a request now and then: retry once before falling back to the cache.",
    doneWhen: ["One retry on a network error", "No retry on a 4xx answer", "A test covers both"],
  },
  {
    title: "Add the --units flag",
    labels: ["feature"],
    description: "Choose metric or imperial units on the command line; see docs/units.md.",
    doneWhen: ["`--units metric|imperial|locale` works", "The README lists the flag"],
    then: [["block", "<id>", "--reason", "Waiting for DEC-000001 (the default units)"]],
  },
  {
    title: "Write the November station report",
    labels: ["docs"],
    assignee: "user",
    by: "user",
    description:
      "A one-page PDF from `data/observations.csv`: the stations, their means and a chart.",
    doneWhen: ["docs/station-report.pdf is committed"],
    then: [["start", "<id>"]],
  },
  {
    title: "Show the age of a cached forecast when offline",
    labels: ["feature"],
    description: "When the network is down, print the last forecast with how old it is.",
    doneWhen: ["`aurora week` offline says “cached 2 h ago”"],
    then: [
      ["start", "<id>"],
      [
        "review",
        "<id>",
        "--summary",
        "Offline output names the cache age; tested with the network off",
      ],
    ],
  },
  {
    title: "Colour-code temperatures in aurora week",
    labels: ["feature"],
    assignee: "user",
    by: "user",
    description:
      "Blue below 0 °C, amber above 20 °C; plain text when the output is not a terminal.",
    doneWhen: ["Colours only on a terminal", "`NO_COLOR` is respected"],
  },
  {
    title: "Add a test for the retry",
    labels: ["test"],
    description: "A fake fetch that fails once, then answers.",
    doneWhen: ["The test fails without the retry"],
  },
  {
    title: "Read settings from ~/.config/aurora/config.toml",
    labels: ["feature"],
    description: "The default city and units, so `aurora week` needs no flags.",
    doneWhen: ["The file is optional", "Flags win over the file"],
  },
  {
    title: "Package Aurora as an RPM",
    labels: ["packaging"],
    assignee: "none",
    description: "A spec file for Fedora; not planned for this release yet.",
    doneWhen: ["`rpmbuild` builds it"],
  },
];

/** Claude Code's one task in progress (the worklog names it), started after the others. */
const IN_PROGRESS = "Retry a failed forecast request once";

/** Decision drafts for `kodare-decision new`, in the order they are created (DEC-000001 …). */
const AURORA_DECISIONS = [
  // DEC-000001: blocking, with option previews, a yes/no question and Claude's recommendation.
  `schema_version: 1
title: Default units for temperatures and wind speeds
category: interface
priority: blocking
blocking: [TASK-000004]
context:
  description: |
    \`aurora week\` prints Celsius and metres per second. Users abroad have asked for Fahrenheit and miles per hour,
    and the \`--units\` flag (TASK-000004) needs a default.
  why_human_input: The default is visible to every user and hard to change once scripts depend on it.
  impact: Decides the default of the \`--units\` flag; TASK-000004 waits for it.
  task_id: TASK-000004
  files:
    - path: src/main.rs
      line: 32
      note: where the week is printed
    - path: docs/units.md
      note: the flag's spec
questions:
  - id: default_units
    header: Default
    prompt: Which units should Aurora use by default?
    type: single
    options:
      - id: metric
        label: Metric (°C, m/s)
        description: As today.
        preview:
          kind: code
          language: text
          content: |
            Mon        ☀    4°C    3 m/s
            Tue        ☂    6°C    4 m/s
      - id: locale
        label: From the locale
        description: Fahrenheit and mph where the locale uses them (\`LANG\`).
        preview:
          kind: code
          language: text
          content: |
            $ LANG=en_US.UTF-8 aurora week
            Mon        ☀   39°F    7 mph
      - id: imperial
        label: Imperial (°F, mph)
  - id: flag
    header: Flag
    prompt: Add a --units flag to override the default?
    type: yes_no
recommendation:
  - question_id: default_units
    option_ids: [locale]
    rationale: Most users get their own units without a flag.
  - question_id: flag
    option_ids: ["yes"]
    rationale: Scripts can pin the units whatever the locale.
`,
  // DEC-000002: normal; Claude Code goes on with its recommendation meanwhile.
  `schema_version: 1
title: Where the forecast cache lives
category: persistence
priority: normal
blocking: []
context:
  description: |
    The cache is in \`~/.cache/aurora\` today. Claude Code continues with the recommendation (the XDG cache folder)
    until this is answered; moving it later only costs one cold start.
  why_human_input: A folder users see; either choice works.
  impact: The cache's path in src/cache.rs.
  files:
    - path: src/cache.rs
      line: 3
questions:
  - id: location
    header: Location
    prompt: Where should Aurora keep its cache?
    type: single
    options:
      - id: xdg
        label: The XDG cache folder
        description: "\`$XDG_CACHE_HOME/aurora\`, else \`~/.cache/aurora\`."
      - id: home
        label: A dot folder in the home folder
        description: "\`~/.aurora/cache\`."
recommendation:
  - question_id: location
    option_ids: [xdg]
    rationale: Desktop cleaners and backups know the XDG cache folder.
`,
  // DEC-000003: normal; the screenshot run answers it in Kodare (and corrects the answer), for the history.
  `schema_version: 1
title: How often to retry a failed forecast request
category: architecture
priority: normal
blocking: []
context:
  description: The weather API drops about one request in fifty. TASK-000003 adds a retry.
  why_human_input: More retries make a dead network slower to notice.
  impact: The retry loop in src/forecast.rs.
  task_id: TASK-000003
questions:
  - id: retries
    header: Retries
    prompt: How many times should Aurora retry a failed request?
    type: single
    options:
      - id: once
        label: Once, at once
      - id: three
        label: Three times with backoff
        description: After 1 s, 2 s and 4 s.
      - id: never
        label: Never
recommendation:
  - question_id: retries
    option_ids: [once]
    rationale: Enough for a dropped request; a dead network still shows within seconds.
`,
  // DEC-000004: normal, but only the user may answer it.
  `schema_version: 1
title: Licence for the first public release
category: product
priority: normal
blocking: []
requires_human: true
context:
  description: Aurora gets its first public release; the repository has no licence yet.
  why_human_input: A licence is the owner's choice.
  impact: The LICENSE file and the \`license\` field in Cargo.toml.
questions:
  - id: licence
    header: Licence
    prompt: Which licence should Aurora use?
    type: single
    options:
      - id: mit_apache
        label: MIT OR Apache-2.0
        description: The usual pair for Rust crates.
      - id: gpl
        label: GPL-3.0-or-later
recommendation:
  - question_id: licence
    option_ids: [mit_apache]
    rationale: What most Rust crates use; easy for others to reuse.
`,
];

const NIMBUS_DECISION = `schema_version: 1
title: The dashboard's default port
category: interface
priority: normal
blocking: []
context:
  description: Nimbus listens on 8080, which clashes with common development servers.
  why_human_input: Users bookmark the address.
  impact: server.js and the README.
questions:
  - id: port
    header: Port
    prompt: Which port should Nimbus use by default?
    type: single
    options:
      - id: p8080
        label: 8080 (as today)
      - id: p4180
        label: "4180"
recommendation:
  - question_id: port
    option_ids: [p4180]
    rationale: Free on most machines.
`;

const CIRRUS_README = `# Cirrus

Imports weather station observations into the CSV files Aurora reads.

\`\`\`sh
python -m cirrus import stations.json --out data/observations.csv
\`\`\`
`;

const CIRRUS_PY = `"""Turns a station feed (JSON) into Aurora's observations CSV."""
import csv
import json
import sys

FIELDS = ["date", "station", "temp_c", "wind_ms", "rain_mm"]


def convert(feed: str, out: str) -> int:
    with open(feed, encoding="utf-8") as f:
        rows = json.load(f)["observations"]
    with open(out, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows({k: r[k] for k in FIELDS} for r in rows)
    return len(rows)


if __name__ == "__main__":
    print(convert(sys.argv[1], sys.argv[2]), "rows")
`;

function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function git(cwd: string, ...args: string[]) {
  const r = spawnSync(
    "git",
    [
      "-c",
      "user.name=Aurora Dev",
      "-c",
      "user.email=dev@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: "2026-11-20T10:00:00",
        GIT_COMMITTER_DATE: "2026-11-20T10:00:00",
      },
    },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
}

/** The app's own CLIs, as Claude Code runs them next to Kodare. */
export interface DemoClis {
  decision: string;
  task: string;
}

/** Runs one of the CLIs; `input` goes to its standard input (a draft given as `-`). */
function cli(program: string, args: string[], input?: string): string {
  const r = spawnSync(program, args, { encoding: "utf8", input });
  if (r.status !== 0) throw new Error(`${program} ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

/** A task draft as `kodare-task new` reads it (the tasks README's "A draft for `new`"). */
function taskDraft(t: DemoTask): string {
  return [
    "---",
    `title: ${JSON.stringify(t.title)}`,
    `labels: [${t.labels.join(", ")}]`,
    ...(t.assignee ? [`assignee: ${t.assignee}`] : []),
    "---",
    "",
    "## Description",
    "",
    t.description,
    "",
    "## Done when",
    "",
    ...t.doneWhen.map((d) => `- [ ] ${d}`),
    "",
  ].join("\n");
}

/** Creates the tasks with `kodare-task` and moves them through their statuses, as Claude Code and the user would. */
function makeTasks(dir: string, program: string) {
  const ids: string[] = [];
  for (const t of TASKS) {
    const as = ["--as", t.by ?? "claude"];
    const out = cli(program, ["--dir", dir, "new", "-", ...as], taskDraft(t));
    const id = /TASK-\d{6}/.exec(out)?.[0];
    if (!id) throw new Error(`kodare-task new printed no ID: ${out}`);
    ids.push(id);
    for (const step of t.then ?? [])
      cli(program, ["--dir", dir, ...step.map((a) => (a === "<id>" ? id : a)), ...as]);
  }
  cli(program, ["--dir", dir, "start", ids[TASKS.findIndex((t) => t.title === IN_PROGRESS)]!]);
}

/** Creates the decisions with `kodare-decision new`, as Claude Code does. */
function makeDecisions(dir: string, program: string, drafts: string[]) {
  mkdirSync(dir, { recursive: true });
  for (const d of drafts) cli(program, ["--dir", dir, "new", "-"], d);
}

/** Creates the demo projects in `dir` (aurora, nimbus and cirrus) and returns their folders. */
export function makeDemoProjects(
  dir: string,
  clis: DemoClis,
): { aurora: string; nimbus: string; cirrus: string } {
  const aurora = join(dir, "aurora");
  const nimbus = join(dir, "nimbus");
  const cirrus = join(dir, "cirrus");

  write(aurora, {
    ".gitignore": "/target\n",
    "Cargo.toml": CARGO,
    "src/main.rs": MAIN_RS,
    "src/forecast.rs": FORECAST_RS(false),
  });
  git(aurora, "init", "-q", "-b", "main");
  git(aurora, "add", "-A");
  git(aurora, "commit", "-q", "-m", "Initial forecast client");
  write(aurora, {
    "src/cache.rs": CACHE_RS,
    "docs/architecture.md": ARCHITECTURE,
    "README.md": README,
  });
  git(aurora, "add", "-A");
  git(aurora, "commit", "-q", "-m", "Cache forecasts for 30 minutes");
  // Kodare writes worklog/README.md when it is missing: committed here, so `git status` shows only the changes below.
  write(aurora, {
    "workspace/worklog/worklog.md": WORKLOG,
    "workspace/worklog/README.md":
      "# Worklog\n\nThe rolling log of this project's work with Claude Code.\n",
  });
  makeTasks(join(aurora, "workspace/tasks"), clis.task);
  // Kodare writes tasks/README.md when it is missing (its template): committed too, so it is not an untracked file.
  write(aurora, { "workspace/tasks/README.md": readFileSync(TASKS_README, "utf8") });
  makeDecisions(join(aurora, "workspace/decisions"), clis.decision, AURORA_DECISIONS);
  git(aurora, "add", "-A");
  git(aurora, "commit", "-q", "-m", "Add the AI workspace");
  // A demo remote (beside the projects, removed with them) with everything so far: the next commit is not pushed.
  const remote = join(dir, DEMO_REMOTES, "aurora.git");
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(aurora, "remote", "add", "origin", remote);
  git(aurora, "push", "-q", "-u", "origin", "main");
  write(aurora, {
    "docs/units.md": UNITS_SPEC,
    "data/observations.csv": observations(),
  });
  writeFileSync(join(aurora, "docs/station-report.pdf"), stationReportPdf());
  git(aurora, "add", "-A");
  git(aurora, "commit", "-q", "-m", "Add the units spec, the observations and the station report");
  // A staged change and an unstaged one (the retry) for the Git widget and the diff.
  write(aurora, {
    "docs/architecture.md": `${ARCHITECTURE}\nA failed request is retried once before the cache answers (TASK-000003).\n`,
  });
  git(aurora, "add", "docs/architecture.md");
  write(aurora, { "src/forecast.rs": FORECAST_RS(true) });

  write(nimbus, {
    "README.md": NIMBUS_README,
    "package.json": `{\n  "name": "nimbus",\n  "version": "0.1.0",\n  "scripts": { "start": "node server.js", "test": "node --test" }\n}\n`,
    "server.js": `import { createServer } from "node:http";\n\ncreateServer((_req, res) => res.end("Nimbus")).listen(8080);\n`,
  });
  makeDecisions(join(nimbus, "workspace/decisions"), clis.decision, [NIMBUS_DECISION]);
  git(nimbus, "init", "-q", "-b", "main");
  git(nimbus, "add", "-A");
  git(nimbus, "commit", "-q", "-m", "Dashboard skeleton");

  write(cirrus, {
    "README.md": CIRRUS_README,
    "pyproject.toml": `[project]\nname = "cirrus"\nversion = "0.1.0"\nrequires-python = ">=3.11"\n`,
    "cirrus/__init__.py": "",
    "cirrus/importer.py": CIRRUS_PY,
  });
  git(cirrus, "init", "-q", "-b", "main");
  git(cirrus, "add", "-A");
  git(cirrus, "commit", "-q", "-m", "Station feed importer");
  return { aurora, nimbus, cirrus };
}
