#!/usr/bin/env python3
"""Points the PT_NOTE and PT_GNU_PROPERTY program headers of ELF files back at their note sections (TASK-000039).

snapcraft (9.2.2) patches every ELF file of a classic snap with the patchelf it bundles, version 0.9 (2016). When
the new RPATH or interpreter does not fit, that patchelf moves the first sections — the .note.* sections among them
— to a new segment and updates their section headers, but leaves the PT_NOTE and PT_GNU_PROPERTY program headers at
the old place, where other bytes now are (`readelf -n`: "note with invalid namesz and/or descsz"). Whatever reads notes
through the program headers then reads garbage: Mesa's llvmpipe looks up its own build ID with dl_iterate_phdr when it
creates a context and crashed (the amd64 snap on a machine without a GPU, 2026-12-04); glibc reads the CET properties
through PT_GNU_PROPERTY. patchelf 0.10 and newer move the headers along (Ubuntu 24.04's 0.18 does).

snap/snapcraft.yaml runs this in the last part's override-prime, after every other part was primed and patched:

    python3 -I snap/fix-elf-notes.py <prime dir>     fix every ELF file under it in place; print what changed
    python3 -I snap/fix-elf-notes.py --check <dir>   change nothing; exit 1 if any file needs the fix

Only 64-bit little-endian files (x86_64, aarch64) are handled; others are left alone. A header is "broken" when no
note section starts where it points. It is pointed at the note sections no valid PT_NOTE covers that lie inside a
PT_LOAD segment: PT_GNU_PROPERTY at .note.gnu.property of its size; PT_NOTE at the one run of back-to-back free note
sections of its size (several runs: those whose alignment equals the header's — patchelf 0.9 may raise a moved
section's alignment), or, when the header covered several notes of which only some moved, at the largest run still
inside its range (its size shrunk to that run), or, when they were scattered, at .note.gnu.build-id alone. Otherwise
it is left alone. Each header keeps its own alignment.
"""
import os
import struct
import sys

PT_LOAD, PT_NOTE, PT_GNU_PROPERTY = 1, 4, 0x6474E553
SHT_NOTE = 7


def sections(data):
    """(name, offset, addr, size, align) of every SHT_NOTE section."""
    shoff, = struct.unpack_from("<Q", data, 0x28)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x3A)
    if shoff == 0 or shnum == 0 or shoff + shnum * shentsize > len(data):
        return []
    str_off, = struct.unpack_from("<Q", data, shoff + shstrndx * shentsize + 0x18)
    found = []
    for i in range(shnum):
        base = shoff + i * shentsize
        name_off, sh_type = struct.unpack_from("<II", data, base)
        if sh_type != SHT_NOTE:
            continue
        addr, offset, size = struct.unpack_from("<QQQ", data, base + 0x10)
        align, = struct.unpack_from("<Q", data, base + 0x30)
        end = data.index(b"\0", str_off + name_off)
        found.append((data[str_off + name_off:end].decode(), offset, addr, size, align))
    return found


def program_headers(data):
    """(index, type, offset, vaddr, filesz, align) of every program header."""
    phoff, = struct.unpack_from("<Q", data, 0x20)
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    result = []
    for i in range(phnum):
        base = phoff + i * phentsize
        p_type, _flags, p_offset, p_vaddr, _paddr, p_filesz, _memsz, p_align = struct.unpack_from(
            "<IIQQQQQQ", data, base
        )
        result.append((i, p_type, p_offset, p_vaddr, p_filesz, p_align))
    return result


