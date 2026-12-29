import type { PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";

import { entriesOf } from "./format.ts";
import { whyUnlikeRecorded } from "./unlike.ts";

const askOn = <Input extends object>(tool: string, input: Input) => ({
  tool,
  input,
  toolUseID: "toolu_a",
});

const recordingOf = (ask: object, answer: unknown) => JSON.stringify({ t: 1, ask, answer });

const sessionRule: PermissionUpdate = {
  type: "addRules",
  rules: [{ toolName: "Lookup" }],
  behavior: "allow",
  destination: "session",
};

const lookup = askOn("Lookup", { answers: 42 });

const allowedForSession: PermissionResult = {
  behavior: "allow",
  updatedInput: { answers: 42 },
  updatedPermissions: [sessionRule],
  toolUseID: "toolu_a",
};

const answered = (answers: unknown) => ({ behavior: "allow", updatedInput: { answers } });

describe("the answers a recording holds", () => {
  it("an ordinary tool's input, echoed back with its rules, is read and played as it was, an `answers` field in it too", () => {
    const [entry] = entriesOf(recordingOf(lookup, allowedForSession));

    assert.deepStrictEqual(entry, { t: 1, ask: lookup, answer: allowedForSession });
    assert.isUndefined(whyUnlikeRecorded("Lookup", allowedForSession, allowedForSession));
  });

  it("a question's answers are read only as texts, and played against those given", () => {
    const question = askOn("AskUserQuestion", { questions: [] });

    assert.lengthOf(entriesOf(recordingOf(question, answered({ "Which cup?": "Tall" }))), 1);
    assert.throws(() => entriesOf(recordingOf(question, answered(42))), /no answer/u);
    assert.include(
      whyUnlikeRecorded(
        "AskUserQuestion",
        { behavior: "allow", updatedInput: { answers: { "Which cup?": "Tall" } } },
        { behavior: "allow", updatedInput: { answers: { "Which cup?": "Short" } } },
      ),
      "answers",
    );
  });

  it("an allow whose tool call id is no text or whose input is no record is no answer of the Harness Adapter's", () => {
    for (const answer of [
      { ...allowedForSession, toolUseID: 7 },
      { ...allowedForSession, updatedInput: "touch marker.txt" },
      { ...allowedForSession, updatedInput: null },
    ]) {
      assert.throws(() => entriesOf(recordingOf(lookup, answer)), /no answer/u);
    }
  });

  it("a rule with a field Claude Code's rules have not is refused whole, as a proposed or as a handed back one", () => {
    const widened = { ...sessionRule, rules: [{ toolName: "Lookup", anyContent: true }] };

    assert.throws(
      () => entriesOf(recordingOf({ ...lookup, suggestions: [widened] }, null)),
      /no permission updates/u,
    );
    assert.throws(
      () => entriesOf(recordingOf(lookup, { ...allowedForSession, updatedPermissions: [widened] })),
      /no answer/u,
    );
  });
});
