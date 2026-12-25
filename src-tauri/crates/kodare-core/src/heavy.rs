//! Heavy commands (a build, a test run) that wait until there is memory for them. Pure: the app learns from the
//! processes what each kind of command uses ([`kind`]) and writes it down ([`Heavy`]); Claude Code's hook finds the
//! kinds in a command before it starts ([`kinds_in`]) and asks the [`Queue`]. Only a program's name and its subcommand
//! are kept, such as "cargo test". What is not known to be heavy never waits, and nothing that runs is ended.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

const GB: u64 = 1 << 30;
/// What uses less is no heavy command.
pub const HEAVY: u64 = GB;
pub const HEAVY_VERSION: u32 = 1;
/// Kodare has ended, or no longer looks: nobody waits for old figures.
const OLD_MS: i64 = 30_000;
/// One that waits asks more often than this; one that does not has ended.
const GONE_MS: i64 = 5_000;
/// A command let through is in the figures of a reading this long after.
const BEGUN_MS: i64 = 5_000;
/// It never started: the user said no, or it has ended already.
const NEVER_MS: i64 = 60_000;
/// A program that has run this long is no job that will soon end, such as a development server.
const LASTING_MS: i64 = 30 * 60_000;
/// How long the most a kind has used is remembered.
const REMEMBERED_MS: i64 = 4 * 3_600_000;
/// How many kinds are: those that use the most.
const LEARNED: usize = 50;
const MAX_KINDS: usize = 40;
const MAX_WORD: usize = 40;

/// Programs that run what the words after them say.
const INTERPRETERS: [&str; 12] = [
    "bash", "sh", "zsh", "dash", "fish", "node", "python", "python3", "ruby", "perl", "deno", "bun",
];
/// Programs that take text or files and are never the heavy part of a command.
const LIGHT: [&str; 26] = [
    "echo", "printf", "cd", "ls", "cat", "head", "tail", "grep", "rg", "sed", "awk", "find", "wc",
    "sort", "uniq", "cut", "tr", "rm", "mkdir", "cp", "mv", "sleep", "ps", "pgrep", "man", "which",
];

/// Claude Code and its hooks: what they started is counted by itself.
const NO_JOBS: [&str; 3] = ["claude", "cli.js", "kodare-statusline"];

fn name_of(program: &str) -> &str {
    let name = program.rsplit(['/', '\\']).next().unwrap_or_default();
    let name = name.strip_suffix(".exe").unwrap_or(name);
    name.strip_prefix('-').unwrap_or(name)
}

fn plain(word: &str) -> bool {
    (1..=MAX_WORD).contains(&word.len())
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:+".contains(&b))
}

/// "cargo test", "npm run build", "vitest run", "build.sh": the program and its first word that is no option or path,
/// from the arguments of a process. None: a shell, or nothing.
pub fn kind<S: AsRef<str>>(arguments: &[S]) -> Option<String> {
    // A program that names itself, as npm does, has it all in one argument.
    match arguments {
        [one] => kind_of(&one.as_ref().split_whitespace().collect::<Vec<_>>()),
        _ => kind_of(arguments),
    }
}

/// The same for words as typed.
fn kind_of<S: AsRef<str>>(words: &[S]) -> Option<String> {
    let mut words = words.iter().map(AsRef::as_ref).peekable();
    let mut program = name_of(words.next()?);
    if INTERPRETERS.contains(&program) {
        program = loop {
            match words.next()? {
                "-m" => break words.next()?,
                w if w.starts_with('-')
                    && w.bytes().any(|b| matches!(b, b'c' | b'e'))
                    && !w.starts_with("--") =>
                {
                    return None;
                }
                w if w.starts_with('-') => {}
                w => break name_of(w),
            }
        };
    }
    let option = |w: &&str| w.starts_with(['-', '+']);
    let runner = match (program, words.peek().copied()) {
        ("npx" | "bunx" | "npx-cli.js", _) => true,
        ("npm" | "pnpm" | "yarn", Some("exec" | "dlx")) => {
            words.next();
            true
        }
        _ => false,
    };
    if runner {
        let rest: Vec<&str> = words.skip_while(option).collect();
        return kind_of(&rest);
    }
    if !plain(program) || NO_JOBS.contains(&program) {
        return None;
    }
    let mut out = program.to_owned();
    let mut rest = words.skip_while(option);
    if let Some(sub) = rest.next().filter(|w| plain(w)) {
        out = format!("{out} {sub}");
        if sub == "run" {
            if let Some(script) = rest.find(|w| !option(w)).filter(|w| plain(w)) {
                out = format!("{out} {script}");
            }
        }
    }
    Some(out)
}

