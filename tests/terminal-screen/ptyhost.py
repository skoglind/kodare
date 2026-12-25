"""A program on a pseudo terminal for record.mjs: its output on stdout; keys and sizes come framed on stdin."""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

cols, rows = int(sys.argv[1]), int(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[3], sys.argv[3:])


def resize(c, r):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))


resize(cols, rows)
frames = b""
while True:
    ready, _, _ = select.select([fd, 0], [], [])
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            break
        frames += data
        while len(frames) >= 5:
            size = struct.unpack(">I", frames[1:5])[0]
            if len(frames) < 5 + size:
                break
            kind, body = frames[:1], frames[5 : 5 + size]
            frames = frames[5 + size :]
            if kind == b"D":
                os.write(fd, body)
            else:
                resize(*map(int, body.split(b",")))
try:
    os.kill(pid, signal.SIGHUP)
except ProcessLookupError:
    pass
