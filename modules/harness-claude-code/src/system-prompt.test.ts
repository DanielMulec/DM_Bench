import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { AgentSdk } from "./host.ts";
import { recordedMessages, replayRecording } from "./recordings.ts";
import { systemPromptAppending } from "./system-prompt.ts";
import {
  connect,
  hostOn,
  playUntil,
  send,
  startSession,
  throwawayDataFolder,
  turnsEnded,
} from "./test-support/next-message.ts";

const secondTurn = "second-turn";
const [first = "", second = ""] = recordedMessages(secondTurn);

const claudeCodesOwn = { type: "preset", preset: "claude_code" } as const;

const notingPrompts = (played: AgentSdk) => {
  const chats: Array<{ readonly resumes: boolean; readonly systemPrompt: unknown }> = [];
  const titleCalls: Array<unknown> = [];
  const sdk: AgentSdk = {
    ...played,
    query: (params) => {
      const { resume, systemPrompt } = params.options;
      chats.push({ resumes: resume !== undefined, systemPrompt });
      return played.query(params);
    },
    queryOnce: (params) => {
      titleCalls.push(params.options.systemPrompt);
      return played.queryOnce(params);
    },
  };
  return { sdk, chats, titleCalls };
};

describe("the system prompt the Claude Code Harness Adapter starts Claude Code with", () => {
  it.effect(
    "is Claude Code's own for a chat, new or resumed, with nothing appended and neither its recording nor its dynamic parts switched off, while the title call gets its instruction alone",
    () =>
      Effect.gen(function* () {
        const noted = notingPrompts(replayRecording(secondTurn));
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, noted.sdk));
        const sessionId = yield* startSession(client, secondTurn);

        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* TestClock.adjust("35 minutes");
        yield* send(client, sessionId, second);
        yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(noted.chats, [
          { resumes: false, systemPrompt: claudeCodesOwn },
          { resumes: true, systemPrompt: claudeCodesOwn },
        ]);
        assert.isAbove(noted.titleCalls.length, 0);
        for (const instruction of noted.titleCalls) {
          assert.isString(instruction);
          assert.match(String(instruction), /^You name conversations\./u);
        }
      }),
  );

  it("holds the texts to append in their order, a blank line between them, and no `append` where there is none", () => {
    assert.deepStrictEqual(systemPromptAppending([]), claudeCodesOwn);
    assert.deepStrictEqual(systemPromptAppending(["One text."]), {
      ...claudeCodesOwn,
      append: "One text.",
    });
    assert.deepStrictEqual(systemPromptAppending(["One text.", "Another\ntext."]), {
      ...claudeCodesOwn,
      append: "One text.\n\nAnother\ntext.",
    });
  });
});
