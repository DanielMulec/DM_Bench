import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import { noIdenticalTitle } from "./no-identical-title.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const sameTitle = /has the same title/u;

const twice = (tester: string) => ({
  name: `two of ${tester}`,
  code: `${tester}("holds", run);\n${tester}("holds", run);`,
  errors: [sameTitle],
});

new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } }).run(
  "no-identical-title",
  noIdenticalTitle,
  {
    valid: [
      {
        name: "titles that differ",
        code: 'it.effect("holds", run);\nit.effect("lets go", run);',
      },
      {
        name: "one title in two groups",
        code: 'describe("a", () => { it("holds", run); });\ndescribe("b", () => { it("holds", run); });',
      },
      {
        name: "one title in a group and in the group inside it",
        code: 'describe("a", () => { it("holds", run); describe("b", () => { it("holds", run); }); });',
      },
      {
        name: "one title in a group and outside it",
        code: 'it("holds", run);\ndescribe("a", () => { it("holds", run); });',
      },
      {
        name: "a template that takes in a value",
        code: "it(`holds ${first}`, run);\nit(`holds ${first}`, run);",
      },
      {
        name: "titles named by a variable",
        code: "it(title, run);\nit(title, run);",
      },
      {
        name: "calls of the same words that are no tests",
        code: 'pattern.test("holds");\npattern.test("holds");\nsend("holds");\nsend("holds");',
      },
      {
        name: "a member of it that starts no test",
        code: 'it.layer("holds");\nit.layer("holds");',
      },
      {
        name: "a member of it named by a variable",
        code: 'it[effect]("holds", run);\nit[effect]("holds", run);',
      },
    ],
    invalid: [
      ...[
        "it",
        "test",
        "it.effect",
        "it.live",
        "it.scoped",
        "it.scopedLive",
        "it.fails",
        "test.effect",
        "it.only",
        "it.skip",
        "it.effect.only",
        "it.effect.skip",
        "it.live.skip",
        "it.each([1, 2])",
        "it.effect.each([1, 2])",
        "it.live.each([1, 2])",
        "it.skipIf(slow)",
        'it["effect"]',
        "it[`effect`]",
        'it["effect"]["skip"]',
      ].map(twice),
      {
        name: "two testers in one group",
        code: 'describe("a", () => { it("holds", run); it.effect("holds", run); });',
        errors: [sameTitle],
      },
      {
        name: "a group of describe.each and of describe.runIf",
        code: 'describe.each([1])("a", () => { it("holds", run); it("holds", run); });\ndescribe.runIf(mac)("b", () => { it("holds", run); it("holds", run); });',
        errors: [sameTitle, sameTitle],
      },
      {
        name: "a string and a template of the same words",
        code: 'it("holds", run);\nit(`holds`, run);',
        errors: [sameTitle],
      },
      {
        name: "a table in a tagged template",
        code: 'it.each`a\n${1}`("holds", run);\nit("holds", run);',
        errors: [sameTitle],
      },
      {
        name: "each copy of three",
        code: 'it("holds", run);\nit("holds", run);\nit("holds", run);',
        errors: [sameTitle, sameTitle],
      },
    ],
  },
);
