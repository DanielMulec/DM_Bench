import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";

import { readRecording } from "./recordings.ts";
import { Translation } from "./translation.ts";

const delivered = (name: string): ReadonlyArray<SDKMessage> =>
  readRecording(name).flatMap((entry) => ("out" in entry ? [entry.out] : []));

const queriesOf = (name: string): ReadonlyArray<ReadonlyArray<SDKMessage>> =>
  readRecording(name).reduce<Array<Array<SDKMessage>>>((queries, entry) => {
    if ("query" in entry) {
      queries.push([]);
    } else if ("out" in entry) {
      queries.at(-1)?.push(entry.out);
    }
    return queries;
  }, []);

const resumedAt = (name: string): ReadonlyArray<string | null> =>
  readRecording(name).flatMap((entry) => ("query" in entry ? [entry.query.resumeSessionAt] : []));

const conversationOf = (messages: ReadonlyArray<SDKMessage>): string | undefined =>
  messages.flatMap((message) =>
    message.type === "system" && message.subtype === "init" ? [message.session_id] : [],
  )[0];

const translated = (
  messages: ReadonlyArray<SDKMessage>,
  messageId = "a-message",
  resumed = false,
) => {
  const translation = new Translation(messageId, resumed, [], () => 0);
  return messages.flatMap((message) => translation.read(message));
};

const tagsOf = (reports: ReadonlyArray<HarnessReport>) => reports.map(({ _tag }) => _tag);

const placesIn = (reports: ReadonlyArray<HarnessReport>) => ({
  named: reports.flatMap((report, at) =>
    report._tag === "ResumePositionMoved" ? [[report.conversationId, at] as const] : [],
  ),
  moved: reports.flatMap((report, at) =>
    report._tag === "ResumePositionMoved" ? [[report.position, at] as const] : [],
  ),
  ended: reports.flatMap((report, at) => (report._tag === "TurnEnded" ? [at] : [])),
});

const lastUuidOf = (messages: ReadonlyArray<SDKMessage>, type: "user" | "assistant") =>
  messages.findLast((message) => message.type === type && message.parent_tool_use_id === null)
    ?.uuid;

