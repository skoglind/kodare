import { describe, expect, it } from "vitest";
import { isSecret, kindOf, parseSettings, setValue, toggled } from "./settingsFile";

describe("settings files", () => {
  it("reads keys, values, sections and the comment above as the description", () => {
    const doc = parseSettings(
      [
        "# Top comment",
        "",
        "# The port it listens on",
        "PORT=8080",
        'export NAME = "Ada \\"A\\" L"',
        "DEBUG=true # inline",
        "[server]",
        "; the root",
        "root: /srv/www",
        "single = 'a # b'",
        "not an entry",
      ].join("\n"),
    );
    expect(doc.entries.map((e) => [e.section, e.key, e.value, e.kind, e.description])).toEqual([
      [null, "PORT", "8080", "number", "The port it listens on"],
      [null, "NAME", 'Ada "A" L', "text", ""],
      [null, "DEBUG", "true", "bool", ""],
      ["server", "root", "/srv/www", "path", "the root"],
      ["server", "single", "a # b", "text", ""],
    ]);
  });

  it("changes only the value's characters: comments, spacing, quotes and line breaks stay", () => {
    const text = "# c\r\nA = 1 # one\r\nB=\"x y\"\r\n[s]\r\nC: 'q'\r\n";
    const doc = parseSettings(text);
    const [a, b, c] = doc.entries;
    expect(setValue(doc, a!, "22")).toBe("# c\r\nA = 22 # one\r\nB=\"x y\"\r\n[s]\r\nC: 'q'\r\n");
    expect(setValue(doc, b!, 'say "hi"')).toBe(
      '# c\r\nA = 1 # one\r\nB="say \\"hi\\""\r\n[s]\r\nC: \'q\'\r\n',
    );
    expect(setValue(doc, c!, "r")).toBe("# c\r\nA = 1 # one\r\nB=\"x y\"\r\n[s]\r\nC: 'r'\r\n");
    expect(setValue(doc, a!, " lead")).toContain('A = " lead" # one');
    expect(setValue(doc, a!, "a #b")).toContain('A = "a #b" # one');
    expect(setValue(doc, a!, "1")).toBe(text);
  });

  it("a colon after a name with spaces is not a setting (nginx and other block files)", () => {
    const doc = parseSettings("server {\n  proxy_pass http://x;\n  listen 80;\n}\nmy key = v\n");
    expect(doc.entries.map((e) => e.key)).toEqual(["my key"]);
  });

  it("guesses the input kind and secret names", () => {
    expect(["yes", "-3.5", "~/a", "./b", "/c", "hello", "1.2.3"].map(kindOf)).toEqual([
      "bool",
      "number",
      "path",
      "path",
      "path",
      "text",
      "text",
    ]);
    for (const s of [
      "API_KEY",
      "GITHUB_TOKEN",
      "db.password",
      "client_secret",
      "PWD",
      "aws-credentials",
    ])
      expect(isSecret(s), s).toBe(true);
    for (const s of ["PORT", "KEYBOARD_LAYOUT", "indent_size", "monkey"])
      expect(isSecret(s), s).toBe(false);
  });

  it("a key named constructor or __proto__ is an ordinary setting", () => {
    const doc = parseSettings("constructor=1\n__proto__=2");
    expect(doc.entries.map((e) => [e.key, e.value])).toEqual([
      ["constructor", "1"],
      ["__proto__", "2"],
    ]);
    expect(kindOf("constructor")).toBe("text");
    expect(toggled("constructor")).toBe("constructor");
  });
});
