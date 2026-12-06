//! `validate [<file>…]`: the library's verdicts (T-M6-01 / T-M6-02) as `file:line:col: code: path: message` lines.
//!
//! - Without files: every file of the decisions folder (a file still being written is named, not counted).
//! - A protocol file (`DEC-NNNNNN.*.yaml`): its verdict in its own folder — a decision alone (and its ID unique), an
//!   answer, proposal or closure against the decision there, an answer version in its chain.
//! - Any other file: a draft for `new` (D-175): checked as the decision `new` would create, nothing created.
//!
//! Exit 1 on any problem.

use kodare_core::platform::os::Canonical;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use kodare_core::decisions::model::FileName;
use kodare_core::decisions::status::FileStatus;

use crate::args::Input;
use crate::folder::{self, Ctx};
use crate::new;
use crate::report::{self, is_bad, OK, PROBLEMS};

/// `validate` without files: the decisions folder.
pub fn run(ctx: &Ctx) -> u8 {
    folder_run(ctx)
}

/// `validate <file>…`: each file in its own folder (relative to `cwd`); no decisions folder is looked for.
pub fn run_files(cwd: &Path, files: &[PathBuf]) -> u8 {
    let mut bad = 0usize;
    for path in files {
        let lines = match one(&cwd.join(path), path) {
            Ok(lines) => lines,
            Err(why) => vec![format!("{}: {why}", path.display())],
        };
        if lines.is_empty() {
            println!("{}: ok", path.display());
        } else {
            bad += 1;
            for l in lines {
                println!("{l}");
            }
        }
    }
    if bad == 0 {
        OK
    } else {
        println!("{bad} of {} files have problems", files.len());
        PROBLEMS
    }
}

fn folder_run(ctx: &Ctx) -> u8 {
    let inbox = match ctx.derive() {
        Ok(i) => i,
        Err(why) => return report::refuse(&why),
    };
    let dir = ctx.decisions();
    let mut bad = 0usize;
    let mut checked = 0usize;
    for f in &inbox.files {
        let shown = dir.join(&f.name).display().to_string();
        match f.status {
            FileStatus::Ignored => {}
            FileStatus::Incomplete => {
                println!("{shown}: incomplete (being written; validate again)");
            }
            _ if is_bad(f) => {
                checked += 1;
                bad += 1;
                for l in report::file_lines(&shown, f) {
                    println!("{l}");
                }
            }
            _ => checked += 1,
        }
    }
    if bad == 0 {
        println!("{checked} files checked in {}: no problems", dir.display());
        OK
    } else {
        println!(
            "{bad} of {checked} files in {} have problems",
            dir.display()
        );
        PROBLEMS
    }
}

/// The problems of the file at `path` (absolute), shown as `shown`; empty when it is valid.
fn one(path: &Path, shown: &Path) -> Result<Vec<String>, String> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "not a file name".to_owned())?;
    if matches!(FileName::parse(name), FileName::Other) {
        return Ok(new::check_draft(
            &Input::File(path.to_path_buf()),
            &shown.display().to_string(),
        ));
    }
    let parent = path
        .parent()
        .ok_or_else(|| "not in a folder".to_owned())?
        .canonical()
        .map_err(|e| format!("its folder cannot be read ({e})"))?;
    let (root, rel) = match (parent.parent(), parent.file_name()) {
        (Some(up), Some(dir)) => (up.to_path_buf(), PathBuf::from(dir)),
        _ => (parent.clone(), PathBuf::new()),
    };
    // Explicitly asked for: a file just written is judged as it is, never "incomplete".
    let later = SystemTime::now() + Duration::from_secs(3600);
    let inbox = folder::derive_at(&root, &rel, later, None)?;
    let f = inbox.file(name).ok_or_else(|| "no such file".to_owned())?;
    let shown = shown.display().to_string();
    Ok(if is_bad(f) {
        report::file_lines(&shown, f)
    } else {
        Vec::new()
    })
}
