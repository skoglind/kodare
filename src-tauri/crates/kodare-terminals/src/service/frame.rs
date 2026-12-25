//! What goes over the socket between the terminals' service and Kodare: a length, a kind and the content. Control messages
//! are JSON; what a terminal writes and what is typed into it are plain bytes, named by a channel. A length or a kind that
//! cannot be is the end of the connection: what follows cannot be read either.

use std::io::{self, Read, Write};

/// Of one frame's content. What is longer goes in pieces.
pub const MAX_CONTENT: usize = 1024 * 1024;
/// The kind and the length before the content.
const HEAD: usize = 5;
const CHANNEL: usize = 4;

const CONTROL: u8 = 1;
const BYTES: u8 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Frame {
    /// One JSON object.
    Control(Vec<u8>),
    /// Of the terminal that has the channel in this connection.
    Bytes { channel: u32, bytes: Vec<u8> },
}

#[derive(Debug)]
pub enum FrameError {
    /// Between two frames: the other side is gone.
    Closed,
    TooLong(usize),
    /// Of a later version, or not ours at all.
    Kind(u8),
    /// A frame that ends too early.
    Short,
    Io(io::Error),
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FrameError::Closed => f.write_str("the connection was closed"),
            FrameError::TooLong(n) => write!(f, "a message of {n} bytes is too long"),
            FrameError::Kind(k) => write!(f, "a message of the unknown kind {k}"),
            FrameError::Short => f.write_str("a message was cut off"),
            FrameError::Io(e) => write!(f, "{e}"),
        }
    }
}

impl Frame {
    /// In one write, so that two threads that share the socket under a lock never mix their frames.
    pub fn write(&self, to: &mut impl Write) -> io::Result<()> {
        let (kind, channel, content) = match self {
            Frame::Control(json) => (CONTROL, None, json),
            Frame::Bytes { channel, bytes } => (BYTES, Some(channel.to_be_bytes()), bytes),
        };
        let length = content.len() + channel.map_or(0, |c| c.len());
        if length > MAX_CONTENT {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                FrameError::TooLong(length).to_string(),
            ));
        }
        let mut out = Vec::with_capacity(HEAD + length);
        out.push(kind);
        out.extend_from_slice(&(length as u32).to_be_bytes());
        out.extend(channel.into_iter().flatten());
        out.extend_from_slice(content);
        to.write_all(&out)
    }

    /// Whether the other side takes it.
    pub fn fits(&self) -> bool {
        match self {
            Frame::Control(json) => json.len() <= MAX_CONTENT,
            Frame::Bytes { bytes, .. } => CHANNEL + bytes.len() <= MAX_CONTENT,
        }
    }

    pub fn read(from: &mut impl Read) -> Result<Self, FrameError> {
        let mut head = [0; HEAD];
        // Nothing at all is a side that closed; a part of a head is not.
        loop {
            match from.read(&mut head[..1]) {
                Ok(0) => return Err(FrameError::Closed),
                Ok(_) => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => return Err(FrameError::Io(e)),
            }
        }
        fill(from, &mut head[1..])?;
        let [kind, length @ ..] = head;
        if !matches!(kind, CONTROL | BYTES) {
            return Err(FrameError::Kind(kind));
        }
        let length = u32::from_be_bytes(length) as usize;
        if length > MAX_CONTENT {
            return Err(FrameError::TooLong(length));
        }
        if kind == CONTROL {
            let mut json = vec![0; length];
            fill(from, &mut json)?;
            return Ok(Frame::Control(json));
        }
        let mut channel = [0; CHANNEL];
        let rest = length.checked_sub(CHANNEL).ok_or(FrameError::Short)?;
        fill(from, &mut channel)?;
        let mut bytes = vec![0; rest];
        fill(from, &mut bytes)?;
        Ok(Frame::Bytes {
            channel: u32::from_be_bytes(channel),
            bytes,
        })
    }

    /// `bytes` in as many frames as they need; none for none.
    pub fn pieces(channel: u32, bytes: &[u8]) -> impl Iterator<Item = Frame> + '_ {
        bytes
            .chunks(MAX_CONTENT - CHANNEL)
            .map(move |piece| Frame::Bytes {
                channel,
                bytes: piece.to_vec(),
            })
    }
}

fn fill(from: &mut impl Read, into: &mut [u8]) -> Result<(), FrameError> {
    from.read_exact(into).map_err(|e| match e.kind() {
        io::ErrorKind::UnexpectedEof => FrameError::Short,
        _ => FrameError::Io(e),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written(frame: &Frame) -> Vec<u8> {
        let mut out = Vec::new();
        frame.write(&mut out).unwrap();
        out
    }

    fn read(mut bytes: &[u8]) -> Result<Frame, FrameError> {
        Frame::read(&mut bytes)
    }

    #[test]
    fn what_cannot_be_a_frame_is_refused_before_its_content_is_read() {
        assert!(matches!(read(b"\x01\x00\x00"), Err(FrameError::Short)));
        assert!(matches!(
            read(b"\x01\x00\x00\x00\x05{}"),
            Err(FrameError::Short)
        ));
        assert!(matches!(
            read(b"GET / HTTP/1.1"),
            Err(FrameError::Kind(b'G'))
        ));
        assert!(matches!(
            read(b"\x01\x00\x10\x00\x01"),
            Err(FrameError::TooLong(n)) if n == MAX_CONTENT + 1
        ));
        // Bytes without a whole channel.
        assert!(matches!(
            read(b"\x02\x00\x00\x00\x03\x00\x00\x01"),
            Err(FrameError::Short)
        ));
    }

    #[test]
    fn long_output_goes_in_pieces_that_make_the_whole() {
        assert_eq!(Frame::pieces(1, b"").count(), 0);
        let long: Vec<u8> = (0..MAX_CONTENT * 2).map(|i| i as u8).collect();
        let mut together = Vec::new();
        for piece in Frame::pieces(7, &long) {
            match read(&written(&piece)).unwrap() {
                Frame::Bytes { channel: 7, bytes } => together.extend(bytes),
                other => panic!("{other:?}"),
            }
        }
        assert!(together == long);
    }
}
