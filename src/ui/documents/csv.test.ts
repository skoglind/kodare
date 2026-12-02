import { describe, expect, it } from "vitest";
import { relativeCost } from "../../test/timing";
import { delimiterOf, parseCsv, sniffDelimiter } from "./csv";

describe("parseCsv (RFC 4180, AC-M3-24)", () => {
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
    // Trailing blank lines are not more records (F-T-M3-10-06).
    expect(parseCsv("a\nb\n\n\r\n", ",", 2).truncated).toBe(false);
    expect(parseCsv("a\nb", ",", 2).truncated).toBe(false);
    expect(parseCsv("a\nb\nc", ",", 2).truncated).toBe(true);
  });

  // F-M3-T-11. The 200 ms budget itself is csv.perf.test.ts (`npm run test:perf`); the gate compares with parsing
  // just the rows that are kept, which holds on a busy machine (T-INV-70, STAB-05).
  it("is fast on a large file because it stops at the cap", { timeout: 60_000 }, () => {
    const text = "a,b,c,d\n".repeat(500_000); // 4 MB
    expect(parseCsv(text).rows).toHaveLength(5001); // the header and 5 000 rows
    const kept = "a,b,c,d\n".repeat(5001);
    // Reading on to the end would cost about 100 times as much.
    expect(
      relativeCost(
        () => parseCsv(text),
        () => parseCsv(kept),
      ),
    ).toBeLessThan(5);
  });

  it("keeps at most the column cap per record (F-T-M3-10-03)", () => {
    const wide = Array.from({ length: 20_000 }, (_, i) => `c${i}`).join(",");
    const t = parseCsv(`${wide}\na,b\n`, ",", 10, 200);
    expect(t.rows.map((r) => r.length)).toEqual([200, 2]);
    expect(t.widerThanShown).toBe(true);
    expect(parseCsv("a,b", ",", 10, 2).widerThanShown).toBe(false);
  });

  it("records where each record starts (the table's scroll position)", () => {
    expect(parseCsv('h,i\r\n\n"x\ny",1\nlast').starts).toEqual([0, 6, 14]);
  });

  it("TSV uses tabs", () => {
    expect(delimiterOf("data.tsv")).toBe("\t");
    expect(delimiterOf("data.CSV")).toBe(",");
    expect(parseCsv('a\t"b\tc"\n', "\t").rows).toEqual([["a", "b\tc"]]);
  });
});

describe("sniffDelimiter (T-INV-67, DOC-22)", () => {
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

  it("looks at the start of a large file only, and not at a record cut short", () => {
    const text = "a;b;c\n" + "1;2;3\n".repeat(200_000);
    expect(sniffDelimiter(text, "big.csv")).toBe(";");
    // The sample ends inside a quoted field full of semicolons: the cut record is left out.
    const tricky = "a,b\n1,2\n" + `"${"x;\n".repeat(40_000)}",1\n`;
    expect(sniffDelimiter(tricky, "t.csv")).toBe(",");
  });
});