/// The kinds a shell command may run. Every word may begin one (`flock x cargo test`, `timeout 60 npx vitest`).
pub fn kinds_in(command: &str) -> Vec<String> {
    fn add(command: &str, depth: u32, out: &mut Vec<String>) {
        for words in simple_commands(command) {
            let first = words.iter().position(|w| !w.contains('=')).unwrap_or(0);
            let words = &words[first..];
            if words.first().is_none_or(|w| LIGHT.contains(&name_of(w))) {
                continue;
            }
            for i in 0..words.len() {
                if out.len() >= MAX_KINDS {
                    return;
                }
                if depth > 0 && words[i].starts_with('-') && words[i].ends_with('c') {
                    if let Some(inner) = words.get(i + 1) {
                        add(inner, depth - 1, out);
                    }
                }
                if let Some(k) = kind_of(&words[i..]).filter(|k| !out.contains(k)) {
                    out.push(k);
                }
            }
        }
    }
    let mut out = Vec::new();
    add(command, 2, &mut out);
    out
}

/// What the app tells every hook, in bytes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Heavy {
    pub version: u32,
    /// When the processes were read (ms since the epoch).
    pub at: i64,
    /// Left for one more, when those that run have taken what they usually do.
    pub left: u64,
    /// What those that run use now, and give back when they end.
    pub running: u64,
    /// The most each kind has used lately.
    pub costs: BTreeMap<String, u64>,
}

impl Heavy {
    /// The heaviest of the kinds in `command`, and what it uses.
    pub fn cost(&self, command: &str) -> Option<(String, u64)> {
        kinds_in(command)
            .into_iter()
            .filter_map(|k| self.costs.get(&k).map(|c| (k, *c)))
            .max_by_key(|(_, c)| *c)
    }
}

/// A process below a terminal, after the one that started it.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    pub pid: u32,
    pub kind: String,
    /// With everything below it, in bytes.
    pub used: u64,
    /// The nearest of the jobs above it, by its place in the list.
    pub above: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Most {
    used: u64,
    at: i64,
}

/// What the app has learned of the kinds. Times in ms of any clock that only goes forward.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Learned {
    most: BTreeMap<String, Most>,
    /// When each job of a heavy kind was first seen.
    since: BTreeMap<u32, i64>,
}

