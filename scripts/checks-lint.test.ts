import { harnessNames } from "@dm-bench/lint-rules/harness-names";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  childTimeoutMillis,
  copyWithLinkedPackages,
  plant,
  repo,
} from "./test-support/working-tree-copies.ts";

const title = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const lint = (copy: string) => {
  const run = spawnSync(
    join(repo, "node_modules/.bin/effect-tsgo"),
    ["vp", "lint", "--format=unix"],
    { cwd: copy, encoding: "utf8", timeout: childTimeoutMillis },
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

const reportsOn = (output: string, file: string) =>
  output
    .split("\n")
    .filter((line) => line.startsWith(`${file}:`))
    .join("\n");

const namingFile = (name: string) => `packages/core/src/${name}.tsx`;

const switchOffFile = (name: string) => `packages/core/src/switch-off-${name}.ts`;

const fnAtomFile = (name: string) => `packages/core/src/${name}.ts`;

const commentFile = (name: string) => `packages/core/src/comments-${name}.tsx`;

const rawControlFile = (name: string) => `modules/session-view/src/window/raw-${name}.tsx`;

const childFile = (name: string) => `scripts/child-${name}.test.ts`;

const childRun = (options: string) =>
  `import { execFileSync } from "node:child_process";\nexecFileSync("true", []${options});\n`;

const journeyFile = (name: string) => `programs/window/src/journeys/read-${name}.browser.test.ts`;

const componentTestFile = (name: string) => `packages/ui/src/read-${name}.browser.test.tsx`;

const titledFile = (name: string) => `packages/core/src/titled-${name}.test.ts`;

const pageReadBy = (check: string) =>
  [
    'import { expect, it } from "vite-plus/test";',
    'import { page } from "vite-plus/test/browser";',
    'it("reads", async () => {',
    '  const alert = page.getByRole("alert");',
    "  await expect.element(alert).toBeVisible();",
    `  ${check}`,
    "});",
    "",
  ].join("\n");

const groupOfTests = (titles: ReadonlyArray<string>) =>
  [
    'import { assert, describe, it } from "@effect/vitest";',
    'import { Effect } from "effect";',
    'describe("a group", () => {',
    ...titles.map(
      (name) => `  it.effect("${name}", () => Effect.sync(() => assert.isTrue(true)));`,
    ),
    "});",
    "",
  ].join("\n");

const effectFile = (name: string) => `modules/session-view/src/window/effect-${name}.tsx`;

const colourFile = (name: string) => `modules/session-view/src/window/colour-${name}.tsx`;

const libraryFile = (name: string) => `packages/ui/src/planted-${name}.tsx`;

const plantedCases = (fileOf: (name: string) => string, cases: Record<string, string>) =>
  Object.fromEntries(Object.entries(cases).map(([name, code]) => [fileOf(name), code]));

const expectRule = (
  output: string,
  rule: string,
  fileOf: (name: string) => string,
  cases: { readonly fails: object; readonly passes: object },
) => {
  for (const name of Object.keys(cases.fails)) {
    expect(reportsOn(output, fileOf(name)), name).toContain(rule);
  }
  for (const name of Object.keys(cases.passes)) {
    expect(reportsOn(output, fileOf(name)), name).not.toContain(rule);
  }
};

const numberedExports = (count: number) =>
  Array.from({ length: count }, (_, index) => `export const n${index} = ${index};`);

const lintPlanted = (files: Record<string, string>) => {
  const copy = copyWithLinkedPackages();
  plant(copy, files);
  return lint(copy);
};

describe("the lint", () => {
  it("fails a component that holds a text of its own, as a child or as an attribute", () => {
    const asChild = copyWithLinkedPackages();
    plant(asChild, {
      "packages/core/src/frame/own-text.tsx":
        'export const OwnText = () => <p className="text-sm">Pick a folder</p>;\n',
    });
    const asAttribute = copyWithLinkedPackages();
    plant(asAttribute, {
      "packages/core/src/frame/own-text.tsx":
        'export const OwnText = () => <main aria-label="Session" className="flex-1" />;\n',
    });

    const child = lint(asChild);
    const attribute = lint(asAttribute);

    expect(child.output).toContain("jsx-no-literals");
    expect(child.status).not.toBe(0);
    expect(attribute.output).toContain("no-own-text-attribute");
    expect(attribute.status).not.toBe(0);
  });

  it("fails a Harness's name in an identifier, a string, a text of the interface and an import path", () => {
    const [first = "", second = "", third = "", fourth = ""] = harnessNames;
    const escaped = Array.from(
      { length: first.length },
      (_, index) => `\\u${first.charCodeAt(index).toString(16).padStart(4, "0")}`,
    );
    const planted = {
      identifier: `export const ask${title(first)}Twice = 1;\n`,
      string: `export const label = "Working with ${title(second)} now";\n`,
      escapedTemplate: `export const label = \`Working with ${escaped.join("")}\`;\n`,
      expression: `export const Label = () => <p>{"${third.toUpperCase()}_RUN"}</p>;\n`,
      interfaceText: `// oxlint-disable-next-line react/jsx-no-literals\nexport const Label = () => <p>Working with ${title(first)}</p>;\n`,
      importPath: `export { Projects } from "@dm-bench/harness-${fourth}/host";\n`,
    };
    const { output, status } = lintPlanted(plantedCases(namingFile, planted));

    expectRule(output, "no-harness-name", namingFile, { fails: planted, passes: {} });
    expect(status).not.toBe(0);
  });

  it("lets a Harness Adapter's package, a registering list and a comment name a Harness", () => {
    const [name = ""] = harnessNames;
    const code = `// Drives ${name} (#38).\nexport const ${name}Adapter = "${name}";\n`;
    const copy = copyWithLinkedPackages();
    plant(copy, {
      [`modules/harness-${name}/src/host.ts`]: code,
      "programs/host/src/modules.ts": `${code}export const hostModules = [];\n`,
      "packages/core/src/commented.ts": `// A comment may name ${name} (#38).\nexport const commented = 1;\n`,
    });

    const { output, status } = lint(copy);

    expect(output).not.toContain("no-harness-name");
    expect(status, output).toBe(0);
  });

  it("fails a comment that switches off a lint rule without a reason, in each form, and passes it with one", () => {
    const rule = "eslint/no-debugger";
    const forms = {
      "next-line": (reason: string) => `// oxlint-disable-next-line ${rule}${reason}\n  debugger;`,
      "same-line": (reason: string) => `debugger; // oxlint-disable-line ${rule}${reason}`,
      "block-next-line": (reason: string) =>
        `/* oxlint-disable-next-line ${rule}${reason} */\n  debugger;`,
      "block-range": (reason: string) =>
        `/* oxlint-disable ${rule}${reason} */\n  debugger;\n  /* oxlint-enable ${rule} */`,
      "eslint-next-line": (reason: string) =>
        `// eslint-disable-next-line ${rule}${reason}\n  debugger;`,
      "eslint-same-line": (reason: string) => `debugger; // eslint-disable-line ${rule}${reason}`,
      "eslint-block-range": (reason: string) =>
        `/* eslint-disable ${rule}${reason} */\n  debugger;\n  /* eslint-enable ${rule} */`,
    };
    const planted = Object.fromEntries(
      Object.entries(forms).flatMap(([form, written]) => [
        [switchOffFile(form), `export const stop = () => {\n  ${written("")}\n};\n`],
        [
          switchOffFile(`${form}-reasoned`),
          `export const stop = () => {\n  ${written(" -- the planted pause on purpose")}\n};\n`,
        ],
      ]),
    );

    const { output } = lintPlanted(planted);

    for (const form of Object.keys(forms)) {
      expect(reportsOn(output, switchOffFile(form)), form).toContain("require-suppression-reason");
      expect(reportsOn(output, switchOffFile(`${form}-reasoned`)), form).toBe("");
    }
  });

  it("fails a switch-off comment of Effect's own, with and without a reason", () => {
    const comments = {
      "effect-next-line": "// @effect-diagnostics-next-line globalDate:off",
      "effect-next-line-reasoned":
        "// @effect-diagnostics-next-line globalDate:off -- the planted clock on purpose",
      "effect-file": "/* @effect-diagnostics globalDate:off */",
      "effect-file-reasoned": "/* @effect-diagnostics globalDate:off -- the planted clock */",
    };
    const mentions = {
      "effect-mentioned":
        "// Effect's @effect-diagnostics comments are written as lint switch-offs (#50).",
      "effect-other-word": "// @effect-diagnostics-example is no switch-off (#50).",
    };

    const { output } = lintPlanted(
      Object.fromEntries(
        Object.entries({ ...comments, ...mentions }).map(([name, comment]) => [
          switchOffFile(name),
          `${comment}\nexport const one = 1;\n`,
        ]),
      ),
    );

    for (const name of Object.keys(comments)) {
      expect(reportsOn(output, switchOffFile(name)), name).toContain("require-suppression-reason");
    }
    for (const name of Object.keys(mentions)) {
      expect(reportsOn(output, switchOffFile(name)), name).toBe("");
    }
  });

  it("finds no comment in this working tree that switches off the rule asking for a reason", () => {
    const found = spawnSync(
      "git",
      [
        "grep",
        "--untracked",
        "--line-number",
        "--extended-regexp",
        "(oxlint|eslint)-disable.*require-suppression-reason",
        "--",
        ".",
        ":!scripts/checks-lint.test.ts",
      ],
      { cwd: repo, encoding: "utf8", timeout: childTimeoutMillis },
    );

    expect(found.stdout).toBe("");
    expect(found.status, found.stderr).toBe(1);
  });

  it("fails a comment that switches off the type checker without a reason", () => {
    const comments = {
      "ts-expect-error": "// @ts-expect-error",
      "ts-expect-error-block": "/* @ts-expect-error */",
      "ts-ignore": "// @ts-ignore",
      "ts-nocheck": "// @ts-nocheck",
    };

    const output = lintPlanted(
      Object.fromEntries(
        Object.entries(comments).map(([name, comment]) => [
          switchOffFile(name),
          `${comment}\nexport const count: number = "one";\n`,
        ]),
      ),
    ).output;

    for (const name of Object.keys(comments)) {
      expect(reportsOn(output, switchOffFile(name)), name).toContain("ban-ts-comment");
    }
  });

  it("fails a test that waits on a real timer or sleeps on the live clock, in test files and their support files", () => {
    const planted = {
      "packages/core/src/waits-on-timer.test.ts": [
        'import { expect, it } from "vite-plus/test";',
        'it("waits", async () => {',
        "  await new Promise((resolve) => setTimeout(resolve, 100));",
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/waits-on-global-timer.test.ts": [
        'import { expect, it } from "vite-plus/test";',
        'it("waits", async () => {',
        "  await new Promise((resolve) => globalThis.setTimeout(resolve, 100));",
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/waits-on-timer-promise.test.ts": [
        'import { setTimeout as sleep } from "node:timers/promises";',
        'import { expect, it } from "vite-plus/test";',
        'it("waits", async () => {',
        "  await sleep(100);",
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/sleeps-live.test.ts": [
        'import { assert, it } from "@effect/vitest";',
        'import { Effect } from "effect";',
        'it.live("sleeps", () =>',
        "  Effect.gen(function* () {",
        '    yield* Effect.sleep("1 second");',
        "    assert.isTrue(true);",
        "  }),",
        ");",
      ],
      "packages/core/src/sleeps-run.test.ts": [
        'import { Effect } from "effect";',
        'import { expect, it } from "vite-plus/test";',
        'it("sleeps", async () => {',
        '  await Effect.runPromise(Effect.sleep("1 second"));',
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/sleeps-live-imported.test.ts": [
        'import { assert, live } from "@effect/vitest";',
        'import { Effect } from "effect";',
        'live("sleeps", () =>',
        "  Effect.gen(function* () {",
        '    yield* Effect.sleep("1 second");',
        "    assert.isTrue(true);",
        "  }),",
        ");",
      ],
      "packages/core/src/sleeps-run-later.test.ts": [
        'import { Effect } from "effect";',
        'import { expect, it } from "vite-plus/test";',
        'it("sleeps", async () => {',
        '  const pause = Effect.sleep("1 second");',
        "  await Effect.runPromise(pause);",
        "  expect(1).toBe(1);",
        "});",
      ],
      "programs/window/test-support/waits.ts": [
        "export const waitABit = () => new Promise((resolve) => setTimeout(resolve, 100));",
      ],
    };

    const { output } = lintPlanted(
      Object.fromEntries(
        Object.entries(planted).map(([file, lines]) => [file, `${lines.join("\n")}\n`]),
      ),
    );

    for (const file of Object.keys(planted)) {
      expect(reportsOn(output, file), file).toContain("no-real-time-wait-in-tests");
    }
  });

  it("passes a test that moves Effect's test clock and a journey that polls for a state of the page", () => {
    const planted = {
      "packages/core/src/moves-test-clock.test.ts": [
        'import { assert, it } from "@effect/vitest";',
        'import { Effect, Fiber } from "effect";',
        'import { TestClock } from "effect/testing";',
        'it.effect("sleeps on the test clock", () =>',
        "  Effect.gen(function* () {",
        '    const sleeping = yield* Effect.forkChild(Effect.sleep("1 second"));',
        '    yield* TestClock.adjust("1 second");',
        "    yield* Fiber.join(sleeping);",
        "    assert.isTrue(true);",
        "  }),",
        ");",
      ],
      "programs/window/src/polls.browser.test.ts": [
        'import { expect, it } from "vite-plus/test";',
        'it("polls for a state of the page", async () => {',
        '  await expect.poll(() => document.title).toBe("");',
        "});",
      ],
      "programs/window/test-support/cancels.ts": [
        'import { clearTimeout } from "node:timers";',
        "export const cancel = clearTimeout;",
      ],
    };

    const { output, status } = lintPlanted(
      Object.fromEntries(
        Object.entries(planted).map(([file, lines]) => [file, `${lines.join("\n")}\n`]),
      ),
    );

    for (const file of Object.keys(planted)) {
      expect(reportsOn(output, file), file).toBe("");
    }
    expect(status, output).toBe(0);
  });

  it("fails a plain expect on a page read in a browser test, and passes the ones that wait and a reasoned read", () => {
    const fails = {
      query: pageReadBy("expect(alert.query()).toBeNull();"),
      all: pageReadBy("expect(alert.all()).toHaveLength(1);"),
    };
    const passes = {
      element: pageReadBy("await expect.element(alert).not.toBeInTheDocument();"),
      poll: pageReadBy("await expect.poll(() => alert.query()).toBeNull();"),
      reasoned: pageReadBy(
        "// oxlint-disable-next-line dm-bench/no-unpolled-page-read -- the planted single read\n  expect(alert.query()).toBeNull();",
      ),
    };

    const { output } = lintPlanted({
      ...plantedCases(journeyFile, { ...fails, ...passes }),
      ...plantedCases(componentTestFile, { ...fails, ...passes }),
    });

    expectRule(output, "no-unpolled-page-read", journeyFile, { fails, passes });
    expectRule(output, "no-unpolled-page-read", componentTestFile, { fails, passes });
  });

  it("fails two tests of one group under one title, also those of @effect/vitest", () => {
    const fails = { alike: groupOfTests(["holds", "holds"]) };
    const passes = { apart: groupOfTests(["holds", "lets go"]) };

    const { output } = lintPlanted(plantedCases(titledFile, { ...fails, ...passes }));

    expectRule(output, "no-identical-title", titledFile, { fails, passes });
  });

  it("fails a function atom that does not say whether its calls may overlap, and passes one that does", () => {
    const declared = [
      "type Fn = (...args: ReadonlyArray<unknown>) => unknown;",
      "declare const runtime: { fn: Fn & (() => Fn) };",
      "declare const sessionRuntime: { fn: Fn };",
      "declare const Atom: { fn: Fn };",
      "declare const Effect: { fn: (name: string) => Fn };",
    ].join("\n");
    const fails = {
      "fn-runtime": "export const send = runtime.fn(() => 1);",
      "fn-named-runtime": "export const send = sessionRuntime.fn(() => 1);",
      "fn-atom": "export const send = Atom.fn(() => 1);",
      "fn-curried": "export const send = runtime.fn()(() => 1);",
      "fn-other-option": "export const send = runtime.fn(() => 1, { initialValue: 0 });",
    };
    const passes = {
      "fn-concurrent": "export const send = runtime.fn(() => 1, { concurrent: true });",
      "fn-not-concurrent": "export const send = Atom.fn(() => 1, { concurrent: false });",
      "fn-curried-concurrent": "export const send = runtime.fn()(() => 1, { concurrent: true });",
      "fn-effect": 'export const send = Effect.fn("send")(() => 1);',
    };
    const { output } = lintPlanted(
      Object.fromEntries(
        Object.entries({ ...fails, ...passes }).map(([name, code]) => [
          fnAtomFile(name),
          `${declared}\n${code}\n`,
        ]),
      ),
    );

    for (const name of Object.keys(fails)) {
      expect(reportsOn(output, fnAtomFile(name)), name).toContain("explicit-fn-concurrency");
    }
    for (const name of Object.keys(passes)) {
      expect(reportsOn(output, fnAtomFile(name)), name).not.toContain("explicit-fn-concurrency");
    }
  });

  it("fails a file of the product's code over 400 lines of code, and passes a test and blank or comment lines", () => {
    const files = {
      long: "packages/core/src/long.ts",
      longTest: "packages/core/src/long.test.ts",
      padded: "packages/core/src/padded.ts",
    };
    const padding = Array.from({ length: 150 }, () => "\n\n// Padding (#52).");

    const { output } = lintPlanted({
      [files.long]: `${numberedExports(401).join("\n")}\n`,
      [files.longTest]: `${numberedExports(401).join("\n")}\n`,
      [files.padded]: `${numberedExports(400).join("\n")}${padding.join("")}\n`,
    });

    expect(reportsOn(output, files.long)).toContain("max-lines");
    expect(reportsOn(output, files.longTest)).not.toContain("max-lines");
    expect(reportsOn(output, files.padded)).not.toContain("max-lines");
  });

  it("passes the lists that only grow at any length, and fails a file of logic beside them", () => {
    const lists = ["packages/core/src/texts.ts", "packages/core/src/database/migrations.ts"];
    const logic = "packages/core/src/session-records.ts";
    const long = `${numberedExports(401).join("\n")}\n`;

    const { output } = lintPlanted(
      Object.fromEntries([...lists, logic].map((file) => [file, long])),
    );

    for (const list of lists) {
      expect(reportsOn(output, list), list).not.toContain("max-lines");
    }
    expect(reportsOn(output, logic)).toContain("max-lines");
  });

  it("fails a test and a test's support file over 1500 lines of code, and passes blank and comment lines", () => {
    const files = {
      long: "packages/core/src/long.test.ts",
      longSupport: "packages/core/src/test-support/long.ts",
      padded: "packages/core/src/padded.test.ts",
    };

    const { output } = lintPlanted({
      [files.long]: `${numberedExports(1501).join("\n")}\n`,
      [files.longSupport]: `${numberedExports(1501).join("\n")}\n`,
      [files.padded]: `${numberedExports(1500).join("\n")}\n\n// Padding (#52).\n`,
    });

    expect(reportsOn(output, files.long)).toContain("max-lines");
    expect(reportsOn(output, files.longSupport)).toContain("max-lines");
    expect(reportsOn(output, files.padded)).not.toContain("max-lines");
  });

  it("fails a comment of the product's code, a test or a test's support file that code could say, and passes directives, citations and JSDoc on contracts", () => {
    const fails = {
      line: "// Counts up.\nexport const count = 1;\n",
      block: "/* Counts up. */\nexport const count = 1;\n",
      jsx: "export const Note = () => <p>{/* A note. */}</p>;\n",
      lineRun: "export const count = 1;\n// Counts up,\n// and down.\n",
      lookalikeDirective: "// @vite-ignored, as a note.\nexport const count = 1;\n",
      internalJsDoc:
        "export const one = 1;\n/** Counts. */\nconst count = one;\nexport const counted = count;\n",
      citedInternalJsDoc:
        "export const one = 1;\n/** Counts (#52). */\nconst count = one;\nexport const counted = count;\n",
      citedFirstDeclaration: "/** Counts (#52). */\nexport const count = 1;\n",
      jsDocInBody:
        "export const outer = () => {\n  /** Inside. */\n  const inner = 1;\n  return inner;\n};\n",
      jsDocInExpression: "export const value = Number(/** Why three. */ 3);\n",
      privateMember:
        "export class Counter {\n  /** Private. */\n  #count = 1;\n  read = () => this.#count;\n}\n",
      header: "/** The planted module. */\nconst count = 1;\nexport const counted = count;\n",
      reexportHeader:
        '/** The planted entry. */\nexport { count } from "./comments-exported.tsx";\n',
      exportedInternal: "/** Counts. */\nexport const count = 1;\n",
      internalType: "/** A counter. */\nexport interface Counter {\n  readonly count: number;\n}\n",
      longJsDoc: "/**\n * One (#52).\n * Two.\n * Three.\n * Four.\n */\nexport const count = 1;\n",
      longLineRun: "// One (#52).\n// Two.\n// Three.\n// Four.\nexport const count = 1;\n",
      localReference:
        "// As in Orca (#88, `references/orca/src/main.ts:3`).\nexport const count = 1;\n",
    };
    const passes = {
      directive:
        "export const stop = () => {\n  // oxlint-disable-next-line eslint/no-debugger -- the planted pause\n  debugger;\n};\n",
      reference: '/// <reference types="vite-plus/client" />\nexport const count = 1;\n',
      viteIgnore: 'export const load = () => import(/* @vite-ignore */ String("./count.ts"));\n',
      pure: "export const frozen = /* #__PURE__ */ Object.freeze({});\n",
      url: "// The Harness writes it first: https://example.com/notes\nexport const count = 1;\n",
      adr: "/* As ADRs 0003 and 0031 decide. */\nexport const count = 1;\n",
      issue: "// Found in #52.\nexport const count = 1;\n",
      citedLineRun: "export const count = 1;\n// Counts up,\n// as #52 found.\n",
      citedHeader:
        "/** The planted module (ADR 0031). */\n\nconst count = 1;\nexport const counted = count;\n",
      exportedMember:
        "export interface Counter {\n  /** How far. */\n  readonly count: number;\n}\n",
      typeMember:
        'interface Counter {\n  /** How far. */\n  readonly count: number;\n}\ntype Count = Counter["count"];\nexport const count: Count = 1;\n',
      publicMember: "export class Counter {\n  /** How far. */\n  readonly count = 1;\n}\n",
      serviceMember:
        "declare class Service<T> {\n  readonly shape: T;\n}\nexport class Counter extends Service<{\n  /** How far. */\n  readonly count: number;\n}> {}\n",
      schemaField:
        "declare const Struct: (fields: object) => object;\nexport const Count = Struct({\n  /** How far. */\n  count: 1,\n});\n",
      listEntry:
        'declare const make: (name: string) => object;\nexport const all = [\n  /** The first. */\n  make("first"),\n];\n',
    };
    const inEntries = {
      passes: { entry: "/** Counts. */\nexport const count = 1;\n" },
      fails: {
        entryWalk:
          "/** From `one` to `two`. */\nexport const count = (one: number, two: number) => two - one;\n",
      },
    };
    const entries = { ...inEntries.passes, ...inEntries.fails };
    const manifest = "packages/core/package.json";
    const exportingEntries = readFileSync(join(repo, manifest), "utf8").replace(
      '"exports": {',
      `"exports": {${Object.keys(entries)
        .map((name) => `"./${name}": "./src/comments-${name}.tsx",`)
        .join("")}`,
    );
    const inTest = "packages/core/src/comments.test.ts";
    const inTestSupport = "programs/window/test-support/comments.ts";

    const { output } = lintPlanted({
      ...plantedCases(commentFile, { ...fails, ...passes, ...entries }),
      [manifest]: exportingEntries,
      [inTest]: "// Counts up.\nexport const count = 1;\n",
      [inTestSupport]: "// Counts up.\nexport const count = 1;\n",
    });

    expectRule(output, "restricted-comments", commentFile, { fails, passes });
    expectRule(output, "restricted-comments", commentFile, inEntries);
    expect(reportsOn(output, inTest)).toContain("restricted-comments");
    expect(reportsOn(output, inTestSupport)).toContain("restricted-comments");
  });

  it("fails a raw select, checkbox or radio outside the shared interface library", () => {
    const fails = {
      select: "export const Raw = () => <select />;\n",
      checkbox: 'export const Raw = () => <input type="checkbox" />;\n',
      radio: 'export const Raw = () => <input type={"radio"} />;\n',
      capitals: 'export const Raw = () => <input type="CHECKBOX" />;\n',
      unknownType: "export const Raw = ({ kind }: { kind: string }) => <input type={kind} />;\n",
      spread: 'export const Raw = (props: object) => <input type="text" {...props} />;\n',
    };
    const passes = {
      text: 'export const Raw = () => <input type="text" />;\n',
      untyped: "export const Raw = () => <input />;\n",
      typedAfterSpread:
        'export const Raw = (props: object) => <input {...props} type="search" />;\n',
      textarea: "export const Raw = () => <textarea />;\n",
    };
    const inLibrary = {
      select: "export const Raw = () => <select />;\n",
      checkbox: 'export const Raw = () => <input type="checkbox" />;\n',
      radio: 'export const Raw = () => <input type="radio" />;\n',
    };

    const { output } = lintPlanted({
      ...plantedCases(rawControlFile, { ...fails, ...passes }),
      ...plantedCases(libraryFile, inLibrary),
    });

    expectRule(output, "no-raw-form-controls", rawControlFile, { fails, passes });
    expectRule(output, "no-raw-form-controls", libraryFile, { fails: {}, passes: inLibrary });
  });

  it("fails a synchronous child process without a timeout, in the product and in a test", () => {
    const fails = { none: childRun(""), noTimeout: childRun(', { encoding: "utf8" }') };
    const passes = { timeout: childRun(", { timeout: 1000 }") };

    const { output } = lintPlanted({
      ...plantedCases(childFile, { ...fails, ...passes }),
      "packages/core/src/child.ts": childRun(""),
    });

    expectRule(output, "require-sync-child-timeout", childFile, { fails, passes });
    expect(reportsOn(output, "packages/core/src/child.ts")).toContain("require-sync-child-timeout");
  });

  it("fails a React effect, by its name, under another name and through React's object, and passes a reasoned bridge", () => {
    const fails = {
      named:
        'import { useEffect } from "react";\nexport const useTick = () => useEffect(() => {}, []);\n',
      aliased:
        'import { useLayoutEffect as onDraw } from "react";\nexport const useTick = () => onDraw(() => {}, []);\n',
      namespace:
        'import * as React from "react";\nexport const useTick = () => React.useEffect(() => {}, []);\n',
      default:
        'import React from "react";\nexport const useTick = () => React.useInsertionEffect(() => {}, []);\n',
      stringKey:
        'import * as React from "react";\nexport const useTick = () => React["useEffect"](() => {}, []);\n',
      destructured:
        'import * as React from "react";\nconst { useEffect } = React;\nexport const useTick = () => useEffect(() => {}, []);\n',
    };
    const passes = {
      bridge:
        'import { useEffect } from "react";\nexport const useTick = () => {\n  // oxlint-disable-next-line dm-bench/no-use-effect -- the planted bridge\n  useEffect(() => {}, []);\n};\n',
      ownFunction:
        "const useEffect = (run: () => void) => run();\nexport const useTick = () => useEffect(() => {});\n",
      shadowed:
        'import * as React from "react";\nexport const tick = (React: { useEffect: () => void }) => React.useEffect();\nexport const version = React.version;\n',
    };

    const { output } = lintPlanted(plantedCases(effectFile, { ...fails, ...passes }));

    expectRule(output, "no-use-effect", effectFile, { fails, passes });
  });

  it("fails a palette or arbitrary colour in class names outside the shared interface library, and passes the tokens and other strings", () => {
    const fails = {
      palette: 'export const C = () => <p className="p-2 bg-red-500" />;\n',
      white: 'export const C = () => <p className="text-white" />;\n',
      named: 'export const C = () => <p className="bg-[red]" />;\n',
      arbitraryOpacity: 'export const C = () => <p className="bg-red-500/[0.4]" />;\n',
      property: 'export const C = () => <p className="[color:#fff]" />;\n',
      opacity: "export const rowClass = `border-zinc-200/50 p-2`;\n",
      hex: 'declare const cn: (...names: ReadonlyArray<string>) => string;\nexport const c = cn("p-2", "hover:bg-[#ffffff]");\n',
      oklch: 'export const styles = { buttonClassName: "dark:ring-[oklch(0.5_0.1_20)]" };\n',
    };
    const passes = {
      tokens: 'export const C = () => <p className="bg-background text-muted-foreground" />;\n',
      transition:
        'export const C = () => <p className="transition-[color,box-shadow] text-destructive/80 text-[13px]" />;\n',
      otherAttribute: 'export const C = () => <p data-testid="bg-red-500" />;\n',
      prose: 'export const example = "Example: bg-red-500";\n',
    };
    const inLibrary = {
      colour: 'export const c = cn("bg-black/30");\ndeclare function cn(name: string): string;\n',
    };

    const { output } = lintPlanted({
      ...plantedCases(colourFile, { ...fails, ...passes }),
      ...plantedCases(libraryFile, inLibrary),
    });

    expectRule(output, "token-colours-only", colourFile, { fails, passes });
    expectRule(output, "token-colours-only", libraryFile, { fails: {}, passes: inLibrary });
  });

  it("passes this working tree, and reads nothing of the scratch folder", () => {
    const { output, status } = lintPlanted({ ".scratch/trial.ts": "debugger;\n" });

    expect(status, output).toBe(0);
  });
});
