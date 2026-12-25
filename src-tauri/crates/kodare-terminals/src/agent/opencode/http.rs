//! As much HTTP as a server on this computer needs: one call for each connection, and a stream of events. Never through a proxy, and
//! never to another computer.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::Value;

use crate::pty::shell::base64;

/// For one call, but where another is given.
const WITHIN: Duration = Duration::from_secs(5);
const MAX_HEAD: u64 = 64 * 1024;
/// Of an answer, and of one event: a tool's result can be long.
const MAX_BODY: u64 = 32 * 1024 * 1024;

/// Not `Debug`: it holds the password.
pub struct Address {
    port: u16,
    password: String,
    authorization: String,
}

impl Address {
    /// None for an address that is not this computer's own.
    pub fn of(url: &str, user: &str, password: &str) -> Option<Address> {
        let port = url.strip_prefix("http://127.0.0.1:")?;
        let port = port
            .trim_end_matches('/')
            .parse()
            .ok()
            .filter(|p| *p != 0)?;
        let authorization = format!("Basic {}", base64(format!("{user}:{password}").as_bytes()));
        Some(Address {
            port,
            password: password.to_owned(),
            authorization,
        })
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn password(&self) -> &str {
        &self.password
    }

    /// Null for an empty answer. An answer that says no is an error, `NotFound` for 404 ([`is_no`]).
    pub fn call(&self, method: &str, path: &str, body: Option<&Value>) -> io::Result<Value> {
        self.call_within(WITHIN, method, path, body)
    }

    /// `within`: for each wait of the call.
    pub fn call_within(
        &self,
        within: Duration,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> io::Result<Value> {
        let mut text = Vec::new();
        self.ask(within, method, path, body)?
            .take(MAX_BODY)
            .read_to_end(&mut text)?;
        if text.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&text).map_err(io::Error::other)
    }

    /// Until the server ends, or the connection does.
    pub fn events(&self, path: &str) -> io::Result<Events> {
        let body = self.ask(WITHIN, "GET", path, None)?;
        body.from.get_ref().set_read_timeout(None)?;
        Ok(Events(BufReader::new(body)))
    }

    fn ask(
        &self,
        within: Duration,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> io::Result<Body> {
        let to = SocketAddr::from((Ipv4Addr::LOCALHOST, self.port));
        let mut stream = TcpStream::connect_timeout(&to, within)?;
        stream.set_read_timeout(Some(within))?;
        stream.set_write_timeout(Some(within))?;
        let body = body.map(Value::to_string).unwrap_or_default();
        let head = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: {}\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n",
            self.port,
            self.authorization,
            body.len()
        );
        stream.write_all(format!("{head}{body}").as_bytes())?;
        let mut from = BufReader::new(stream);
        let (code, left) = head_of(&mut from)?;
        match code {
            200..300 => Ok(Body { from, left }),
            404 => Err(io::ErrorKind::NotFound.into()),
            // Never the answer's own text, which can hold anything.
            code => {
                let kind = match code {
                    400..500 => io::ErrorKind::InvalidInput,
                    _ => io::ErrorKind::Other,
                };
                Err(io::Error::new(
                    kind,
                    format!("it answered {code} to {path}"),
                ))
            }
        }
    }
}

/// Whether the call cannot have done anything: nobody was there, or it was refused.
pub fn is_no(e: &io::Error) -> bool {
    use io::ErrorKind::{ConnectionRefused, InvalidInput, NotFound};
    matches!(e.kind(), ConnectionRefused | InvalidInput | NotFound)
}

/// How much of the answer is left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Left {
    Bytes(u64),
    /// Of this chunk; others follow.
    Chunk(u64),
    /// Before the first chunk.
    Chunks,
    UntilClosed,
}

struct Body {
    from: BufReader<TcpStream>,
    left: Left,
}

fn malformed(e: impl std::fmt::Debug) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("not HTTP: {e:?}"))
}

/// The status, and how the body comes.
fn head_of(from: &mut impl BufRead) -> io::Result<(u16, Left)> {
    let mut head = Vec::new();
    let mut lines = from.take(MAX_HEAD);
    while !head.ends_with(b"\r\n\r\n") {
        if lines.read_until(b'\n', &mut head)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
    }
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut answer = httparse::Response::new(&mut headers);
    answer.parse(&head).map_err(malformed)?;
    let header = |name: &str| {
        let mut all = answer.headers.iter();
        let found = all.find(|h| h.name.eq_ignore_ascii_case(name))?;
        std::str::from_utf8(found.value).ok()
    };
    let chunked = header("transfer-encoding").is_some_and(|v| v.eq_ignore_ascii_case("chunked"));
    let left = match header("content-length") {
        _ if chunked => Left::Chunks,
        Some(length) => Left::Bytes(length.trim().parse().map_err(malformed)?),
        None if answer.code == Some(204) => Left::Bytes(0),
        None => Left::UntilClosed,
    };
    Ok((answer.code.unwrap_or_default(), left))
}

