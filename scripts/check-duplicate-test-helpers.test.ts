import { describe, expect, it } from "vite-plus/test";

import { duplicateHelpers } from "./check-duplicate-test-helpers.ts";
import {
  copyWithLinkedPackages,
  plant,
  repo,
  runCheck,
} from "./test-support/working-tree-copies.ts";

const check = (folder: string) => runCheck(folder, "scripts/check-duplicate-test-helpers.ts");

const steps = "  const first = 1;\n  return first + 1;\n";

const returning = (value: string) =>
  `const two = () => {\n  const first = ${value};\n  return first;\n};\n`;

const placesOf = (first: string, second: string) =>
  duplicateHelpers([
    { file: "a.test.ts", code: first },
    { file: "b.test.ts", code: second },
  ]);

describe("the check for copied test helpers", () => {
  it("finds one body of four lines in two files, whatever the helper's name, form, types and whitespace", () => {
    const arrow = `const two = () => {\n${steps}};\n`;
    const others = {
      declaration: `function deux() {\n${steps}}\n`,
      exportedAsDefault: `export default function deux() {\n${steps}}\n`,
      exportedWithoutName: `export default function () {\n${steps}}\n`,
      exported: `export const zwei = (): number => {\n${steps}};\n`,
      expression: `const two = function () {\n${steps}};\n`,
      handedToACall: `const two = Effect.fnUntraced(function* () {\n${steps}});\n`,
      otherWhitespace: `const two = () => {\n\n    const first = 1;\n\n    return first\n + 1;\n};\n`,
      noWhitespace: `const two = () => {\n${steps.replace("first + 1", "first+1")}};\n`,
    };

    for (const [name, code] of Object.entries(others)) {
      expect(placesOf(arrow, code), name).toHaveLength(1);
    }
    expect(placesOf(`\n${arrow}`, others.declaration)).toEqual([
      ["a.test.ts:2 two", "b.test.ts:1 deux"],
    ]);
  });

  it("passes bodies whose strings differ in whitespace alone, or whose bigints differ, and finds equal ones", () => {
    expect(placesOf(returning('"a b"'), returning('"a  b"'))).toEqual([]);
    expect(placesOf(returning('"a b"'), returning('"a b"'))).toHaveLength(1);
    expect(placesOf(returning("1n"), returning("2n"))).toEqual([]);
    expect(placesOf(returning("1n"), returning("1n"))).toHaveLength(1);
  });

  it("finds a copied expression of four lines", () => {
    const helper = "const two = () => [\n  1,\n  2,\n];\n";

    expect(placesOf(helper, helper)).toHaveLength(1);
  });

  it("passes bodies that differ, shorter ones, one inside another function and two in one file", () => {
    const helper = `const two = () => {\n${steps}};\n`;
    const short = "const two = () => {\n  return 2;\n};\n";
    const nested = `const outer = () => {\n  const two = () => {\n${steps}};\n  return two;\n};\n`;

    expect(placesOf(helper, helper.replace("+ 1", "+ 2"))).toEqual([]);
    expect(placesOf(short, short)).toEqual([]);
    expect(placesOf(helper, nested)).toEqual([]);
    expect(placesOf(`${helper}export ${helper.replace("two", "three")}`, short)).toEqual([]);
  });

  it("fails a helper planted in a test and in a test's support file, and passes this working tree", () => {
    const copy = copyWithLinkedPackages();
    plant(copy, {
      "packages/core/src/planted.test.ts": `const two = () => {\n${steps}};\n`,
      "programs/window/test-support/planted.ts": `export const two = () => {\n${steps}};\n`,
    });

    const planted = check(copy);
    const own = check(repo);

    expect(planted.output).toContain("packages/core/src/planted.test.ts:1 two");
    expect(planted.output).toContain("programs/window/test-support/planted.ts:1 two");
    expect(planted.status).toBe(1);
    expect(own.status, own.output).toBe(0);
  });
});
