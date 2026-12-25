//! One local HTTP server for the clients' tests: 127.0.0.1 only, one thread per connection, a
//! recorded request log, and a hanging answer that ends when the client gives up (4 s at most). The
//! server thread ends with the process.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
pub struct Seen {
    pub method: String,
    pub path: String,
    pub auth: String,
    /// The header lines as they came.
    pub head: String,
    pub body: String,
}

pub type Log = Arc<Mutex<Vec<Seen>>>;

pub enum Answer {
    Reply(u16, &'static str, String),
    /// Waits, then closes.
    Hang,
}

/// Answers by `route(method, path)`; returns its URL and the log.
pub fn routing_server(
    route: impl Fn(&str, &str) -> Answer + Send + Sync + 'static,
) -> (String, Log) {
    server_at(|_| route)
}

/// With a router that may name the server's own address.
pub fn server_at<R: Fn(&str, &str) -> Answer + Send + Sync + 'static>(
    make: impl FnOnce(&str) -> R,
) -> (String, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let route = Arc::new(make(&url));
    let seen: Log = Arc::default();
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { return };
            let (log, route) = (Arc::clone(&log), Arc::clone(&route));
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    return;
                }
                let mut parts = line.split_whitespace();
                let method = parts.next().unwrap_or("").to_owned();
                let path = parts.next().unwrap_or("").to_owned();
                let (mut len, mut auth, mut head) = (0usize, String::new(), String::new());
                loop {
                    let mut h = String::new();
                    if reader.read_line(&mut h).is_err() || h == "\r\n" || h.is_empty() {
                        break;
                    }
                    head.push_str(&h);
                    let lower = h.to_ascii_lowercase();
                    if let Some(v) = lower.strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap_or(0);
                    }
                    if lower.starts_with("authorization:") {
                        auth = h["authorization:".len()..].trim().to_owned();
                    }
                }
                let mut b = vec![0; len];
                let _ = reader.read_exact(&mut b);
                let answer = route(&method, &path);
                log.lock().unwrap().push(Seen {
                    method,
                    path,
                    auth,
                    head,
                    body: String::from_utf8_lossy(&b).into_owned(),
                });
                let mut s = stream;
                match answer {
                    Answer::Reply(status, headers, body) => {
                        let _ = write!(
                            s,
                            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
                            body.len()
                        );
                    }
                    // Until the client gives up or, at the latest, after 4 s.
                    Answer::Hang => {
                        let _ = s.set_read_timeout(Some(std::time::Duration::from_secs(4)));
                        let _ = std::io::Read::read(&mut s, &mut [0u8; 1]);
                    }
                }
            });
        }
    });
    (url, seen)
}

/// The n-th request gets the n-th answer (status, extra header lines, body); the last one repeats.
pub fn queue_server(answers: Vec<(u16, &'static str, String)>) -> (String, Log) {
    queue_server_at(|_| answers)
}

/// With answers that may name the server's own address.
pub fn queue_server_at(
    answers: impl FnOnce(&str) -> Vec<(u16, &'static str, String)>,
) -> (String, Log) {
    server_at(|url| {
        let answers = answers(url);
        let next = AtomicUsize::new(0);
        move |_, _| {
            let i = next.fetch_add(1, Ordering::SeqCst).min(answers.len() - 1);
            let (status, headers, body) = answers[i].clone();
            Answer::Reply(status, headers, body)
        }
    })
}
