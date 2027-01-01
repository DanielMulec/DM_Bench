import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync, Visitor } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

import { newShotNames } from "./shot-names.ts";

const shotNamesIn = (code: string): ReadonlyArray<string | undefined> => {
  const names: Array<string | undefined> = [];
  new Visitor({
    CallExpression: ({ arguments: [, name], callee }) => {
      if (callee.type === "Identifier" && callee.name === "shoot") {
        names.push(
          name?.type === "Literal" && typeof name.value === "string" ? name.value : undefined,
        );
      }
    },
  }).visit(parseSync("shots.ts", code, { preserveParens: false }).program);
  return names;
};

describe("the names of the shots", () => {
  it("are taken once each, and a second shot of one name is refused by that name", () => {
    const names = newShotNames();
    names.take("settings-page");
    names.take("settings-page-off");

    expect(() => names.take("settings-page")).toThrow('Two shots are named "settings-page"');
  });

  it("are words in lower case joined by hyphens, with no number in front", () => {
    for (const name of ["01-empty", "145", "Empty", "empty_state", "empty--state", "empty-", ""]) {
      expect(() => newShotNames().take(name), name).toThrow(`The shot "${name}" is not named by`);
    }
    expect(() => newShotNames().take("image-refused-21st")).not.toThrow();
  });

  it("are read from every call, however it is written, and only from a literal", () => {
    const code = `
      await shoot(opened, "empty");
      void shoot(
        await openWindow("a, b"),
        'sidebar-marks',
      );
      steps.map(() => shoot(opened, name));
      await shoot(opened, \`plan-\${name}\`);
      await shoot(opened);
      await (shoot)(opened, dynamicName);
      await shoot(opened, ("plan"));
      // await shoot(opened, "01-old");
    `;

    expect(shotNamesIn(code)).toEqual([
      "empty",
      "sidebar-marks",
      undefined,
      undefined,
      undefined,
      undefined,
      "plan",
    ]);
  });

  it("of `pnpm shots` stand literally in its calls, and are all different", () => {
    const inCalls = shotNamesIn(
      readFileSync(join(import.meta.dirname, "shots.browser.test.ts"), "utf8"),
    );
    const names = newShotNames();

    expect(inCalls.length).toBeGreaterThan(0);
    expect(inCalls).not.toContain(undefined);
    for (const name of inCalls) {
      names.take(name ?? "");
    }
  });
});
