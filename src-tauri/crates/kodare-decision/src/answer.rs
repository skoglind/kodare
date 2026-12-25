//! `answer`: records the answer the user gave in the chat. Nothing technical stops an agent from
//! recording what the user did not say, so it is marked with the user's words and never reads
//! "answered in Kodare".

use std::time::SystemTime;

use kodare_core::activity;
use kodare_core::decisions::submit::{self, AnswerOutcome, ChatForm};
use kodare_core::decisions::validate::chat_input;
use kodare_core::records::check::Problem;
use kodare_core::records::yaml::MAX_BYTES;

use crate::args::Input;
use crate::folder::Ctx;
use crate::report::{self, printable, OK};

fn print_problems(shown: &str, problems: &[Problem]) -> u8 {
    crate::PROGRAM.refuse_file(
        shown,
        problems,
        "the answer is not valid; nothing was written",
    )
}

pub fn run(ctx: &Ctx, id: &str, input: &Input) -> u8 {
    let shown = input.shown();
    let bytes = match input.read(MAX_BYTES) {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let form = match chat_input(&bytes) {
        Ok((answers, said)) => ChatForm { answers, said },
        Err(problems) => return print_problems(&shown, &problems),
    };
    let w = match ctx.gate() {
        Ok(w) => w,
        Err(why) => return report::refuse(&why),
    };
    let mut recorded = Ok(());
    let outcome = submit::answer_in_chat(&w, id, form, SystemTime::now(), |sha| {
        recorded = match ctx.place.config_dir() {
            Some(dir) => activity::record_chat_answer(dir, sha),
            None => Err(std::io::Error::other("no HOME or XDG_CONFIG_HOME")),
        };
    });
    match outcome {
        Ok(written) => {
            let path = w.path().join(&written.answer_file);
            println!(
                "{id} answered in the chat {}",
                printable(&path.display().to_string())
            );
            if let Err(e) = recorded {
                eprintln!(
                    "kodare-decision: the answer counts, but reads external: Kodare's config folder could not be \
                     written ({e})"
                );
            }
            OK
        }
        Err(AnswerOutcome::Invalid { mut problems }) => {
            // Their lines are those of the file that was not written.
            for p in &mut problems {
                (p.line, p.column) = (None, None);
            }
            print_problems(&shown, &problems)
        }
        Err(AnswerOutcome::NotAnswerable { status: None, .. }) => match ctx.derive() {
            Ok(inbox) => report::refuse(&ctx.no_decision(&inbox, id)),
            Err(why) => report::refuse(&why),
        },
        Err(
            AnswerOutcome::Gate { message }
            | AnswerOutcome::Changed { message }
            | AnswerOutcome::AnsweredMeanwhile { message, .. }
            | AnswerOutcome::CorrectedMeanwhile { message, .. }
            | AnswerOutcome::NotAnswerable { message, .. }
            | AnswerOutcome::Io { message },
        ) => report::refuse(&message),
        // Only `Written` says so.
        Err(AnswerOutcome::Answered { .. }) => OK,
    }
}
