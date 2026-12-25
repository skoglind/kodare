//! One side of a connection. What is sent goes into a queue that a thread of its own writes: neither a window's main thread
//! nor a terminal waits for a side that does not read.

use std::io::Write;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::frame::Frame;
use super::messages::control;
use crate::error::{AppError, AppResult};

/// Waiting to be written. A terminal's output is held back long before this, by what the window acknowledges; a side that
/// lets so much pile up does not read any more, and the connection ends.
const MAX_WAITING: usize = 64 * 1024 * 1024;

#[derive(Clone)]
pub struct Link {
    queue: Sender<Frame>,
    waiting: Arc<AtomicUsize>,
    /// Nothing more is written.
    ended: Arc<AtomicBool>,
    stream: Arc<UnixStream>,
}

fn size(frame: &Frame) -> usize {
    match frame {
        Frame::Control(json) => json.len(),
        Frame::Bytes { bytes, .. } => bytes.len(),
    }
}

impl Link {
    /// Writes until the last copy is gone or the other side is.
    pub fn new(stream: &UnixStream) -> std::io::Result<Self> {
        let mut to = stream.try_clone()?;
        let (queue, frames) = mpsc::channel::<Frame>();
        let waiting = Arc::new(AtomicUsize::new(0));
        let left = waiting.clone();
        let ended = Arc::new(AtomicBool::new(false));
        let end = ended.clone();
        std::thread::Builder::new()
            .name("kodare-service-send".into())
            .spawn(move || {
                for frame in frames {
                    let sent = frame.write(&mut to).and_then(|()| to.flush());
                    left.fetch_sub(size(&frame), Ordering::SeqCst);
                    if sent.is_err() {
                        break;
                    }
                }
                end.store(true, Ordering::SeqCst);
                // Also ends the thread that reads.
                let _ = to.shutdown(std::net::Shutdown::Both);
            })?;
        Ok(Link {
            queue,
            waiting,
            ended,
            stream: Arc::new(stream.try_clone()?),
        })
    }

    /// In the order of the calls; never waits. One that is too long is refused, and the connection goes on.
    pub fn send(&self, frame: Frame) -> AppResult<()> {
        let gone = || AppError::Unavailable("the terminals' service does not answer".into());
        if !frame.fits() {
            return Err(AppError::Invalid(
                "this is too long for the terminals' service".into(),
            ));
        }
        if self.ended.load(Ordering::SeqCst) {
            return Err(gone());
        }
        let size = size(&frame);
        if self.waiting.fetch_add(size, Ordering::SeqCst) + size > MAX_WAITING {
            self.close();
            return Err(gone());
        }
        self.queue.send(frame).map_err(|_| gone())
    }

    pub fn say(&self, message: &impl Serialize) -> AppResult<()> {
        self.send(control(message)?)
    }

    /// Waits until all is with the system, at most `within`: what a program has not sent when it ends is lost.
    pub fn all_sent(&self, within: Duration) -> bool {
        let end = Instant::now() + within;
        loop {
            if self.waiting.load(Ordering::SeqCst) == 0 {
                return true;
            }
            if self.ended.load(Ordering::SeqCst) || Instant::now() >= end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    /// At once: what still waits is not sent.
    pub fn close(&self) {
        self.ended.store(true, Ordering::SeqCst);
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(n: usize) -> Frame {
        Frame::Bytes {
            channel: 1,
            bytes: vec![b'x'; n],
        }
    }

    #[test]
    fn a_side_that_does_not_read_costs_no_time_and_loses_the_connection() {
        let (ours, theirs) = UnixStream::pair().unwrap();
        let link = Link::new(&ours).unwrap();
        let begun = Instant::now();
        let piece = 1024 * 1024 - 4;
        let sent = (0..100)
            .take_while(|_| link.send(bytes(piece)).is_ok())
            .count();
        assert!((60..70).contains(&sent), "{sent}");
        assert!(begun.elapsed() < Duration::from_secs(2));
        assert!(link.send(bytes(1)).is_err());
        drop(theirs);
    }
}