describe("the place a later Turn resumes Claude Code's conversation at", () => {
  it("settles at a completed result, at Claude Code's last message before it, which is where the recorded next Turn resumed, with the conversation", () => {
    const [first = [], second = []] = queriesOf("second-turn");

    const { ended, moved, named } = placesIn(translated(first));

    assert.deepStrictEqual(
      moved.map(([position]) => position),
      [resumedAt("second-turn")[1] ?? "-"],
    );
    assert.strictEqual(moved[0]?.[0], lastUuidOf(first, "assistant"));
    assert.deepStrictEqual(
      named.map(([conversation]) => conversation),
      [conversationOf(first) ?? "-"],
    );
    // Reported once the result came, just before the Turn's end.
    assert.strictEqual(moved[0]?.[1], (ended[0] ?? 0) - 1);
    assert.strictEqual(conversationOf(second), conversationOf(first));
  });

  it("is none yet as a new conversation begins: its id alone is told, once, before the message it begins with counts as taken, and nothing where the Turn resumes one", () => {
    const messages = delivered("plain-text-answer");
    const message = messages.find((each) => each.type === "user")?.uuid ?? "-";
    const beforeTheAnswer = messages.slice(
      0,
      messages.findIndex((each) => each.type === "assistant"),
    );

    const begun = translated(beforeTheAnswer, message);
    const resumed = translated(beforeTheAnswer, message, true);
    const whole = translated(messages, message);

    assert.deepStrictEqual(begun.slice(0, 2), [
      { _tag: "ConversationBegan", conversationId: conversationOf(messages) ?? "-" },
      { _tag: "MessageTaken", id: SessionItemId.make(message), rawId: message },
    ]);
    assert.notInclude(tagsOf(begun), "ResumePositionMoved");
    assert.include(tagsOf(resumed), "MessageTaken");
    assert.notInclude(tagsOf(resumed), "ConversationBegan");
    assert.lengthOf(
      whole.filter(({ _tag }) => _tag === "ConversationBegan"),
      1,
    );
    assert.deepStrictEqual(
      placesIn(whole).moved.map(([position]) => position),
      [lastUuidOf(messages, "assistant") ?? "-"],
    );
  });

  it("settles nothing while the answer streams, before Claude Code's result, also for a message it delivered whole", () => {
    const messages = delivered("plain-text-answer");
    const resultAt = messages.findIndex((message) => message.type === "result");
    const cut = messages.slice(0, resultAt);

    const reports = translated(cut);

    assert.isTrue(cut.some((message) => message.type === "assistant"));
    assert.deepStrictEqual(placesIn(reports), { named: [], moved: [], ended: [] });
  });

  it("settles nothing at a failure before Claude Code answered: the user's message it did not answer is no place to resume at", () => {
    for (const recording of ["failing-turn", "not-signed-in", "usage-limit"]) {
      const [messages = []] = queriesOf(recording).slice(-1);

      const { ended, moved, named } = placesIn(translated(messages));

      assert.lengthOf(ended, 1, recording);
      assert.deepStrictEqual([named, moved], [[], []], recording);
    }
  });

  it("settles at Claude Code's note that the user interrupted it, where the recorded next Turn resumed after the user's stop", () => {
    const [stopped = []] = queriesOf("stopped-turn");

    const { moved } = placesIn(translated(stopped));

    const note = stopped.findLast(
      (message) =>
        message.type === "user" &&
        JSON.stringify(message.message.content).includes("[Request interrupted by user]"),
    );
    assert.isDefined(note?.uuid);
    assert.deepStrictEqual(
      moved.map(([position]) => position),
      [note?.uuid ?? "-"],
    );
    assert.strictEqual(resumedAt("stopped-turn")[1], note?.uuid);
  });

  it("settles a failure after Claude Code did some work at the last of that work", () => {
    const messages = delivered("tool-calls").map((message): SDKMessage => {
      if (message.type !== "result" || message.subtype !== "success") {
        return message;
      }
      const { result: _result, is_error: _isError, ...rest } = message;
      return {
        ...rest,
        subtype: "error_during_execution" as const,
        is_error: true,
        errors: ["API Error: 500 Internal server error"],
      };
    });

    const { moved } = placesIn(translated(messages));

    assert.deepStrictEqual(
      moved.map(([position]) => position),
      [lastUuidOf(messages, "assistant") ?? "-"],
    );
  });

  it("settles again at each result of one Turn, as when Claude Code takes a message handed in after its first result", () => {
    const messages = delivered("message-at-finish");
    const results = messages.flatMap((message, at) => (message.type === "result" ? [at] : []));

    const { moved } = placesIn(translated(messages));

    assert.lengthOf(results, 2);
    assert.deepStrictEqual(
      moved.map(([position]) => position),
      results.map((at) => lastUuidOf(messages.slice(0, at), "assistant") ?? "-"),
    );
  });

  it("names a conversation Claude Code starts afresh in the same Turn, and settles only in it", () => {
    const [first = []] = queriesOf("second-turn");
    const other = first.map((message): SDKMessage => ({
      ...message,
      session_id: "11111111-2222-4333-8444-555555555555",
    }));
    const resultAt = first.findIndex((message) => message.type === "result");

    const { moved, named } = placesIn(translated([...first.slice(0, resultAt), ...other]));

    assert.deepStrictEqual(
      named.map(([conversation]) => conversation),
      ["11111111-2222-4333-8444-555555555555"],
    );
    assert.deepStrictEqual(
      moved.map(([position]) => position),
      [lastUuidOf(other, "assistant") ?? "-"],
    );
  });
});
