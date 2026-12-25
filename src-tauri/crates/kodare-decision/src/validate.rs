//! `validate`: protocol files, each against the decision in its own folder; any other file is
//! checked as a draft for `new`. Exit 1 on any problem.

use kodare_core::platform::os::Canonical;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use kodare_core::decisions::model::FileName;
use kodare_core::decisions::status::FileStatus;

use crate::args::Input;
use crate::folder::{self, Ctx};
use crate::new;
use crate::report::{self, is_bad, OK, PROBLEMS};

/// How far ahead of now a file is judged, so that one just written is never "incomplete"; that
/// window is seconds.
const JUDGED_AS_COMPLETE_AFTER: Duration = Duration::from_secs(3600);

/// The whole decisions folder.
pub fn run(ctx: &Ctx) -> u8 {
    folder_run(ctx)
}

/// Each in its own folder, relative to `cwd`; no decisions folder is looked for.
pub fn run_files(cwd: &Path, files: &[PathBuf]) -> u8 {
    let mut bad = 0usize;
    for path in files {
        let lines = match one(&cwd.join(path), path) {
            Ok(lines) => lines,
            Err(why) => vec![report::printable(&format!("{}: {why}", path.display()))],
        };
        if lines.is_empty() {
            println!("{}", report::printable(&format!("{}: ok", path.display())));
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
                println!(
                    "{}",
                    report::printable(&format!(
                        "{shown}: incomplete (being written; validate again)"
                    ))
                );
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
        println!(
            "{}",
            report::printable(&format!(
                "{checked} files checked in {}: no problems",
                dir.display()
            ))
        );
        OK
    } else {
        println!(
            "{}",
            report::printable(&format!(
                "{bad} of {checked} files in {} have problems",
                dir.display()
            ))
        );
        PROBLEMS
    }
}

/// `path`: absolute; `shown` names it. Empty when it is valid.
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
    // Explicitly asked for: a file just written is judged as it is.
    let later = SystemTime::now() + JUDGED_AS_COMPLETE_AFTER;
    let inbox = folder::derive_at(&root, &rel, later, None)?;
    let f = inbox.file(name).ok_or_else(|| "no such file".to_owned())?;
    let shown = shown.display().to_string();
    Ok(if is_bad(f) {
        report::file_lines(&shown, f)
    } else {
        Vec::new()
    })
}
