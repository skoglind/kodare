// snap/fix-elf-notes.py (TASK-000039): repairs the note program headers snapcraft's patchelf 0.9 leaves pointing at
// the wrong bytes, and snap/snapcraft.yaml runs it after every other part was primed and patched.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const script = join(__dirname, "..", "snap", "fix-elf-notes.py");
const PT_LOAD = 1;
const PT_NOTE = 4;
const PT_GNU_PROPERTY = 0x6474e553;
const SHT_NOTE = 7;
const SHT_STRTAB = 3;

interface Note {
  name: string;
  offset: number;
  size: number;
  align: number;
}
interface Header {
  type: number;
  offset: number;
  size: number;
  align: number;
}

/** A 64-bit little-endian ELF file of 0x1000 bytes, all in one PT_LOAD at address 0, with the given note sections
 * (their bytes are not real notes: only the headers matter here) and program headers. */
function elf(notes: Note[], headers: Header[]): Buffer {
  const data = Buffer.alloc(0x1000);
  const phoff = 0x40;
  const phnum = headers.length + 1;
  const names = ["", ...notes.map((n) => n.name), ".shstrtab"];
  const strtab = Buffer.from(names.join("\0") + "\0");
  const stroff = 0xd00;
  strtab.copy(data, stroff);
  const shoff = 0xe00;
  const shnum = notes.length + 2;
  data.write("\x7fELF", 0, "latin1");
  data[4] = 2; // 64-bit
  data[5] = 1; // little-endian
  data[6] = 1;
  data.writeUInt16LE(3, 0x10); // ET_DYN
  data.writeUInt16LE(62, 0x12); // x86_64
  data.writeBigUInt64LE(BigInt(phoff), 0x20);
  data.writeBigUInt64LE(BigInt(shoff), 0x28);
  data.writeUInt16LE(64, 0x34);
  data.writeUInt16LE(56, 0x36);
  data.writeUInt16LE(phnum, 0x38);
  data.writeUInt16LE(64, 0x3a);
  data.writeUInt16LE(shnum, 0x3c);
  data.writeUInt16LE(shnum - 1, 0x3e);
  const phdr = (i: number, h: Header) => {
    const b = phoff + i * 56;
    data.writeUInt32LE(h.type, b);
    data.writeUInt32LE(4, b + 4);
    data.writeBigUInt64LE(BigInt(h.offset), b + 8);
    data.writeBigUInt64LE(BigInt(h.offset), b + 16);
    data.writeBigUInt64LE(BigInt(h.offset), b + 24);
    data.writeBigUInt64LE(BigInt(h.size), b + 32);
    data.writeBigUInt64LE(BigInt(h.size), b + 40);
    data.writeBigUInt64LE(BigInt(h.align), b + 48);
  };
  phdr(0, { type: PT_LOAD, offset: 0, size: 0x1000, align: 0x1000 });
  headers.forEach((h, i) => phdr(i + 1, h));
  const shdr = (
    i: number,
    nameOff: number,
    type: number,
    offset: number,
    size: number,
    align: number,
  ) => {
    const b = shoff + i * 64;
    data.writeUInt32LE(nameOff, b);
    data.writeUInt32LE(type, b + 4);
    data.writeBigUInt64LE(BigInt(type === SHT_NOTE ? offset : 0), b + 0x10);
    data.writeBigUInt64LE(BigInt(offset), b + 0x18);
    data.writeBigUInt64LE(BigInt(size), b + 0x20);
    data.writeBigUInt64LE(BigInt(align), b + 0x30);
  };
  let nameOff = 1;
  notes.forEach((n, i) => {
    shdr(i + 1, nameOff, SHT_NOTE, n.offset, n.size, n.align);
    nameOff += n.name.length + 1;
  });
  shdr(shnum - 1, nameOff, SHT_STRTAB, stroff, strtab.length, 1);
  return data;
}

function headersOf(data: Buffer): Header[] {
  const out: Header[] = [];
  for (let i = 1; i < data.readUInt16LE(0x38); i++) {
    const b = 0x40 + i * 56;
    const offset = Number(data.readBigUInt64LE(b + 8));
    out.push({
      type: data.readUInt32LE(b),
      offset,
      size: Number(data.readBigUInt64LE(b + 32)),
      align: Number(data.readBigUInt64LE(b + 48)),
    });
    expect(Number(data.readBigUInt64LE(b + 16)), "vaddr follows the offset").toBe(offset);
  }
  return out;
}

const property = { name: ".note.gnu.property", size: 0x20, align: 8 };
const buildId = { name: ".note.gnu.build-id", size: 0x24, align: 4 };
const abiTag = { name: ".note.ABI-tag", size: 0x20, align: 4 };

// Linux release tooling (bash, ELF files, symbolic links): not run on Windows (TASK-000132).
const linuxTools = describe.skipIf(process.platform === "win32");

