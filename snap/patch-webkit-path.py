#!/usr/bin/env python3
"""Points WebKitGTK's compiled-in helper folder at the snap (TASK-000036, T-PUB-08b).

    patch-webkit-path.py LIBRARY OLD NEW

libwebkit2gtk-4.1 starts WebKitWebProcess, WebKitNetworkProcess and WebKitGPUProcess from PKGLIBEXECDIR and loads
its injected bundle from PKGLIBDIR/injected-bundle/, both compiled in as /usr/lib/<triplet>/webkit2gtk-4.1; only a
DEVELOPER_MODE build reads WEBKIT_EXEC_PATH (Source/WebKit/Shared/glib/ProcessExecutablePathGLib.cpp), and
Ubuntu's is not one. In a classic snap that path is the host's (none on Fedora, another WebKit elsewhere), so every
C string in LIBRARY that starts with OLD gets NEW in its place: the rest of the string moves up and the freed bytes
become NULs, so the string's slot keeps its size and nothing else in the file moves. NEW must not be longer than
OLD. Tauri's AppImage bundler does the same with a relative path (`/usr` -> `././`, resolved against the folder
AppRun changes to); the snap needs an absolute one. The file is replaced, not written in place: in snapcraft's folders
it may be a hard link to another copy.

Fails when OLD occurs nowhere and NEW is not there already (a WebKit that moved its helpers: the snap would start
without a web view).
"""

import os
import sys


def patch(data: bytes, old: bytes, new: bytes) -> tuple[bytes, int]:
    if len(new) > len(old):
        raise ValueError(f"{new!r} is longer than {old!r}")
    out = bytearray(data)
    count = 0
    start = 0
    while (i := data.find(old, start)) != -1:
        start = i + len(old)
        # Only a string's start (after a NUL), so a longer path that merely contains OLD stays as it is.
        if i > 0 and data[i - 1] != 0:
            continue
        end = data.index(b"\0", i)
        rest = data[i + len(old) : end]
        replaced = new + rest
        out[i:end] = replaced + b"\0" * (end - i - len(replaced))
        count += 1
    return bytes(out), count


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    library, old, new = sys.argv[1], sys.argv[2].encode(), sys.argv[3].encode()
    real = os.path.realpath(library)
    with open(real, "rb") as f:
        data = f.read()
    patched, count = patch(data, old, new)
    if count == 0:
        # A second build over the same install folder: already patched.
        if b"\0" + new in data:
            print(f"{real}: already patched ({new.decode()})")
            return 0
        print(f"{real}: no string starts with {old.decode()}", file=sys.stderr)
        return 1
    tmp = real + ".patching"
    with open(tmp, "wb") as f:
        f.write(patched)
    os.chmod(tmp, os.stat(real).st_mode & 0o7777)
    os.replace(tmp, real)
    print(f"{real}: {count} string(s) {old.decode()} -> {new.decode()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