def fixes(data):
    """[(header index, new offset, new vaddr, new size, what)] the file needs."""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        return []
    notes = sections(data)
    if not notes:
        return []
    phdrs = program_headers(data)
    loads = [(off, vaddr, size) for _, t, off, vaddr, size, _ in phdrs if t == PT_LOAD]

    def loaded(note):
        return any(o <= note[1] and note[1] + note[3] <= o + s and v - o == note[2] - note[1] for o, v, s in loads)

    def valid(off, vaddr):
        return any(n[1] == off and n[2] == vaddr for n in notes)

    def inside(note, off, size):
        return off <= note[1] and note[1] + note[3] <= off + size

    # Note sections a valid PT_NOTE already covers; the others are free for the broken headers.
    covered = {
        n
        for _, t, off, vaddr, size, _ in phdrs
        if t == PT_NOTE and valid(off, vaddr)
        for n in notes
        if inside(n, off, size)
    }
    free = sorted((n for n in notes if n not in covered and loaded(n)), key=lambda n: n[1])

    def runs():
        """Every run of free note sections back to back (up to alignment padding): (offset, vaddr, size, names)."""
        for a in range(len(free)):
            end = free[a][1] + free[a][3]
            names = [free[a][0]]
            yield free[a][1], free[a][2], free[a][3], names[:]
            for b in range(a + 1, len(free)):
                n = free[b]
                if n[1] < end or n[1] - end >= max(n[4], 1) or n[2] - free[a][2] != n[1] - free[a][1]:
                    break
                end = n[1] + n[3]
                names.append(n[0])
                yield free[a][1], free[a][2], end - free[a][1], names[:]

    out = []
    for i, t, off, vaddr, size, align in phdrs:
        if t not in (PT_NOTE, PT_GNU_PROPERTY) or valid(off, vaddr):
            continue
        if t == PT_GNU_PROPERTY:
            found = [
                (n[1], n[2], n[3], [n[0]]) for n in notes if n[0] == ".note.gnu.property" and n[3] == size and loaded(n)
            ]
        else:
            found = [r for r in runs() if r[2] == size]
            if len(found) > 1:  # e.g. .note.ABI-tag and .note.gnu.property, both 0x20: the alignment decides
                found = [r for r in found if all(n[4] == align for n in free if n[0] in r[3])] or found
            if not found:
                # A header over several notes, of which patchelf moved only some: keep the ones left in its range.
                found = [r for r in runs() if inside((None, r[0], r[1], r[2]), off, size)]
                found = [max(found, key=lambda r: r[2])] if found else []
            if not found:
                # Scattered all over: keep the build ID, which readers of notes look for.
                found = [r for r in runs() if r[3] == [".note.gnu.build-id"]]
        if len(found) == 1:
            o, v, sz, names = found[0]
            out.append((i, o, v, sz, "+".join(names)))
            if t == PT_NOTE:
                for n in list(free):
                    if n[0] in names and inside(n, o, sz):
                        free.remove(n)
    return out


def apply(data, todo):
    phoff, = struct.unpack_from("<Q", data, 0x20)
    phentsize, = struct.unpack_from("<H", data, 0x36)
    for i, offset, vaddr, size, _what in todo:
        base = phoff + i * phentsize
        struct.pack_into("<QQQQQ", data, base + 8, offset, vaddr, vaddr, size, size)


def main(argv):
    check = argv[:1] == ["--check"]
    if check:
        argv = argv[1:]
    if len(argv) != 1:
        print(__doc__.split("\n\n")[2], file=sys.stderr)
        return 2
    changed = 0
    for root, _dirs, files in os.walk(argv[0]):
        for name in files:
            path = os.path.join(root, name)
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            with open(path, "rb") as f:
                if f.read(4) != b"\x7fELF":
                    continue
                f.seek(0)
                data = bytearray(f.read())
            todo = fixes(data)
            if not todo:
                continue
            changed += 1
            what = ", ".join(f"header {i} -> {n} @ {o:#x}" for i, o, _v, _s, n in todo)
            print(f"{'needs' if check else 'fixed'}: {os.path.relpath(path, argv[0])}: {what}")
            if not check:
                apply(data, todo)
                mode = os.stat(path).st_mode
                # A new file: the primed one may be a hard link into the stage or the part's install folder.
                tmp = path + ".fix-elf-notes"
                with open(tmp, "wb") as f:
                    f.write(data)
                os.chmod(tmp, mode)
                os.replace(tmp, path)
    print(f"{changed} ELF file(s) {'need the fix' if check else 'fixed'}")
    return 1 if check and changed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