linuxTools("snap/fix-elf-notes.py", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kodare-elf-notes-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (...args: string[]) =>
    spawnSync("python3", ["-I", script, ...args, dir], { encoding: "utf8" });
  const fix = (data: Buffer): Header[] => {
    writeFileSync(join(dir, "lib.so"), data, { mode: 0o755 });
    expect(run("--check").status, "--check finds the broken file").toBe(1);
    expect(run().status).toBe(0);
    expect(run("--check").status, "--check after the fix").toBe(0);
    return headersOf(readFileSync(join(dir, "lib.so")));
  };

  it("points headers at the sections patchelf 0.9 moved (libgallium's layout, the build ID realigned to 8)", () => {
    // Before: property at 0x2e0 (two headers), build ID at 0x300; patchelf moved both to 0x7c8/0x7f0.
    const notes = [
      { ...buildId, offset: 0x7c8, align: 8 },
      { ...property, offset: 0x7f0 },
    ];
    const headers = fix(
      elf(notes, [
        { type: PT_NOTE, offset: 0x2e0, size: 0x20, align: 8 },
        { type: PT_GNU_PROPERTY, offset: 0x2e0, size: 0x20, align: 8 },
        { type: PT_NOTE, offset: 0x300, size: 0x24, align: 4 },
      ]),
    );
    expect(headers).toEqual([
      { type: PT_NOTE, offset: 0x7f0, size: 0x20, align: 8 },
      { type: PT_GNU_PROPERTY, offset: 0x7f0, size: 0x20, align: 8 },
      { type: PT_NOTE, offset: 0x7c8, size: 0x24, align: 4 },
    ]);
  });

  it("tells two notes of one size apart by the header's alignment (gst-ptp-helper's layout)", () => {
    const notes = [
      { ...buildId, offset: 0x390 },
      { ...abiTag, offset: 0x3b4 },
      { ...property, offset: 0x708 },
    ];
    const headers = fix(
      elf(notes, [
        { type: PT_NOTE, offset: 0x370, size: 0x20, align: 8 },
        { type: PT_NOTE, offset: 0x390, size: 0x44, align: 4 },
        { type: PT_GNU_PROPERTY, offset: 0x370, size: 0x20, align: 8 },
      ]),
    );
    expect(headers.map((h) => h.offset)).toEqual([0x708, 0x390, 0x708]);
  });

  it("shrinks a header over several notes to those left in its range (Kodare's own binaries)", () => {
    // Before: the ABI tag at 0x2fc and the build ID at 0x31c under one header; patchelf moved only the ABI tag.
    const notes = [
      { ...buildId, offset: 0x31c },
      { ...abiTag, offset: 0x8f0 },
    ];
    const headers = fix(elf(notes, [{ type: PT_NOTE, offset: 0x2fc, size: 0x44, align: 4 }]));
    expect(headers).toEqual([{ type: PT_NOTE, offset: 0x31c, size: 0x24, align: 4 }]);
  });

  it("keeps the build ID when the notes under one header were scattered (libatomic's layout)", () => {
    const notes = [
      { ...buildId, offset: 0x758 },
      { ...property, offset: 0x780 },
      { name: ".note.package", offset: 0xa10, size: 0x78, align: 4 },
    ];
    const headers = fix(
      elf(notes, [
        { type: PT_NOTE, offset: 0x2a8, size: 0x20, align: 8 },
        { type: PT_GNU_PROPERTY, offset: 0x2a8, size: 0x20, align: 8 },
        { type: PT_NOTE, offset: 0x2c8, size: 0x9c, align: 4 },
      ]),
    );
    expect(headers.map((h) => [h.offset, h.size])).toEqual([
      [0x780, 0x20],
      [0x780, 0x20],
      [0x758, 0x24],
    ]);
  });

  it("leaves a sound file, other files and links alone", () => {
    const sound = elf(
      [
        { ...property, offset: 0x2e0 },
        { ...buildId, offset: 0x300 },
      ],
      [
        { type: PT_NOTE, offset: 0x2e0, size: 0x20, align: 8 },
        { type: PT_GNU_PROPERTY, offset: 0x2e0, size: 0x20, align: 8 },
        { type: PT_NOTE, offset: 0x300, size: 0x24, align: 4 },
      ],
    );
    writeFileSync(join(dir, "sound.so"), sound);
    writeFileSync(join(dir, "README"), "not an ELF file\n");
    execFileSync("ln", ["-s", "/nonexistent", join(dir, "dangling")]);
    expect(run("--check").status).toBe(0);
    const out = run();
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("0 ELF file(s) fixed");
    expect(readFileSync(join(dir, "sound.so")).equals(sound)).toBe(true);
  });
});

describe("snap/snapcraft.yaml", () => {
  it("repairs the note headers in a last part, after the patched part's prime step", () => {
    const yaml = parse(readFileSync(join(__dirname, "..", "snap", "snapcraft.yaml"), "utf8")) as {
      parts: Record<string, Record<string, unknown>>;
    };
    const names = Object.keys(yaml.parts);
    expect(names.at(-1)).toBe("elf-notes");
    const kodare = yaml.parts.kodare ?? {};
    expect(kodare["build-attributes"]).toContain("enable-patchelf");
    // snapcraft patches nothing a part with override-prime primes.
    expect(kodare).not.toHaveProperty("override-prime");
    const notes = yaml.parts["elf-notes"] ?? {};
    expect(notes.after).toEqual(names.filter((n) => n !== "elf-notes"));
    expect(notes["override-prime"]).toBe(
      'craftctl default\npython3 -I "$CRAFT_PROJECT_DIR/snap/fix-elf-notes.py" "$CRAFT_PRIME"\n' +
        'python3 -I "$CRAFT_PROJECT_DIR/snap/fix-elf-notes.py" --check "$CRAFT_PRIME"\n',
    );
  });
});
