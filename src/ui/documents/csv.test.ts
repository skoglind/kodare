import { describe, expect, it } from "vitest";
import { parseCsv, sniffDelimiter } from "./csv";

describe("parseCsv (RFC 4180)", () => {
  it.each([
    [
      "simple records, CRLF",
      "a,b,c\r\n1,2,3\r\n",
      [
        ["a", "b", "c"],
        ["1", "2", "3"],
      ],
    ],
    [
      "LF and a last record without a line break",
      "a,b\n1,2",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    ["a lone CR ends a record", "a\rb", [["a"], ["b"]]],
    ["quoted fields with commas", '"x, y",z', [["x, y", "z"]]],
    ["escaped quotes", '"say ""hi""",2', [['say "hi"', "2"]]],
    ["embedded line breaks", '"line 1\r\nline 2",x\n', [["line 1\r\nline 2", "x"]]],
    ["empty fields", ",a,,\n", [["", "a", "", ""]]],
    ["an empty quoted field", '"",x', [["", "x"]]],
    ["spaces are data", " a , b ", [[" a ", " b "]]],
    ["a quote inside an unquoted field stays", 'a"b,c', [['a"b', "c"]]],
    ["text after a closing quote is appended", '"a"b,c', [["ab", "c"]]],
    ["an unclosed quote runs to the end", '"a,b\nc', [["a,b\nc"]]],
    ["a byte order mark is dropped", "﻿a,b", [["a", "b"]]],
    ["an empty file has no rows", "", []],
    ["blank lines are not records", "a\n\nb\r\n\r\n", [["a"], ["b"]]],
    ["a quoted empty field is a record", 'a\n""\n', [["a"], [""]]],
    ["ragged rows are kept as they are", "a,b,c\n1\n", [["a", "b", "c"], ["1"]]],
  ])("%s", (_name, text, rows) => {
    expect(parseCsv(text)).toMatchObject({ rows, truncated: false, widerThanShown: false });
  });

  it("stops after the row cap and says more follow", () => {
    const text = Array.from({ length: 7 }, (_, i) => `r${i},"x\ny"`).join("\n");
    const t = parseCsv(text, ",", 5);
    expect(t.rows).toHaveLength(5);
    expect(t.rows[4]).toEqual(["r4", "x\ny"]);
    expect(t.truncated).toBe(true);
    expect(parseCsv("a\nb\n", ",", 2)).toMatchObject({
      rows: [["a"], ["b"]],
      truncated: false,
      widerThanShown: false,
    });
    expect(parseCsv("a\nb\n\n\r\n", ",", 2).truncated).toBe(false);
    expect(parseCsv("a\nb", ",", 2).truncated).toBe(false);
    expect(parseCsv("a\nb\nc", ",", 2).truncated).toBe(true);
  });
});

describe("sniffDelimiter", () => {
  it.each([
    ["a comma file", "a,b,c\n1,2,3\n", "data.csv", ","],
    [
      "a semicolon file (Excel in most European locales)",
      "namn;pris\nÄpple;12\nPäron;9\n",
      "data.csv",
      ";",
    ],
    ["decimal commas in a semicolon file", "a;b;c\n1,5;2;3\n4,25;6;7\n", "data.csv", ";"],
    ["semicolons in a comma file's text", "id,note\n1,a;b\n2,c;d\n3,e\n", "data.csv", ","],
    ["a tab file named .csv", "a\tb\n1\t2\n", "data.csv", "\t"],
    ["a pipe file", "a|b|c\n1|2|3\n", "data.csv", "|"],
    ["delimiters inside quotes do not count", '"a;b;c",d\n"1;2;3",4\n', "data.csv", ","],
    ["a quoted field with line breaks", 'a;b\n"x,\ny,z";2\n3;4\n', "data.csv", ";"],
    ["one column keeps the name's choice", "name\nAda\nBo\n", "data.tsv", "\t"],
    ["an empty file keeps the name's choice", "", "data.csv", ","],
    ["a tie keeps the name's choice", "a\tb;c\n1\t2;3\n", "data.tsv", "\t"],
    ["a tie between others keeps the comma", "a;b,c\n1;2,3\n", "data.csv", ","],
  ])("%s", (_name, text, name, delimiter) => {
    expect(sniffDelimiter(text, name)).toBe(delimiter);
  });
});
