import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import { restrictedComments } from "./restricted-comments.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tooLong = /at most 3 lines/u;

const lines = (...written: ReadonlyArray<string>) => written.join("\n");

const jsDoc = (count: number, opener = "/**", closer = " */") =>
  lines(
    opener,
    ...Array.from({ length: count }, (_, index) => ` * Line ${index + 1} (#52).`),
    closer,
    "export const count = 1;",
  );

const lineRun = (count: number) =>
  lines(
    ...Array.from({ length: count }, (_, index) => `// Line ${index + 1} (#52).`),
    "export const count = 1;",
  );

new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } }).run(
  "restricted-comments",
  restrictedComments,
  {
    valid: [
      { name: "a one-line JSDoc", code: "/** Counts (#52). */\nexport const count = 1;\n" },
      { name: "a JSDoc of 3 lines between its opener and closer", code: jsDoc(3) },
      {
        name: "a JSDoc of 3 lines whose text starts on its opener",
        code: lines("/** Line 1 (#52).", " * Line 2.", " * Line 3.", " */", "export const n = 1;"),
      },
      { name: "a run of 3 cited `//` lines", code: lineRun(3) },
      {
        name: "a run of 2 cited `//` lines and a directive",
        code: lines(
          "export const stop = () => {",
          "  // Line 1 (#52).",
          "  // Line 2.",
          "  // oxlint-disable-next-line eslint/no-debugger -- the planted pause",
          "  debugger;",
          "};",
        ),
      },
      {
        name: "a JSDoc of 3 lines apart by carriage returns",
        code: jsDoc(3).replaceAll("\n", "\r\n"),
      },
      {
        name: "two runs of 3 `//` lines apart",
        code: lines(lineRun(3), "", lineRun(3).replace("count", "other")),
      },
    ],
    invalid: [
      {
        name: "a run of 3 cited `//` lines and a directive, which counts",
        code: lines(
          "export const stop = () => {",
          "  // Line 1 (#52).",
          "  // Line 2.",
          "  // Line 3.",
          "  // oxlint-disable-next-line eslint/no-debugger -- the planted pause",
          "  debugger;",
          "};",
        ),
        errors: [{ message: tooLong, line: 5 }],
      },
      {
        name: "a block of 4 lines that starts with a directive",
        code: lines(
          "/* oxlint-disable eslint/no-debugger -- the planted pause,",
          "   Line 2.",
          "   Line 3.",
          "   Line 4. */",
          "export const n = 1;",
        ),
        errors: [tooLong],
      },
      ...[
        ["a lone carriage return", "\r"],
        ["a line separator", "\u2028"],
        ["a paragraph separator", "\u2029"],
      ].map(([name, lineBreak = ""]) => ({
        name: `a JSDoc of 4 lines apart by ${name}`,
        code: jsDoc(4).replaceAll("\n", lineBreak),
        errors: [tooLong],
      })),
      {
        name: "a JSDoc of 4 lines between its opener and closer",
        code: jsDoc(4),
        errors: [tooLong],
      },
      {
        name: "a JSDoc of 3 lines and a blank one, 6 lines in all",
        code: lines(
          "/**",
          " * Line 1 (#52).",
          " *",
          " * Line 2.",
          " * Line 3.",
          " */",
          "export const n = 1;",
        ),
        errors: [tooLong],
      },
      {
        name: "a JSDoc of 4 lines whose text starts on its opener and ends on its closer",
        code: lines(
          "/** Line 1 (#52).",
          " * Line 2.",
          " * Line 3.",
          " * Line 4. */",
          "export const n = 1;",
        ),
        errors: [tooLong],
      },
      {
        name: "a block comment of 4 lines",
        code: lines(
          "/*",
          " Line 1 (#52).",
          " Line 2.",
          " Line 3.",
          " Line 4.",
          "*/",
          "export const n = 1;",
        ),
        errors: [tooLong],
      },
      {
        name: "a run of 4 cited `//` lines, reported once on its fourth",
        code: lineRun(4),
        errors: [{ message: tooLong, line: 4 }],
      },
      {
        name: "a run of 4 uncited `//` lines, reported on each line and once for its length",
        code: lines("// One.", "// Two.", "// Three.", "// Four.", "export const n = 1;"),
        errors: [
          { message: /Say it in code/u, line: 1 },
          { message: /Say it in code/u, line: 2 },
          { message: /Say it in code/u, line: 3 },
          { message: tooLong, line: 4 },
          { message: /Say it in code/u, line: 4 },
        ],
      },
    ],
  },
);
