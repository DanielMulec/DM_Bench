import type {
  CanUseTool,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import type { HostClient } from "@dm-bench/core/client";
import { Allow, AllowForSession, Deny, SessionItemId } from "@dm-bench/core/shapes";
import type { Permission, SessionId, SessionItem, ToolCall } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";

import type { AgentSdk } from "./host.ts";
import { readRecording, recordedMessages, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
import {
  connect,
  hostOn,
  startSession,
  throwawayDataFolder,
  wholeOf,
} from "./test-support/next-message.ts";
import { playUntilHeld } from "./test-support/followed-sessions.ts";
import type { Held } from "./test-support/followed-sessions.ts";

const allowedForSession = "permission-allowed-for-session";
const permissionAllowed = "permission-allowed";
const permissionDenied = "permission-denied";
const noStandingRule = "permission-no-standing-rule";
const backgroundSubagentAsking = "background-subagent-request";
const questionAnswered = "question-answered";

/** The Agent SDK, noting each answer the Harness Adapter gives Claude Code's asks, in order. */
const answersNoted = (sdk: AgentSdk, noted: Array<PermissionResult | null>): AgentSdk => ({
  ...sdk,
  query: (params) => {
    const { canUseTool } = params.options;
    if (canUseTool === undefined) {
      return sdk.query(params);
    }
    const noting: CanUseTool = async (tool, input, asked) => {
      const answer = await canUseTool(tool, input, asked);
      noted.push(answer);
      return answer;
    };
    return sdk.query({ ...params, options: { ...params.options, canUseTool: noting } });
  },
});

const playing = Effect.fnUntraced(function* (recording: string, playback: PlaybackOptions = {}) {
  const noted: Array<PermissionResult | null> = [];
  const played = replayRecording(recording, playback);
  const client = yield* connect(
    yield* hostOn(yield* throwawayDataFolder, answersNoted(played, noted)),
  );
  return { client, noted, played };
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

const requestsIn = (held: Held) =>
  held.items.filter((item) => item.content._tag === "HarnessRequest");

const openRequest = (held: Held) => requestsIn(held).find((item) => item.closing === null);

const turnsEnded = (count: number) => (held: Held) =>
  held.turns.length >= count && held.turns.slice(0, count).every((turn) => turn.end !== null);

const present = <A>(value: A | undefined): A =>
  value === undefined ? assert.fail("What the test reads is not there.") : value;

const permissionOf = (item: SessionItem | undefined): Permission | undefined =>
  item?.content._tag === "HarnessRequest" && item.content.request._tag === "Permission"
    ? item.content.request
    : undefined;

const callsOf = (held: Held, tool: string) =>
  held.items.flatMap(
    (item): ReadonlyArray<{ readonly item: SessionItem; readonly call: ToolCall }> =>
      item.content._tag === "ToolCall" && item.content.tool === tool
        ? [{ item, call: item.content }]
        : [],
  );

const refusalOf = (failure: unknown): string | undefined =>
  typeof failure === "object" && failure !== null && "reason" in failure
    ? String(failure.reason)
    : undefined;

/** Starts the Session and plays it up to its first open request, once the first message is sent. */
const waitingFor = Effect.fnUntraced(function* (client: HostClient, recording: string) {
  const sessionId = yield* startSession(client, recording);
  yield* send(client, sessionId, recordedMessages(recording)[0] ?? "");
  const held = yield* playUntilHeld(client, sessionId, (now) => openRequest(now) !== undefined);
  return { sessionId, request: present(openRequest(held)) };
});

const oneRuleFor = (toolName: string): Array<PermissionUpdate> => [
  { type: "addRules", rules: [{ toolName }], behavior: "allow", destination: "session" },
];

/** Each ask of the recording as if answered "Allow for this Session" where Claude Code proposed no rule. */
const answeredWithOneRule: PlaybackOptions = {
  edit: (lines) =>
    lines.map((line): Played =>
      "ask" in line
        ? { ...line, answer: { behavior: "allow", updatedPermissions: oneRuleFor(line.ask.tool) } }
        : line,
    ),
};

const sameQuestion = {
  question: "Which cup?",
  header: "Cup",
  options: [{ label: "A tall glass", description: "" }],
  multiSelect: false,
};

/** The question asked twice under one text: the adapter keys answers by a question's text. */
const withTheQuestionTwice: PlaybackOptions = {
  edit: (lines) =>
    lines.map((line): Played =>
      "ask" in line && line.ask.tool === "AskUserQuestion"
        ? {
            ...line,
            ask: { ...line.ask, input: { questions: [sameQuestion, sameQuestion] } },
            answer: null,
          }
        : line,
    ),
};

const ruleWithAnUnknownField = (toolName: string): PermissionUpdate =>
  Object.assign(
    {
      type: "addRules",
      rules: [{ toolName, ruleContent: "notes.txt" }],
      behavior: "allow",
      destination: "localSettings",
    } satisfies PermissionUpdate,
    { scope: "everywhere" },
  );

/** Each ask of the recording with a proposed rule that holds a field Claude Code's rules have not. */
const proposingARuleWithAnUnknownField: PlaybackOptions = {
  edit: (lines) =>
    lines.map((line): Played =>
      "ask" in line
        ? { ...line, ask: { ...line.ask, suggestions: [ruleWithAnUnknownField(line.ask.tool)] } }
        : line,
    ),
};

const recordedAsk = (recording: string) =>
  present(readRecording(recording).flatMap((entry) => ("ask" in entry ? [entry.ask] : []))[0]);

describe('"Allow for this Session" in the Claude Code Harness Adapter', () => {
  it.effect(
    "a permission with proposed rules, answered Allow for this Session: Claude Code is told to allow the call and gets the rules back, each for the session only; the Session Item records the answer, and the next Turn runs the same command on the same process without asking",
    () =>
      Effect.gen(function* () {
        const { client, noted, played } = yield* playing(allowedForSession);
        const { request, sessionId } = yield* waitingFor(client, allowedForSession);

        assert.isTrue(permissionOf(request)?.offersAllowForSession);
        yield* client.AnswerRequest({
          sessionId,
          itemId: request.id,
          answer: new AllowForSession({}),
        });
        yield* playUntilHeld(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, recordedMessages(allowedForSession)[1] ?? "");
        const held = yield* playUntilHeld(client, sessionId, turnsEnded(2));

        const asked = recordedAsk(allowedForSession);
        const proposed = present(asked.suggestions);
        assert.isAbove(proposed.length, 0);
        assert.isTrue(proposed.some((suggestion) => suggestion.destination !== "session"));
        assert.deepStrictEqual(noted, [
          {
            behavior: "allow",
            updatedInput: asked.input,
            updatedPermissions: proposed.map((suggestion): PermissionUpdate => ({
              ...suggestion,
              destination: "session",
            })),
            toolUseID: asked.toolUseID,
          },
        ]);
        const closed = held.items.find((item) => item.id === request.id);
        assert.strictEqual(closed?.closing, "completed");
        assert.deepStrictEqual(permissionOf(closed)?.answer, new AllowForSession({}));
        const [first, second] = [present(held.turns[0]), present(held.turns[1])];
        assert.deepStrictEqual(
          requestsIn(held).map((item) => item.turnId),
          [first.id],
        );
        const runs = callsOf(held, "Bash");
        assert.deepStrictEqual(
          runs.map(({ call, item }) => [item.turnId, item.closing, call.refused, call.asked]),
          [
            [first.id, "completed", false, "touch marker.txt"],
            [second.id, "completed", false, "touch marker.txt"],
          ],
        );
        assert.strictEqual(second.end?.reason, "completed");
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a permission with no proposed rules, answered Allow for this Session, gets one rule back that allows the tool for the session",
    () =>
      Effect.gen(function* () {
        const { client, noted } = yield* playing(permissionAllowed, answeredWithOneRule);
        const { request, sessionId } = yield* waitingFor(client, permissionAllowed);

        yield* client.AnswerRequest({
          sessionId,
          itemId: request.id,
          answer: new AllowForSession({}),
        });
        const held = yield* playUntilHeld(client, sessionId, turnsEnded(1));

        const asked = recordedAsk(permissionAllowed);
        assert.strictEqual(asked.suggestions, undefined);
        assert.deepStrictEqual(noted, [
          {
            behavior: "allow",
            updatedInput: asked.input,
            updatedPermissions: oneRuleFor("Write"),
            toolUseID: asked.toolUseID,
          },
        ]);
        const write = present(callsOf(held, "Write")[0]);
        assert.strictEqual(write.item.closing, "completed");
        assert.isFalse(write.call.refused);
        assert.deepStrictEqual(
          permissionOf(held.items.find((item) => item.id === request.id))?.answer,
          new AllowForSession({}),
        );
        assert.strictEqual(held.turns[0]?.end?.reason, "completed");
      }),
  );

  it.effect(
    "a permission for which Claude Code allows no standing rule does not offer the answer, and the Host refuses it there; Allow still runs the tool",
    () =>
      Effect.gen(function* () {
        const { client, noted } = yield* playing(noStandingRule);
        const { request, sessionId } = yield* waitingFor(client, noStandingRule);
        assert.isTrue(recordedAsk(noStandingRule).suppressAlwaysAllowRule);
        assert.isFalse(permissionOf(request)?.offersAllowForSession);

        const refused = yield* Effect.flip(
          client.AnswerRequest({ sessionId, itemId: request.id, answer: new AllowForSession({}) }),
        );
        const still = (yield* wholeOf(client, sessionId)).items.find(
          (item) => item.id === request.id,
        );
        yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Allow({}) });
        const held = yield* playUntilHeld(client, sessionId, turnsEnded(1));

        assert.strictEqual(refusalOf(refused), "answerNotOffered");
        assert.include(refused.message, "AllowForSession");
        assert.strictEqual(still?.closing, null);
        assert.deepStrictEqual(noted, [{ behavior: "allow" }]);
        assert.deepStrictEqual(
          permissionOf(held.items.find((item) => item.id === request.id))?.answer,
          new Allow({}),
        );
        const write = present(callsOf(held, "Write")[0]);
        assert.strictEqual(write.item.closing, "completed");
        assert.isFalse(write.call.refused);
      }),
  );

  it.effect(
    "a question Claude Code asks that cannot be shown as one is asked as a permission, which does not offer the answer, and the Host refuses it there",
    () =>
      Effect.gen(function* () {
        const { client } = yield* playing(questionAnswered, withTheQuestionTwice);
        const { request, sessionId } = yield* waitingFor(client, questionAnswered);
        assert.strictEqual(permissionOf(request)?.tool, "AskUserQuestion");
        assert.isFalse(permissionOf(request)?.offersAllowForSession);

        const refused = yield* Effect.flip(
          client.AnswerRequest({ sessionId, itemId: request.id, answer: new AllowForSession({}) }),
        );

        assert.strictEqual(refusalOf(refused), "answerNotOffered");
      }),
  );

  it.effect(
    "a permission whose proposed rule holds a field Claude Code's rules have not does not offer the answer, and the Host refuses it there; Allow and Deny still answer it",
    () =>
      Effect.gen(function* () {
        const allowing = yield* playing(permissionAllowed, proposingARuleWithAnUnknownField);
        const allowed = yield* waitingFor(allowing.client, permissionAllowed);
        assert.isFalse(permissionOf(allowed.request)?.offersAllowForSession);

        const refused = yield* Effect.flip(
          allowing.client.AnswerRequest({
            sessionId: allowed.sessionId,
            itemId: allowed.request.id,
            answer: new AllowForSession({}),
          }),
        );
        yield* allowing.client.AnswerRequest({
          sessionId: allowed.sessionId,
          itemId: allowed.request.id,
          answer: new Allow({}),
        });
        const allowedHeld = yield* playUntilHeld(allowing.client, allowed.sessionId, turnsEnded(1));
        const denying = yield* playing(permissionDenied, proposingARuleWithAnUnknownField);
        const denied = yield* waitingFor(denying.client, permissionDenied);
        assert.isFalse(permissionOf(denied.request)?.offersAllowForSession);
        yield* denying.client.AnswerRequest({
          sessionId: denied.sessionId,
          itemId: denied.request.id,
          answer: new Deny({ words: null }),
        });
        yield* playUntilHeld(denying.client, denied.sessionId, turnsEnded(1));

        assert.strictEqual(refusalOf(refused), "answerNotOffered");
        assert.deepStrictEqual(allowing.noted, [{ behavior: "allow" }]);
        assert.isFalse(present(callsOf(allowedHeld, "Write")[0]).call.refused);
        assert.deepStrictEqual(denying.noted, [
          { behavior: "deny", message: "The user pressed Deny, so this tool call did not run." },
        ]);
      }),
  );

  it.effect("Allow and Deny hand Claude Code no rule, as before", () =>
    Effect.gen(function* () {
      const allowing = yield* playing(permissionAllowed);
      const allowed = yield* waitingFor(allowing.client, permissionAllowed);
      yield* allowing.client.AnswerRequest({
        sessionId: allowed.sessionId,
        itemId: allowed.request.id,
        answer: new Allow({}),
      });
      yield* playUntilHeld(allowing.client, allowed.sessionId, turnsEnded(1));
      const denying = yield* playing(permissionDenied);
      const denied = yield* waitingFor(denying.client, permissionDenied);
      yield* denying.client.AnswerRequest({
        sessionId: denied.sessionId,
        itemId: denied.request.id,
        answer: new Deny({ words: null }),
      });
      yield* playUntilHeld(denying.client, denied.sessionId, turnsEnded(1));

      assert.deepStrictEqual(allowing.noted, [{ behavior: "allow" }]);
      assert.deepStrictEqual(denying.noted, [
        { behavior: "deny", message: "The user pressed Deny, so this tool call did not run." },
      ]);
    }),
  );

  it.effect(
    "a request of a subagent in the background, answered Allow for this Session while no Turn runs, takes it the same way",
    () =>
      Effect.gen(function* () {
        const { client, noted } = yield* playing(backgroundSubagentAsking, answeredWithOneRule);
        const { request, sessionId } = yield* waitingFor(client, backgroundSubagentAsking);
        const before = yield* wholeOf(client, sessionId);
        assert.isNotNull(request.subagent);
        assert.isTrue(before.turns.every((turn) => turn.end !== null));
        assert.isTrue(permissionOf(request)?.offersAllowForSession);

        yield* client.AnswerRequest({
          sessionId,
          itemId: request.id,
          answer: new AllowForSession({}),
        });
        const held = yield* playUntilHeld(client, sessionId, turnsEnded(2));

        const asked = recordedAsk(backgroundSubagentAsking);
        assert.deepStrictEqual(noted, [
          {
            behavior: "allow",
            updatedInput: asked.input,
            updatedPermissions: oneRuleFor("Write"),
            toolUseID: asked.toolUseID,
          },
        ]);
        const closed = held.items.find((item) => item.id === request.id);
        assert.strictEqual(closed?.closing, "completed");
        assert.deepStrictEqual(permissionOf(closed)?.answer, new AllowForSession({}));
        assert.strictEqual(held.turns[1]?.end?.reason, "completed");
      }),
  );
});
