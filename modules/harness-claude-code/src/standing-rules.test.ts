import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";

import { rulesForTheSession, standingRulesOf } from "./standing-rules.ts";

const bashRule: PermissionUpdate = {
  type: "addRules",
  rules: [{ toolName: "Bash", ruleContent: "touch marker.txt" }],
  behavior: "allow",
  destination: "localSettings",
};

describe("the standing rules of an ask", () => {
  it("are the rules Claude Code proposed, or none where it proposed none", () => {
    assert.deepStrictEqual(standingRulesOf([bashRule], undefined), [bashRule]);
    assert.deepStrictEqual(standingRulesOf([bashRule], false), [bashRule]);
    assert.deepStrictEqual(standingRulesOf(undefined, undefined), []);
  });

  it("are none to offer where Claude Code allows no standing rule", () => {
    assert.isNull(standingRulesOf([bashRule], true));
    assert.isNull(standingRulesOf(undefined, true));
  });

  it("are none to offer, never a rule for the whole tool, where what Claude Code sent is not read as rules or as its flag, a field its rules have not among them", () => {
    assert.isNull(standingRulesOf([{ type: "grantEverything", destination: "session" }], false));
    assert.isNull(standingRulesOf([{ ...bashRule, destination: "everywhere" }], false));
    assert.isNull(standingRulesOf({ rules: [] }, false));
    assert.isNull(standingRulesOf([{ ...bashRule, scope: "everywhere" }], false));
    assert.isNull(
      standingRulesOf([{ ...bashRule, rules: [{ toolName: "Bash", anyContent: true }] }], false),
    );
    assert.isNull(standingRulesOf([bashRule], "no"));
    assert.isNull(standingRulesOf(undefined, 0));
  });

  it("are handed back each for the session only, or as one rule for the tool where there are none", () => {
    assert.deepStrictEqual(rulesForTheSession("Bash", [bashRule]), [
      { ...bashRule, destination: "session" },
    ]);
    assert.deepStrictEqual(rulesForTheSession("Write", []), [
      {
        type: "addRules",
        rules: [{ toolName: "Write" }],
        behavior: "allow",
        destination: "session",
      },
    ]);
  });
});