impl Learned {
    /// The jobs of one reading: what they use now, and what those that run may still take. None: no kind is known to
    /// be heavy. `at`: the time of the reading as [`Heavy::at`]; `available`: beyond what must be left.
    pub fn step(&mut self, jobs: &[Job], available: u64, now: i64, at: i64) -> Option<Heavy> {
        for job in jobs.iter().filter(|j| j.used >= HEAVY) {
            let most = self
                .most
                .entry(job.kind.clone())
                .or_insert(Most { used: 0, at: now });
            if job.used >= most.used || now - most.at >= REMEMBERED_MS {
                *most = Most {
                    used: job.used,
                    at: now,
                };
            }
        }
        while self.most.len() > LEARNED {
            let least = self
                .most
                .iter()
                .min_by_key(|(_, m)| m.used)
                .map(|(k, _)| k.clone());
            self.most.remove(&least?);
        }
        let heavy = |job: &Job| self.most.get(&job.kind).map(|m| m.used);
        // One inside another is part of it.
        let outer: Vec<&Job> = jobs
            .iter()
            .filter(|j| {
                let mut above = j.above;
                while let Some(job) = above.and_then(|i| jobs.get(i)) {
                    if heavy(job).is_some() {
                        return false;
                    }
                    above = job.above;
                }
                heavy(j).is_some()
            })
            .collect();
        self.since = outer
            .iter()
            .map(|j| (j.pid, self.since.get(&j.pid).copied().unwrap_or(now)))
            .collect();
        let (mut running, mut owed) = (0_u64, 0_u64);
        for job in outer
            .iter()
            .filter(|j| now - self.since[&j.pid] < LASTING_MS)
        {
            running += job.used.max(1);
            owed += heavy(job).unwrap_or(0).saturating_sub(job.used);
        }
        (!self.most.is_empty()).then(|| Heavy {
            version: HEAVY_VERSION,
            at,
            left: available.saturating_sub(owed),
            running,
            costs: self.most.iter().map(|(k, m)| (k.clone(), m.used)).collect(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    /// The terminal it waits in.
    pub terminal: String,
    pub since: i64,
    /// When it last asked.
    pub seen: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Begun {
    pub at: i64,
    pub cost: u64,
}

/// The commands that wait, in every project, and those let through that no reading has seen yet. By tool call.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Queue {
    pub waiting: BTreeMap<String, Waiting>,
    pub begun: BTreeMap<String, Begun>,
}

impl Queue {
    fn forget(&mut self, heavy: &Heavy, now: i64) {
        self.waiting
            .retain(|_, w| (0..GONE_MS).contains(&(now - w.seen)));
        self.begun
            .retain(|_, b| heavy.at < b.at + BEGUN_MS && (0..NEVER_MS).contains(&(now - b.at)));
    }

    /// Whether the command of `call` may start; else it waits, the one that came first before the others. Where
    /// nothing runs that could make room by ending, waiting would not help: it starts.
    pub fn ask(&mut self, call: &str, terminal: &str, cost: u64, heavy: &Heavy, now: i64) -> bool {
        self.forget(heavy, now);
        if now - heavy.at > OLD_MS {
            self.waiting.remove(call);
            return true;
        }
        let since = self.waiting.get(call).map_or(now, |w| w.since);
        let first = self
            .waiting
            .iter()
            .all(|(id, w)| id == call || (w.since, id.as_str()) > (since, call));
        let taken: u64 = self.begun.values().map(|b| b.cost).sum();
        let alone = heavy.running == 0 && self.begun.is_empty();
        if first && (alone || taken.saturating_add(cost) <= heavy.left) {
            self.waiting.remove(call);
            self.begun.insert(call.into(), Begun { at: now, cost });
            return true;
        }
        let place = Waiting {
            terminal: terminal.into(),
            since,
            seen: now,
        };
        self.waiting.insert(call.into(), place);
        false
    }

    /// The terminals where a command waits now.
    pub fn waits_in(&self, now: i64) -> impl Iterator<Item = &str> {
        self.waiting
            .values()
            .filter(move |w| (0..GONE_MS).contains(&(now - w.seen)))
            .map(|w| w.terminal.as_str())
    }
}

/// A shell command's simple commands as words, read as far as needed here: quotes hold text together, a heredoc's
/// text and a comment are none.
pub fn simple_commands(command: &str) -> Vec<Vec<String>> {
    let mut all = vec![Vec::new()];
    let mut word: Option<String> = None;
    let mut quote: Option<char> = None;
    // The ends of the heredocs begun on this line.
    let mut heredocs: Vec<String> = Vec::new();
    let mut rest = command.chars().peekable();
    fn end(all: &mut [Vec<String>], word: &mut Option<String>) {
        if let (Some(w), Some(last)) = (word.take(), all.last_mut()) {
            last.push(w);
        }
    }
    while let Some(c) = rest.next() {
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (Some('"') | None, '\\') => {
                if let Some(next) = rest.next().filter(|n| *n != '\n') {
                    word.get_or_insert_default().push(next);
                }
            }
            (Some(_), _) => word.get_or_insert_default().push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            (None, '#') if word.is_none() => while rest.next_if(|n| *n != '\n').is_some() {},
            (None, '<') if rest.next_if_eq(&'<').is_some() => {
                end(&mut all, &mut word);
                if rest.next_if_eq(&'<').is_some() {
                    continue;
                }
                while rest.next_if(|n| matches!(n, '-' | ' ' | '\t')).is_some() {}
                let mut name = String::new();
                while let Some(n) = rest.next_if(|n| {
                    !n.is_whitespace() && !matches!(n, ';' | '&' | '|' | '(' | ')' | '<' | '>')
                }) {
                    if !matches!(n, '"' | '\'' | '\\') {
                        name.push(n);
                    }
                }
                heredocs.push(name);
            }
            (None, '\n' | ';' | '&' | '|' | '(' | ')' | '`') => {
                end(&mut all, &mut word);
                all.push(Vec::new());
                if c == '\n' {
                    for name in heredocs.drain(..) {
                        loop {
                            let line: String =
                                std::iter::from_fn(|| rest.next_if(|n| *n != '\n')).collect();
                            if rest.next().is_none() || line.trim_start_matches('\t') == name {
                                break;
                            }
                        }
                    }
                }
            }
            (None, _) if c.is_whitespace() => end(&mut all, &mut word),
            (None, _) => word.get_or_insert_default().push(c),
        }
    }
    end(&mut all, &mut word);
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    fn figures(at: i64, left: u64, running: u64) -> Heavy {
        Heavy {
            version: HEAVY_VERSION,
            at,
            left: left * GB,
            running: running * GB,
            costs: BTreeMap::new(),
        }
    }

    #[test]
    fn nobody_waits_where_waiting_does_not_help() {
        let mut q = Queue::default();
        // Nothing runs that could end; the next one waits for this one.
        assert!(q.ask("a", "t", 6 * GB, &figures(0, 1, 0), 0));
        assert!(!q.ask("b", "t", 6 * GB, &figures(0, 1, 0), 1));
        // Kodare has ended.
        assert!(q.ask("b", "t", 6 * GB, &figures(0, 1, 5), OLD_MS + 1));
    }
}
