//! The account's limits as Codex writes them in a session's transcript after each answer. A turn that ends at a limit has no hook,
//! so the hook only notes which transcript to look in, and that is read when somebody asks.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use kodare_core::files::{self, Links};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::WORDS;
use crate::agent::claude::hook_event::HookEvent;
use crate::private_file::{read_private, write_json};
use crate::statusline::{UsageSnapshot, UsageWindow, SNAPSHOT_DIR};

const FILE: &str = "codex-usage.json";
/// Codex cuts what a tool gives, so an answer is never further from the end.
const TAIL: u64 = 1024 * 1024;

#[derive(Serialize, Deserialize, PartialEq)]
struct Source {
    transcript: PathBuf,
}

fn file(runtime: Option<&Path>) -> Option<PathBuf> {
    let dir = runtime.filter(|d| d.is_absolute())?;
    Some(dir.join(SNAPSHOT_DIR).join(FILE))
}

fn source(file: &Path) -> Option<Source> {
    serde_json::from_slice(&read_private(file, 64 * 1024)?).ok()
}

/// The hook's part, with an event's message. A session that has had no answer yet leaves the last one's figures.
pub fn note(input: &[u8], runtime: Option<&Path>) {
    let event = HookEvent::read_of(&WORDS, input);
    let (Some(file), Some(transcript)) = (file(runtime), event.and_then(|e| e.transcript_path))
    else {
        return;
    };
    let new = Source { transcript };
    let old = source(&file);
    if old.as_ref() == Some(&new) {
        return;
    }
    let told = |s: &Source| in_transcript(&s.transcript).map(|u| u.captured_at);
    // A session that was idle meanwhile has older figures of the same account.
    let is_newer = told(&new).is_some_and(|at| old.as_ref().and_then(told) <= Some(at));
    if is_newer {
        let _ = write_json(&file, &new);
    }
}

pub fn read(runtime: Option<&Path>) -> Option<UsageSnapshot> {
    in_transcript(&source(&file(runtime)?)?.transcript)
}

fn in_transcript(path: &Path) -> Option<UsageSnapshot> {
    let mut file = files::open(path, Links::Refuse).ok()?;
    let length = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(TAIL)))
        .ok()?;
    let mut end = Vec::new();
    file.take(TAIL).read_to_end(&mut end).ok()?;
    end.rsplit(|b| *b == b'\n').find_map(figures)
}

fn figures(line: &[u8]) -> Option<UsageSnapshot> {
    const KIND: &[u8] = b"token_count";
    if !line.windows(KIND.len()).any(|w| w == KIND) {
        return None;
    }
    let line: Value = serde_json::from_slice(line).ok()?;
    let limits = &line["payload"]["rate_limits"];
    // A model can have limits of its own beside the account's.
    if line["payload"]["type"] != "token_count" || limits["limit_id"] != "codex" {
        return None;
    }
    let window = |minutes: u32| {
        let of = |name: &str| Some(&limits[name]).filter(|w| w["window_minutes"] == minutes);
        let window = of("primary").or_else(|| of("secondary"))?;
        Some(UsageWindow {
            used_percentage: window["used_percent"].as_f64(),
            resets_at: window["resets_at"].as_f64(),
        })
    };
    let (five_hour, seven_day) = (window(5 * 60), window(7 * 24 * 60));
    if five_hour.is_none() && seven_day.is_none() {
        return None;
    }
    let at = kodare_core::time::instant(line["timestamp"].as_str()?)?;
    Some(UsageSnapshot {
        captured_at: i64::try_from(at / 1_000_000).ok()?,
        session_id: None,
        five_hour,
        seven_day,
        model: None,
        effort: None,
        context_used: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As it was recorded.
    fn answer(at: &str, percent: f64) -> String {
        format!(
            r#"{{"timestamp":"{at}","ordinal":14,"type":"event_msg","payload":{{"type":"token_count","info":{{"model_context_window":258400}},"rate_limits":{{"limit_id":"codex","limit_name":null,"primary":{{"used_percent":{percent:?},"window_minutes":300,"resets_at":1798157205}},"secondary":{{"used_percent":17.0,"window_minutes":10080,"resets_at":1798758405}},"credits":null,"plan_type":null}}}}}}"#
        )
    }

    const NONE: &str = r#"{"timestamp":"2026-12-24T23:07:15.000Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":null}}"#;
    const LIMIT: &str = r#"{"timestamp":"2026-12-24T23:07:11.153Z","ordinal":61,"type":"event_msg","payload":{"type":"task_complete","last_agent_message":null,"error":{"message":"You’ve hit your usage limit.","codex_error_info":"usage_limit_exceeded"}}}"#;

    #[test]
    fn the_last_answers_limits_are_the_accounts_also_when_the_turn_ended_at_one() {
        let dir = tempfile::tempdir().unwrap();
        kodare_core::platform::os::set_mode(dir.path(), 0o700).unwrap();
        let runtime = Some(dir.path());
        let old = dir.path().join("old");
        let event = |path: &Path| {
            let event = serde_json::json!({ "session_id": "s", "transcript_path": path, "hook_event_name": "Stop" });
            note(event.to_string().as_bytes(), runtime);
        };
        let five = || {
            let now = read(runtime)?;
            Some((now.captured_at, now.five_hour?.used_percentage?))
        };
        let write = |path: &Path, lines: &[&str]| std::fs::write(path, lines.join("\n")).unwrap();

        event(&old);
        assert_eq!(five(), None);
        let first = answer("2026-12-24T23:06:45.454Z", 42.0);
        write(&old, &["{}", &first, NONE, r#"{"timestamp":"2026-"#]);
        event(&old);
        assert_eq!(five(), Some((1_798_153_605_454, 42.0)));
        // With no hook after it.
        let full = answer("2026-12-24T23:07:11.149Z", 100.0);
        write(&old, &[&first, &full, LIMIT, ""]);
        assert_eq!(five(), Some((1_798_153_631_149, 100.0)));
        // Another model's own limit is not the account's.
        let own = first.replace("\"limit_id\":\"codex\"", "\"limit_id\":\"other\"");
        write(&old, &[&first, &own]);
        assert_eq!(five().unwrap().1, 42.0);
        std::fs::remove_file(&old).unwrap();
        assert_eq!(five(), None);
    }
}
