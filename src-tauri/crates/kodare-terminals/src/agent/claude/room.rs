//! The hook in which a heavy command of Claude Code's waits for room ([`crate::heavy_hook`]).

use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::hook_event::{HookEvent, Name, MAX_MESSAGE};
use super::words::CLAUDE;
use crate::claude_hooks::{live_file, word, PTY_ID_ENV, SETTINGS};
use crate::heavy_hook::{figures, path, with_queue, QUEUE};

/// Then it is refused, so that Claude Code can do something else.
const PATIENCE: Duration = Duration::from_secs(300);
/// Claude Code's own limit for the hook: past [`PATIENCE`], so that the refusal is heard.
pub const TIMEOUT_SECS: u64 = 330;
const PAUSE: Duration = Duration::from_secs(1);

/// None: the command may start. Else the refusal, after `patience`; it asks again every `pause`.
pub fn run(
    event: &HookEvent,
    runtime_dir: Option<&Path>,
    id: &str,
    patience: Duration,
    pause: Duration,
    clock: impl Fn() -> i64,
) -> Option<Value> {
    live_file(runtime_dir, id, SETTINGS)?;
    let tool = event.tool_name.as_deref()?;
    if event.name != Name::PreToolUse || !CLAUDE.shells.contains(&tool) {
        return None;
    }
    let call = word(event.tool_use_id.as_deref(), 100)?;
    let command = event.tool_input.as_ref()?.get("command")?.as_str()?;
    let (kind, cost) = figures(runtime_dir)?.cost(command)?;
    let queue = path(runtime_dir, QUEUE)?;
    let began = Instant::now();
    let mut waited = false;
    // Gone: the user has turned the rule off.
    while let Some(heavy) = figures(runtime_dir) {
        if with_queue(&queue, |q| q.ask(&call, id, cost, &heavy, clock())).unwrap_or(true) {
            break;
        }
        live_file(runtime_dir, id, SETTINGS)?;
        if began.elapsed() >= patience {
            let _ = with_queue(&queue, |q| q.waiting.remove(&call));
            super::gate::pass(&event.denied(), runtime_dir, id, &clock);
            let gb = |bytes: u64| format!("{:.1} GB", bytes as f64 / f64::from(1 << 30));
            return super::usage_rules::deny(format!(
                "Kodare: `{kind}` uses about {} of memory, and it has waited {} min for room: {} is left beside what \
                 runs. Do something else first and run it again later, or run a smaller part of it.",
                gb(cost),
                patience.as_secs() / 60,
                gb(heavy.left)
            ));
        }
        waited = true;
        std::thread::sleep(pause);
    }
    if waited {
        // It may ask for permission from now on.
        super::gate::pass(event, runtime_dir, id, &clock);
    }
    None
}

/// `kodare-statusline hook room` / `kodare hook room`: the process entry.
pub fn room_main() -> i32 {
    let mut input = Vec::new();
    let mut stdin = std::io::stdin();
    let _ = (&mut stdin)
        .take(MAX_MESSAGE as u64 + 1)
        .read_to_end(&mut input);
    // Claude Code never writes into a closed pipe.
    let _ = std::io::copy(&mut stdin, &mut std::io::sink());
    let runtime = crate::platform::runtime_dir();
    let answer = std::env::var(PTY_ID_ENV).ok().and_then(|id| {
        run(
            &HookEvent::read(&input)?,
            runtime.as_deref(),
            &id,
            PATIENCE,
            PAUSE,
            kodare_core::time::now_ms,
        )
    });
    if let Some(answer) = answer {
        println!("{answer}");
    }
    0
}
