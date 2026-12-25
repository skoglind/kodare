//! A real shell in a PTY for the terminal tests: a quiet `/bin/sh`, its output collected, and
//! waiting with a time limit.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use kodare_lib::pty::session::{ExitInfo, SessionEvent, SpawnSpec};

/// With the prompt `$ `. An empty HISTFILE, so the commands typed in a test never end up in the
/// user's own `~/.bash_history`.
pub fn sh(cwd: &Path) -> SpawnSpec {
    SpawnSpec {
        agent: Default::default(),
        program: PathBuf::from("/bin/sh"),
        args: vec![],
        cwd: cwd.to_path_buf(),
        env: vec![
            ("PS1".into(), "$ ".into()),
            ("ENV".into(), "".into()),
            ("HISTFILE".into(), "".into()),
        ],
        env_remove: vec![],
        cols: 80,
        rows: 24,
    }
}

pub type Out = Arc<Mutex<Vec<u8>>>;

pub fn sink() -> (Out, impl Fn(SessionEvent) + Send + 'static) {
    let out: Out = Arc::default();
    let o = out.clone();
    (out, move |e| {
        if let SessionEvent::Output(b) = e {
            if let Ok(mut v) = o.lock() {
                v.extend_from_slice(&b);
            }
        }
    })
}

pub fn text(out: &Out) -> String {
    String::from_utf8_lossy(&out.lock().unwrap()).into_owned()
}

/// Panics naming `what` after `timeout`.
pub fn eventually(what: &str, timeout: Duration, mut f: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !f() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Within 15 s; the panic shows the output so far.
pub fn eventually_text(what: &str, out: &Out, mut f: impl FnMut(&str) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let t = text(out);
        if f(&t) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out: {what}; output: {t:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The output once it has stopped changing for 300 ms (at most 5 s): a command's echo can still be
/// arriving after the shell already counts as busy, so a snapshot taken at once is not "before".
pub fn quiet(out: &Out) -> String {
    let mut before = text(out);
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        std::thread::sleep(Duration::from_millis(300));
        let now = text(out);
        if now == before || Instant::now() > deadline {
            return now;
        }
        before = now;
    }
}

#[derive(Default)]
pub struct Seen {
    pub output: Vec<u8>,
    pub exits: Vec<ExitInfo>,
    pub events_after_exit: usize,
}

#[derive(Clone, Default)]
pub struct Collector(pub Arc<(Mutex<Seen>, Condvar)>);

impl Collector {
    pub fn sink(&self) -> impl Fn(SessionEvent) + Send + 'static {
        let c = self.clone();
        move |event| {
            let (lock, cv) = &*c.0;
            let mut seen = lock.lock().unwrap();
            if !seen.exits.is_empty() {
                seen.events_after_exit += 1;
            }
            match event {
                SessionEvent::Output(bytes) => seen.output.extend_from_slice(&bytes),
                SessionEvent::Screen { .. } => {}
                SessionEvent::Exit(info) => seen.exits.push(info),
            }
            cv.notify_all();
        }
    }

    /// Panics after `timeout` with the output so far.
    pub fn wait(&self, timeout: Duration, what: &str, pred: impl Fn(&Seen) -> bool) {
        let (lock, cv) = &*self.0;
        let deadline = Instant::now() + timeout;
        let mut seen = lock.lock().unwrap();
        while !pred(&seen) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                let tail = &seen.output[seen.output.len().saturating_sub(300)..];
                panic!(
                    "timed out waiting for {what}; {} bytes of output, ending with {:?}",
                    seen.output.len(),
                    String::from_utf8_lossy(tail)
                );
            }
            seen = cv.wait_timeout(seen, left).unwrap().0;
        }
    }

    pub fn wait_output(&self, needle: &str) {
        self.wait(Duration::from_secs(10), needle, |s| {
            String::from_utf8_lossy(&s.output).contains(needle)
        });
    }

    pub fn wait_exit(&self) -> ExitInfo {
        self.wait(Duration::from_secs(10), "exit", |s| !s.exits.is_empty());
        self.0 .0.lock().unwrap().exits[0].clone()
    }

    pub fn output(&self) -> Vec<u8> {
        self.0 .0.lock().unwrap().output.clone()
    }
}