impl Body {
    /// The size of the next chunk; 0: it was the last.
    fn next_chunk(&mut self) -> io::Result<u64> {
        let mut line = Vec::new();
        (&mut self.from).take(1024).read_until(b'\n', &mut line)?;
        match httparse::parse_chunk_size(&line) {
            Ok(httparse::Status::Complete((_, size))) => Ok(size),
            Ok(httparse::Status::Partial) => Err(io::ErrorKind::UnexpectedEof.into()),
            Err(e) => Err(malformed(e)),
        }
    }
}

impl Read for Body {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let most = match self.left {
            Left::UntilClosed => return self.from.read(buf),
            Left::Bytes(left) => left,
            Left::Chunk(left @ 1..) => left,
            Left::Chunk(0) | Left::Chunks => {
                if self.left != Left::Chunks {
                    self.from.read_exact(&mut [0; 2])?;
                }
                let size = self.next_chunk()?;
                self.left = match size {
                    0 => Left::Bytes(0),
                    size => Left::Chunk(size),
                };
                size
            }
        };
        let most = usize::try_from(most).unwrap_or(usize::MAX).min(buf.len());
        if most == 0 {
            return Ok(0);
        }
        let n = self.from.read(&mut buf[..most])?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        match &mut self.left {
            Left::Bytes(left) | Left::Chunk(left) => *left -= n as u64,
            Left::Chunks | Left::UntilClosed => {}
        }
        Ok(n)
    }
}

/// The events of a stream (`text/event-stream`), each a line of JSON. One that is not is passed over.
pub struct Events(BufReader<Body>);

impl Iterator for Events {
    type Item = Value;

    fn next(&mut self) -> Option<Value> {
        loop {
            let mut line = Vec::new();
            let read = (&mut self.0).take(MAX_BODY).read_until(b'\n', &mut line);
            if read.ok()? == 0 {
                return None;
            }
            let data = line.strip_prefix(b"data:").map(serde_json::from_slice);
            if let Some(Ok(event)) = data {
                return Some(event);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// Answers one call with `answer` as it stands, and gives what was asked.
    fn answering(answer: &'static [u8]) -> (Address, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = Vec::new();
            let mut from = BufReader::new(stream.try_clone().unwrap());
            while !asked.ends_with(b"\r\n\r\n") {
                from.read_until(b'\n', &mut asked).unwrap();
            }
            // In small parts, as they can come.
            for part in answer.chunks(7) {
                stream.write_all(part).unwrap();
                stream.flush().unwrap();
            }
            tx.send(String::from_utf8(asked).unwrap()).unwrap();
        });
        (Address::of(&url, "opencode", "secret").unwrap(), rx)
    }

    #[test]
    fn only_a_server_on_this_computer_is_called() {
        for not in [
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:80@example.org/",
            "http://localhost:80",
            "http://10.0.0.1:80",
            "https://127.0.0.1:80",
        ] {
            assert!(Address::of(not, "u", "p").is_none(), "{not}");
        }
        let address = Address::of("http://127.0.0.1:4096/", "u", "p").unwrap();
        assert_eq!(address.url(), "http://127.0.0.1:4096");
    }

    #[test]
    fn an_answer_is_read_however_it_comes() {
        for answer in [
            &b"HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n{\"data\":true}more"[..],
            b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\n{\"dat\r\n8;x=y\r\na\":true}\r\n0\r\n\r\n",
            b"HTTP/1.1 200 OK\r\n\r\n{\"data\":true}",
        ] {
            let (address, asked) = answering(answer);
            let got = address.call("GET", "/api/x", None).unwrap();
            assert_eq!(got, json!({ "data": true }));
            let asked = asked.recv().unwrap();
            assert!(asked.starts_with("GET /api/x HTTP/1.1\r\n"), "{asked}");
            // `opencode:secret`
            assert!(asked.contains("Basic b3BlbmNvZGU6c2VjcmV0\r\n"), "{asked}");
        }
        let (address, _asked) = answering(b"HTTP/1.1 204 No Content\r\n\r\n");
        assert_eq!(address.call("POST", "/", None).unwrap(), Value::Null);
    }

    #[test]
    fn half_an_answer_is_an_error() {
        for half in [
            &b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{}"[..],
            b"no HTTP at all\r\n\r\n",
        ] {
            let (address, _asked) = answering(half);
            assert!(address.call("GET", "/", None).is_err());
        }
    }
}
