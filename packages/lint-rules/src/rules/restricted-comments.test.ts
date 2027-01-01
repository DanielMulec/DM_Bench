import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { afterAll, describe, it } from "vite-plus/test";

import { restrictedComments } from "./restricted-comments.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tooLong = /at most 3 lines/u;

const localPath = /exists on one machine/u;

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

const packageFolder = mkdtempSync(join(tmpdir(), "dm-bench-restricted-comments-"));

afterAll(() => rmSync(packageFolder, { recursive: true, force: true }));

const packageFile = (path: string, content = "") => {
  const file = join(packageFolder, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};

packageFile(
  "package.json",
  JSON.stringify({
    exports: {
      "./entry": "./src/entry.ts",
      "./conditional": { types: "./src/types.ts", default: "./src/conditional.ts" },
    },
  }),
);
const entry = packageFile(
  "src/entry.ts",
  lines(
    'export { passed, inner as renamed } from "./named.ts";',
    'export type { Shape } from "./named.ts";',
    'export { default as Main } from "./main.ts";',
    'export * from "./whole.ts";',
    'export * as space from "./space.ts";',
    'export { default as Barrel, nested, reached, starred } from "./barrel.ts";',
    'export * from "./both.ts";',
    'export { default as Both } from "./both.ts";',
    'import { own } from "./imported.ts";',
    "export { own };",
    'export { current, renamed, default as Later } from "./exported-later.ts";',
  ),
);
const conditional = packageFile("src/conditional.ts");
const types = packageFile("src/types.ts");
const named = packageFile("src/named.ts");
const main = packageFile("src/main.ts");
const whole = packageFile("src/whole.ts", 'export * from "./wholly-passed.ts";');
const whollyPassed = packageFile("src/wholly-passed.ts");
const exportedLater = packageFile("src/exported-later.ts");
const space = packageFile("src/space.ts");
const imported = packageFile("src/imported.ts");
packageFile(
  "src/barrel.ts",
  lines(
    'export { reached, unreached } from "./deep.ts";',
    'export * as nested from "./nested.ts";',
    'export * from "./starred.ts";',
    "export default 1;",
  ),
);
const deep = packageFile("src/deep.ts");
const both = packageFile("src/both.ts");
const nested = packageFile("src/nested.ts");
const starred = packageFile("src/starred.ts");
const internal = packageFile("src/internal.ts");
const internalTest = packageFile("src/internal.test.ts");

const documented = (declaration: string) =>
  lines("export const first = 1;", "/** Counts. */", declaration);

const notPublic = /its package's `exports` reach/u;

const walks = /two or more of the declaration's own/u;

const onEntry = (jsDoc: string, declaration: string) => ({
  filename: entry,
  code: lines("export const first = 1;", jsDoc, declaration),
});

const onEntryUnlessNamed = <Case extends object>(cases: ReadonlyArray<Case>) =>
  cases.map((planted) => ({ filename: entry, ...planted }));

const walkedDeclarations = {
  "a function": "export function pair(one: number, two: number) { return one + two; }",
  "an arrow function": "export const pair = (one: number, two = 1) => one + two;",
  "a function expression": "export const pair = function (one: number, ...two: Array<number>) {};",
  "a function given to a call":
    "export const pair = memo((one: number, two: number) => one + two);",
  "a component's props": "export const Pair = ({ one, two: three = 2 }: Props) => null;",
  "an interface": "export interface Pair { readonly one: number; two(): void }",
  "a type": "export type Pair = { readonly one: number; readonly two: number };",
  "a type joined of two": "export type Pair = { one: number } & Readonly<{ two: number }>;",
  "a function type": "export type Pair = (one: number, two: number) => void;",
  "a class": "export class Pair { one = 1; two() {} }",
  "a class expression": "export const Pair = class { one = 1; two = 2; };",
  "a class with private fields": "export class Pair { #one = 1; private two = 2; }",
  "a class on an error": 'export class Pair extends TaggedError("Pair")<{ one: 1; two: 2 }> {}',
  "a service's shape": 'export class Pair extends Service<Pair, { one: 1; two: 2 }>()("Pair") {}',
  "a schema with a check": "export const Pair = Schema.Struct({ one: 1, two: 2 }).check(ordered);",
  "an object of constants": "export const pair = { one: 1, two: 2 } as const;",
  "a class on a schema":
    'export class Pair extends Schema.TaggedClass<Pair>()("Pair", { one: 1, two: 2 }) {}',
  "a class on a shape": "export class Pair extends Service<{ one: 1; two: 2 }> {}",
  "a schema": 'export const Pair = Struct({ one: Number, "two": Number });',
  "a default export": "export default function (one: number, two: number) {}",
};

new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } }).run(
  "restricted-comments",
  restrictedComments,
  {
    valid: onEntryUnlessNamed([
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
        name: "a URL with a folder named references",
        code: "// As https://example.com/references/notes says.\nexport const count = 1;\n",
      },
      {
        name: "code that names a folder references, and a comment that says the word",
        code: '// Three references (#88).\nexport const folder = "references/t3code";\n',
      },
      {
        name: "two runs of 3 `//` lines apart",
        code: lines(lineRun(3), "", lineRun(3).replace("count", "other")),
      },
      ...[
        ["an entry point", entry, "export const count = 1;"],
        ["a conditional entry point", conditional, "export const count = 1;"],
        ["an entry point's types", types, "export interface Count {}"],
        ["a file whose name an entry point passes on", named, "export const passed = 1;"],
        ["a file whose name an entry point renames", named, "export const inner = 1;"],
        ["a file whose type an entry point passes on", named, "export type Shape = string;"],
        ["a file whose default an entry point passes on", main, "export default 1;"],
        ["a file an entry point passes on whole", whole, "export function count() {}"],
        ["a file behind two stars", whollyPassed, "export const count = 1;"],
        ["a file passed on whole and by its default", both, "export const count = 1;"],
        ["a file passed on whole and by its default, on the default", both, "export default 1;"],
        ["a file an entry point passes on as one name, on its default", space, "export default 1;"],
        ["a file an entry point passes on as one name", space, "export class Count {}"],
        ["a file whose name an entry point imports and exports", imported, "export const own = 1;"],
        ["a file behind two barrels", deep, "export const reached = 1;"],
        ["a file the second barrel passes on as one name", nested, "export const count = 1;"],
        ["a file the second barrel passes on whole", starred, "export const starred = 1;"],
        ["a public file, on a type it keeps", named, "interface Kept {}"],
      ].map(([where = "", filename = "", declaration = ""]) => ({
        name: `an uncited JSDoc on a declaration of ${where}`,
        filename,
        code: documented(declaration),
      })),
      {
        name: "a JSDoc on one field of an internal type, exported or not",
        filename: internal,
        code: lines(
          "interface Kept {",
          "  /** How far. */",
          "  readonly count: number;",
          "}",
          "export const Shape = Struct({",
          "  /** How far. */",
          "  count: Number,",
          "});",
        ),
      },
      {
        name: "a JSDoc on one field of a test's type",
        filename: internalTest,
        code: lines("interface Kept {", "  /** How far. */", "  readonly count: number;", "}"),
      },
      {
        name: "a cited `//` line and a directive in an internal file",
        filename: internal,
        code: lines(
          "// Found in #52.",
          "export const stop = () => {",
          "  // oxlint-disable-next-line eslint/no-debugger -- the planted pause",
          "  debugger;",
          "};",
        ),
      },
      ...Object.entries(walkedDeclarations).flatMap(([name, declaration]) => [
        {
          name: `a JSDoc on ${name} that names none of its own names`,
          ...onEntry("/** Adds, and never overflows: see `Number`. */", declaration),
        },
        {
          name: `a JSDoc on ${name} that names one of them, twice`,
          ...onEntry("/** Starts at `one`, never below `one`. */", declaration),
        },
      ]),
      {
        name: "a JSDoc that names two parameters without backticks, and two names not its own",
        ...onEntry(
          "/** Takes one and two, as `three` and `four` do. */",
          "export const pair = (one: number, two: number) => one + two;",
        ),
      },
      {
        name: "a JSDoc on a field that names two fields beside it",
        filename: entry,
        code: lines(
          "export interface Pair {",
          "  readonly one: number;",
          "  readonly two: number;",
          "  /** `one` and `two`. */",
          "  readonly sum: number;",
          "}",
        ),
      },
      ...Object.entries({
        "a call that makes no shape": "export const pair = matches({ one: 1, two: 2 });",
        "a function given to another function": "export const all = list.map((one, two) => one);",
        "a class on a call that makes no shape":
          "export class Pair extends base({ one: 1, two: 2 }) {}",
        "a type that only holds the names inside": "export type All = Array<{ one: 1; two: 2 }>;",
      }).map(([name, declaration]) => ({
        name: `a JSDoc that names what stands inside ${name}`,
        ...onEntry("/** `one` and `two`. */", declaration),
      })),
      {
        name: "a JSDoc that names one field of a class with a private field of the same name",
        ...onEntry("/** Starts at `one`. */", "export class Pair { one = 1; #one = 2; }"),
      },
      {
        name: "a JSDoc that names one private field with and without its `#`",
        ...onEntry("/** `#one`, or `one`. */", "export class Pair { #one = 1; }"),
      },
      {
        name: "a JSDoc that names string keys without the `#` they start with",
        ...onEntry("/** `one` and `two`. */", 'export const pair = { "#one": 1, "#two": 2 };'),
      },
      {
        name: "a JSDoc on declarations that are exported after them, also renamed",
        filename: exportedLater,
        code: lines(
          "const first = 1;",
          "/** Returns the last settled value. */",
          "function current() {}",
          "/** Counts. */",
          "const inner = 1;",
          "/** Counts. */",
          "class Main {",
          "  /** How far. */",
          "  readonly count = 1;",
          "}",
          "export { current, inner as renamed };",
          "export default Main;",
        ),
      },
      {
        name: "a JSDoc on a destructured export, under the name it binds",
        filename: named,
        code: documented("export const { outer: passed, ...rest } = defaults;"),
      },
      ...Object.entries({
        "a blank line from the first declaration": "\n\nconst count = 1;",
        "a blank line and a comment":
          "\n\n// oxlint-disable-next-line eslint/no-var -- the planted one\nvar count = 1;",
        "the imports": '\nimport "./other.ts";',
        "a call": '\ndescribe("counts", () => {});',
      }).map(([name, rest]) => ({
        name: `a cited header of an internal file, over ${name}`,
        filename: internal,
        code: `/** The planted module (ADR 0031). */${rest}`,
      })),
    ]),
    invalid: onEntryUnlessNamed([
      ...[
        ["an internal file", internal, "export const count = 1;"],
        ["an internal file, on an interface", internal, "export interface Count {}"],
        ["an internal file, on a type it keeps", internal, "type Count = number;"],
        ["a test file", internalTest, "export const count = 1;"],
        ["an entry point, on a constant it keeps", entry, "const count = first;"],
        ["a file whose other names an entry point passes on", named, "export const count = 1;"],
        [
          "a file behind two barrels, on a name the outer one leaves out",
          deep,
          "export const unreached = 1;",
        ],
        [
          "a file passed on whole, on a name the outer barrel leaves out",
          starred,
          "export const other = 1;",
        ],
        [
          "a file whose other names are passed on, on a namespace",
          named,
          "export namespace Count {}",
        ],
        ["a file whose default alone is passed on", main, "export const count = 1;"],
        [
          "a file a barrel passes on whole beside a default of its own",
          starred,
          "export default 1;",
        ],
        ["a file passed on whole, on its default", whole, "export default 1;"],
        ["a file behind two stars, on its default", whollyPassed, "export default 1;"],
        [
          "a file whose name is passed on, on a property bound to another name",
          named,
          "export const { passed: other } = defaults;",
        ],
        [
          "a file whose name is passed on, on what it exports later under another",
          named,
          "const passed = 1; export { passed as other };",
        ],
      ].map(([where = "", filename = "", declaration = ""]) => ({
        name: `a JSDoc on a declaration of ${where}`,
        filename,
        code: documented(declaration),
        errors: [{ message: notPublic, line: 2 }],
      })),
      {
        name: "a JSDoc on a type inside a function's body of an entry point",
        filename: entry,
        code: lines(
          "export const count = () => {",
          "  /** Counts. */",
          "  type Count = number;",
          "  /** Counts. */",
          "  interface Counter {}",
          "};",
        ),
        errors: [
          { message: notPublic, line: 2 },
          { message: notPublic, line: 4 },
        ],
      },
      ...Object.entries({
        "a function": "\nexport const count = () => 1;",
        "a constant it keeps": "\nconst count = 1;",
        "a declaration under a directive":
          "\n// oxlint-disable-next-line eslint/no-var -- the planted one\nvar count = 1;",
        "a declaration under a comment that holds a blank line":
          "\n/* See #52.\n\n */\nexport const count = 1;",
      }).map(([name, rest]) => ({
        name: `a cited JSDoc on an internal file's first declaration, ${name}`,
        filename: internal,
        code: `/** Counts (#52). */${rest}`,
        errors: [notPublic],
      })),
      {
        name: "a JSDoc on a class that names two private fields with their `#`",
        ...onEntry("/** From `#one` to `#two`. */", "export class Pair { #one = 1; #two = 2; }"),
        errors: [walks],
      },
      {
        name: "a JSDoc that names a field and a private field of the same name",
        ...onEntry("/** From `one` to `#one`. */", "export class Pair { one = 1; #one = 2; }"),
        errors: [walks],
      },
      {
        name: "a JSDoc that names two string keys that start with `#`",
        ...onEntry("/** `#one` and `#two`. */", 'export const pair = { "#one": 1, "#two": 2 };'),
        errors: [walks],
      },
      {
        name: "a JSDoc on a declaration exported later that names two of its own names",
        filename: exportedLater,
        code: lines(
          "const first = 1;",
          "/** From `one` to `two`. */",
          "const renamed = (one: number, two: number) => one + two;",
          "export { renamed };",
        ),
        errors: [walks],
      },
      {
        name: "a cited JSDoc on an internal declaration",
        filename: internal,
        code: documented("export const count = 1;").replace("Counts.", "Counts (#52)."),
        errors: [notPublic],
      },
      {
        name: "a narrated step and a restating block in a test file",
        filename: internalTest,
        code: lines(
          'it("counts", () => {',
          "  // Count up.",
          "  count();",
          "  /* Count down. */",
          "  count();",
          "});",
        ),
        errors: [
          { message: /Say it in code/u, line: 2 },
          { message: /Say it in code/u, line: 4 },
        ],
      },
      ...Object.entries(walkedDeclarations).map(([name, declaration]) => ({
        name: `a JSDoc on ${name} that names two of its own names`,
        ...onEntry("/** From `one` to `two`. */", declaration),
        errors: [walks],
      })),
      {
        name: "a cited `//` line with a path into the clones, reported on its own line of the run",
        code: lines(
          "// As T3 Code does (#88,",
          "// `references/t3code/apps/server/src/server.ts:10-12`).",
          "export const count = 1;",
        ),
        errors: [{ message: localPath, line: 2 }],
      },
      {
        name: "a JSDoc on an export with a path into the clones, beside a URL",
        code: lines(
          "/**",
          " * As https://example.com/references/notes and `references/orca/src/main.ts:3` say.",
          " */",
          "export const count = 1;",
        ),
        errors: [localPath],
      },
      {
        name: "an uncited `//` line with an absolute path into them, reported for each",
        code: "// See /Users/someone/DM_Bench/references/snapshots/probe.\nexport const count = 1;\n",
        errors: [localPath, /Say it in code/u],
      },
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
    ]),
  },
);
