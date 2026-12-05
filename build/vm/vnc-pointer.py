"""Pointer events for a test VM's screen (build/vm/vm.sh input): a minimal RFB client for QEMU's VNC server on
127.0.0.1, no password, no dependencies. The VMs' pointer is a USB tablet (absolute); QEMU's monitor `mouse_move` does
not move it on aarch64, and vncdotool needs pip. The client asks for QEMU's pointer-type-change pseudo-encoding, so the
server settles on absolute coordinates (screen pixels).

    vnc-pointer.py <port> <action>...
      move X Y | click X Y | rclick X Y | dclick X Y | scroll X Y N (N > 0 down, < 0 up) | drag X1 Y1 X2 Y2
"""

import socket
import struct
import sys
import time


def recv_exact(s, n):
    data = b""
    while len(data) < n:
        chunk = s.recv(n - len(data))
        if not chunk:
            raise SystemExit("vnc-pointer: the VNC server closed the connection")
        data += chunk
    return data


def connect(port):
    s = socket.create_connection(("127.0.0.1", port), timeout=10)
    recv_exact(s, 12)  # the server's protocol version
    s.sendall(b"RFB 003.008\n")
    types = recv_exact(s, recv_exact(s, 1)[0])
    if 1 not in types:  # 1: no authentication
        raise SystemExit("vnc-pointer: the VNC server wants a password")
    s.sendall(b"\x01")
    if struct.unpack(">I", recv_exact(s, 4))[0] != 0:
        raise SystemExit("vnc-pointer: the VNC server refused the connection")
    s.sendall(b"\x01")  # ClientInit: shared
    head = recv_exact(s, 24)  # ServerInit: size, pixel format, name length
    recv_exact(s, struct.unpack(">I", head[20:24])[0])
    # SetEncodings: Raw and QEMU's pointer type change (-257).
    s.sendall(struct.pack(">BBHii", 2, 0, 2, 0, -257))
    time.sleep(0.1)
    return s


def pointer(s, mask, x, y):
    s.sendall(struct.pack(">BBHH", 5, mask, x, y))
    time.sleep(0.05)


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    s = connect(int(sys.argv[1]))
    args = sys.argv[2:]

    def num():
        return int(args.pop(0))

    while args:
        op = args.pop(0)
        if op == "move":
            pointer(s, 0, num(), num())
        elif op in ("click", "rclick", "dclick"):
            x, y = num(), num()
            button = 4 if op == "rclick" else 1
            pointer(s, 0, x, y)
            time.sleep(0.2)
            for _ in range(2 if op == "dclick" else 1):
                pointer(s, button, x, y)
                time.sleep(0.08)
                pointer(s, 0, x, y)
                time.sleep(0.08)
        elif op == "scroll":
            x, y, n = num(), num(), num()
            wheel = 16 if n > 0 else 8
            pointer(s, 0, x, y)
            for _ in range(abs(n)):
                pointer(s, wheel, x, y)
                pointer(s, 0, x, y)
        elif op == "drag":
            x1, y1, x2, y2 = num(), num(), num(), num()
            pointer(s, 0, x1, y1)
            time.sleep(0.2)
            pointer(s, 1, x1, y1)
            for i in range(1, 11):
                pointer(s, 1, x1 + (x2 - x1) * i // 10, y1 + (y2 - y1) * i // 10)
            pointer(s, 0, x2, y2)
        else:
            raise SystemExit("vnc-pointer: unknown action " + op)
    time.sleep(0.2)
    s.close()


main()
