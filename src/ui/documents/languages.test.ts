// T-M3-08 — language choice, go-to positions (AC-M3-23, REQ-DOC-17); line separators: lineBreaks.test.ts.
import { describe, expect, it } from "vitest";
import { languageOf, languageOfFence, positionOf } from "./languages";

describe("languageOf (AC-M3-23)", () => {
  it.each([
    ["package.json", "json"],
    ["a.yml", "yaml"],
    ["Cargo.toml", "toml"],
    ["schema.sql", "sql"],
    ["a.js", "javascript"],
    ["a.ts", "typescript"],
    ["App.tsx", "tsx"],
    ["main.rs", "rust"],
    ["x.py", "python"],
    ["README.md", "markdown"],
    ["run.sh", "shell"],
    [".bashrc", "shell"],
  ] as const)("%s → %s", (name, lang) => expect(languageOf(name)).toBe(lang));

  it("covers more config names, JSON with comments and scripts by their #! line (F-T-M3-08-07)", () => {
    expect(languageOf(".zprofile")).toBe("shell");
    expect(languageOf("Pipfile")).toBe("toml");
    expect(languageOf("tsconfig.json")).toBe("jsonc");
    expect(languageOf("a.json5")).toBe("jsonc");
    expect(languageOf("deploy", "#!/usr/bin/env bash\necho")).toBe("shell");
    expect(languageOf("tool", "#!/usr/bin/python3\n")).toBe("python");
    expect(languageOf("notes", "no shebang")).toBeNull();
  });

  it.each([
    ["index.html", "html"],
    ["page.HTM", "html"],
    ["style.css", "css"],
    ["theme.scss", "scss"],
    ["vars.less", "less"],
    ["old.sass", "sass"],
    ["pom.xml", "xml"],
    ["icon.svg", "xml"],
    ["App.csproj", "xml"],
    ["main.go", "go"],
    ["main.c", "c"],
    ["util.h", "cpp"],
    ["main.cpp", "cpp"],
    ["vec.hpp", "cpp"],
    ["Main.java", "java"],
    ["Program.cs", "csharp"],
    ["build.gradle.kts", "kotlin"],
    ["App.kt", "kotlin"],
    ["Main.scala", "scala"],
    ["main.dart", "dart"],
    ["app.rb", "ruby"],
    ["Gemfile", "ruby"],
    ["Rakefile", "ruby"],
    ["Dockerfile", "dockerfile"],
    ["Containerfile", "dockerfile"],
    ["Dockerfile.dev", "dockerfile"],
    ["web.dockerfile", "dockerfile"],
    ["fix.patch", "diff"],
    ["a.diff", "diff"],
    ["setup.cfg", "properties"],
    ["php.ini", "properties"],
    ["app.properties", "properties"],
    ["kodare.desktop", "properties"],
    ["sshd.service", "properties"],
    [".editorconfig", "properties"],
    [".gitconfig", "properties"],
    ["init.lua", "lua"],
    ["App.swift", "swift"],
    ["build.ps1", "powershell"],
    ["tool.pl", "perl"],
    ["api.proto", "protobuf"],
    ["CMakeLists.txt", "cmake"],
    ["deps.cmake", "cmake"],
    ["nginx.conf", "nginx"],
    ["Jenkinsfile", "groovy"],
    ["build.gradle", "groovy"],
    ["plot.R", "r"],
  ] as const)("%s → %s (T-INV-62)", (name, lang) => expect(languageOf(name)).toBe(lang));

  it("reads more interpreters from the #! line (T-INV-62)", () => {
    expect(languageOf("release", "#!/usr/bin/env ruby\nputs 1")).toBe("ruby");
    expect(languageOf("report", "#!/usr/bin/perl -w\n")).toBe("perl");
    expect(languageOf("conf", "#!/usr/bin/env lua5.4\n")).toBe("lua");
    expect(languageOf("setup", "#!/usr/bin/env pwsh\n")).toBe("powershell");
    expect(languageOf("run", "#!/bin/sh\n")).toBe("shell");
  });

  it("other text is plain", () => {
    expect(languageOf("notes.txt")).toBeNull();
    expect(languageOf("Makefile")).toBeNull();
    expect(languageOf(".env")).toBeNull();
    expect(languageOf("constructor")).toBeNull();
    expect(languageOf("a.toString")).toBeNull();
    expect(languageOf("data.bin")).toBeNull();
  });
});

describe("languageOfFence (T-INV-62)", () => {
  it.each([
    ["js", "javascript"],
    ["TypeScript", "typescript"],
    ["yml", "yaml"],
    ["bash", "shell"],
    ["html", "html"],
    ["xml", "xml"],
    ["go", "go"],
    ["golang", "go"],
    ["c", "c"],
    ["c++", "cpp"],
    ["cpp", "cpp"],
    ["java", "java"],
    ["c#", "csharp"],
    ["cs", "csharp"],
    ["kotlin", "kotlin"],
    ["ruby", "ruby"],
    ["dockerfile", "dockerfile"],
    ["docker", "dockerfile"],
    ["diff", "diff"],
    ["ini", "properties"],
    ["lua", "lua"],
    ["pwsh", "powershell"],
    ["proto", "protobuf"],
    ["cmake", "cmake"],
  ] as const)("%s → %s", (lang, key) => expect(languageOfFence(lang)).toBe(key));

  it("an unknown or empty name is plain", () => {
    expect(languageOfFence("")).toBeNull();
    expect(languageOfFence("mermaid")).toBeNull();
    expect(languageOfFence("constructor")).toBeNull();
  });
});

describe("positionOf (REQ-DOC-17)", () => {
  // "ab\nå😀 x\n" → line 1 from 0 (length 2), line 2 from 3 (length 5 in UTF-16: å=1, 😀=2, space, x)
  const lines = [
    { from: 0, length: 2 },
    { from: 3, length: 5 },
  ];
  const at = (n: number) => lines[n - 1] ?? null;
  it("maps a line and a UTF-16 range to positions, clamped", () => {
    expect(positionOf(at, 2, 2, [3, 4])).toEqual({ anchor: 6, head: 7 });
    expect(positionOf(at, 2, 2)).toEqual({ anchor: 3, head: 3 });
    expect(positionOf(at, 2, 9, [0, 99])).toEqual({ anchor: 3, head: 8 });
    expect(positionOf(at, 2, 0)).toEqual({ anchor: 0, head: 0 });
  });
});
