//! Whether a command line is an agent's: its program by name, or `node` and the like with its script.

use kodare_core::platform::os::process_alive;

use super::{program, AgentId};

/// Programs that run a script given as their first argument (`node …/claude`, a `#!/bin/sh` wrapper).
const INTERPRETERS: &[&str] = &["node", "bun", "deno", "sh", "bash", "dash"];

pub fn runs(agent: AgentId, pid: i32) -> bool {
    crate::platform::process::cmdline(pid).is_some_and(|line| runs_in(agent, &line, cfg!(windows)))
}

/// Whether the process `pid`, as a file names it, is a running one of the agent.
pub fn is_alive(agent: AgentId, pid: u32) -> bool {
    process_alive(pid) && i32::try_from(pid).is_ok_and(|pid| runs(agent, pid))
}

/// The agent that runs this process, a hook of its: the nearest above it, as a shell or two may be between them.
pub fn above(agent: AgentId) -> Option<u32> {
    let table = crate::platform::process::table();
    let mut pid = std::process::id();
    // More than there ever are.
    for _ in 0..8 {
        pid = table.iter().find(|(p, ..)| *p == pid)?.1;
        if runs(agent, i32::try_from(pid).ok()?) {
            return Some(pid);
        }
    }
    None
}

/// [`runs`] for a NUL-separated command line, of Windows or another system.
fn runs_in(agent: AgentId, cmdline: &[u8], windows: bool) -> bool {
    let Some(program) = program(agent) else {
        return false;
    };
    let mut args = cmdline.split(|b| *b == 0).map(|arg| {
        let arg = String::from_utf8_lossy(arg);
        if windows {
            let arg = arg.trim_matches('"').replace('\\', "/");
            arg.to_ascii_lowercase()
        } else {
            arg.into_owned()
        }
    });
    let is_its = |path: &str| {
        program.names.contains(&name(path, windows))
            || (windows && program.windows_script.is_some_and(|s| path.ends_with(s)))
    };
    let first = args.next().unwrap_or_default();
    is_its(&first)
        || (INTERPRETERS.contains(&name(&first, windows))
            && args.next().is_some_and(|script| is_its(&script)))
}

/// The file name, on Windows without a program's extension.
fn name(path: &str, windows: bool) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    [".exe", ".cmd", ".bat", ".com"]
        .iter()
        .filter(|_| windows)
        .find_map(|ext| name.strip_suffix(ext))
        .unwrap_or(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use AgentId::{Antigravity, Claude, Codex, Copilot, Opencode, Qwen, Unknown};

    #[test]
    fn an_agent_is_recognised_by_its_program_or_its_script() {
        let unix = [
            ("claude --resume x", Some(Claude)),
            ("/bin/sh /home/u/bin/claude", Some(Claude)),
            ("/usr/bin/node /home/u/pnpm/@openai/codex/bin/codex.js", Some(Codex)),
            ("node /home/u/pnpm/@github/copilot/npm-loader.js", Some(Copilot)),
            ("/opt/homebrew/lib/node_modules/@opencode/cli/bin/opencode.exe", Some(Opencode)),
            ("/home/u/.local/lib/qwen-code/node/bin/node /home/u/.local/lib/qwen-code/lib/cli-entry.js", Some(Qwen)),
            ("/home/u/.local/bin/agy --no-server", Some(Antigravity)),
            ("vim codex", None),
            ("node server.js codex", None),
            ("Codex", None),
            ("", None),
        ];
        let windows = [
            (r#""C:\Users\u\.local\bin\claude.exe""#, Some(Claude)),
            (
                r"C:\nodejs\node.exe C:\npm\node_modules\@anthropic-ai\claude-code\cli.js",
                Some(Claude),
            ),
            (
                r"C:\nodejs\NODE.EXE C:\npm\node_modules\@openai\codex\bin\codex.js",
                Some(Codex),
            ),
            (r"C:\nodejs\node.exe C:\x\cli.js", None),
        ];
        for (lines, on_windows) in [(&unix[..], false), (&windows[..], true)] {
            for (line, want) in lines {
                let cmdline = format!("{line}\0").replace(' ', "\0");
                for agent in AgentId::ALL.iter().copied().chain([Unknown]) {
                    let runs = runs_in(agent, cmdline.as_bytes(), on_windows);
                    assert_eq!(runs, *want == Some(agent), "{agent:?}: {line}");
                }
            }
        }
    }
}
