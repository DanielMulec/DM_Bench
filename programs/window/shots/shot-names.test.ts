import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { newShotNames } from "./shot-names.ts";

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

  it("of `pnpm shots` stand literally in its calls, and are all different", () => {
    const code = readFileSync(join(import.meta.dirname, "shots.browser.test.ts"), "utf8");
    const calls = code.match(/\bawait shoot\(/gu) ?? [];
    const literal = [...code.matchAll(/\bawait shoot\([^"]*, "(?<name>[^"]*)"\);/gu)];
    const names = newShotNames();

    for (const { groups } of literal) {
      names.take(groups?.["name"] ?? "");
    }

    expect(literal.length).toBeGreaterThan(0);
    expect(literal).toHaveLength(calls.length);
  });
});
