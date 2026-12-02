// Demo projects for the website and manual screenshots (T-PUB-09): "aurora", a small Rust weather forecaster with a
// short Git history, an uncommitted change (for the diff) and an AI workspace with a worklog; and "nimbus", a second
// project so the project tabs show more than one. Everything is made up; the Git identity is an example.com one.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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

/** Creates the demo projects in `dir` (aurora and nimbus) and returns their folders. */
export function makeDemoProjects(dir: string): { aurora: string; nimbus: string } {
  const aurora = join(dir, "aurora");
  const nimbus = join(dir, "nimbus");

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
  // Kodare writes worklog/README.md when it is missing: committed here, so `git status` shows only the change below.
  write(aurora, {
    "workspace/worklog/worklog.md": WORKLOG,
    "workspace/worklog/README.md":
      "# Worklog\n\nThe rolling log of this project's work with Claude Code.\n",
  });
  git(aurora, "add", "-A");
  git(aurora, "commit", "-q", "-m", "Add the AI workspace");
  // The uncommitted change the Git widget and the diff show.
  write(aurora, { "src/forecast.rs": FORECAST_RS(true) });

  write(nimbus, {
    "README.md": NIMBUS_README,
    "package.json": `{\n  "name": "nimbus",\n  "version": "0.1.0",\n  "scripts": { "start": "node server.js", "test": "node --test" }\n}\n`,
    "server.js": `import { createServer } from "node:http";\n\ncreateServer((_req, res) => res.end("Nimbus")).listen(8080);\n`,
  });
  git(nimbus, "init", "-q", "-b", "main");
  git(nimbus, "add", "-A");
  git(nimbus, "commit", "-q", "-m", "Dashboard skeleton");
  return { aurora, nimbus };
}
