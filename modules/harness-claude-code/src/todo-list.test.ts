/**
 * Claude Code's todo list behind the Host's connection: a real Host on a throwaway Data Folder,
 * with a recording of the real Claude Code, once in each of its two encodings of the list,
 * played where the Agent SDK would deliver its messages; and a `claude` of the test's own,
 * started by the real Agent SDK, for what the Harness Adapter hands Claude Code's environment.
 * Time passes on the test clock only, apart from the connection's own pings and time limits
 * and the test's own `claude`.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, SessionUpdate, TodoStatus } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { agentSdkSearching } from "./agent-sdk.ts";
import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, recordedSettings, replayRecording } from "./recordings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const singleTodos = "todo-list-tasks";
const wholeList = "todo-list-whole";
const folder = "/Users/someone/code/app";
const todoToolsSwitch = "CLAUDE_CODE_ENABLE_TODO_TOOLS";

const throwawayFolder = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [claudeCodeAdapter({ sdk })] });

// The connection's pings and its time limits run on real time, as they do in the Window, so
// that moving the test clock on does not time the connection out.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

/** A Client that follows a Session, and the updates it received so far. */
const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const takeWaiting = Effect.gen(function* () {
    updates.push(...(yield* Queue.clear(received)));
  });
  return { updates, takeWaiting };
});

type Follower = Effect.Success<ReturnType<typeof follow>>;

const endedTurns = (updates: ReadonlyArray<SessionUpdate>): number =>
  new Set(
    updates.flatMap((update) => update.turns.flatMap((turn) => (turn.end === null ? [] : turn.id))),
  ).size;

const playUntilTurnsEnded = Effect.fnUntraced(function* (follower: Follower, turns: number) {
  yield* follower.takeWaiting;
  while (endedTurns(follower.updates) < turns) {
    yield* TestClock.adjust("100 millis");
    yield* follower.takeWaiting;
  }
});

/** Each Session Item as it was saved last, in the order of the Session. */
const itemsOf = (updates: ReadonlyArray<SessionUpdate>): ReadonlyArray<SessionItem> =>
  [
    ...new Map(
      updates.flatMap((update) => update.items).map((item) => [item.id, item] as const),
    ).values(),
  ].toSorted((a, b) => a.position - b.position);

/** Each todo list saved, in its order, as the text and status of each of its todos. */
const listsOf = (items: ReadonlyArray<SessionItem>) =>
  items.flatMap((item) =>
    item.content._tag === "TodoList"
      ? [
          item.content.todos.map((todo): [string, string, TodoStatus] => [
            todo.id,
            todo.text,
            todo.status,
          ]),
        ]
      : [],
  );

const toolsCalled = (items: ReadonlyArray<SessionItem>) =>
  items.flatMap((item) => (item.content._tag === "ToolCall" ? [item.content.tool] : []));

const startSession = Effect.fnUntraced(function* (client: HostClient, recording: string) {
  const project = yield* client.ProjectForFolder({ folder });
  const { id } = yield* client.StartSession({ projectId: project.id });
  const { permissionMode, plan } = recordedSettings(recording);
  yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
  return id;
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

/** The recording's first Turn, played to its end in a new Session. */
const firstTurnOf = Effect.fnUntraced(function* (client: HostClient, recording: string) {
  const sessionId = yield* startSession(client, recording);
  const follower = yield* follow(client, sessionId);
  const [message = ""] = recordedMessages(recording);
  yield* send(client, sessionId, message);
  yield* playUntilTurnsEnded(follower, 1);
  return { sessionId, follower };
});

const subagentsCall = "toolu_of_the_agent_tool_call_that_started_a_subagent";

const madeTodoCalls = (message: SDKMessage): ReadonlyArray<string> =>
  message.type === "assistant"
    ? message.message.content.flatMap((block) =>
        block.type === "tool_use" && block.name === "TodoWrite" ? [block.id] : [],
      )
    : [];

const givesResultOf = (message: SDKMessage, calls: ReadonlySet<string>): boolean =>
  message.type === "user" &&
  typeof message.message.content !== "string" &&
  message.message.content.some(
    (block) => block.type === "tool_result" && calls.has(block.tool_use_id),
  );

/** The recording's messages, with its TodoWrite calls and their results as a subagent's. */
const todoCallsAsASubagents = () => {
  const todoCalls = new Set<string>();
  return (message: SDKMessage): SDKMessage => {
    const made = madeTodoCalls(message);
    made.forEach((call) => todoCalls.add(call));
    const asSubagents = made.length > 0 || givesResultOf(message, todoCalls);
    return asSubagents && (message.type === "assistant" || message.type === "user")
      ? { ...message, parent_tool_use_id: subagentsCall }
      : message;
  };
};

describe("Claude Code's todo list, with the Claude Code Harness Adapter", () => {
  it.effect(
    "with the tools that create and update one todo, each change is one Session Item holding the whole list, under the ids Claude Code gave in its results, and those tool calls are saved as the todo list and not as tool calls",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(
          yield* hostOn(
            yield* throwawayFolder("dm-bench-todo-data-"),
            replayRecording(singleTodos),
          ),
        );

        const { follower } = yield* firstTurnOf(client, singleTodos);

        const items = itemsOf(follower.updates);
        assert.deepStrictEqual(listsOf(items), [
          [["task 1", "Write a.txt", "open"]],
          [
            ["task 1", "Write a.txt", "open"],
            ["task 2", "Write b.txt", "open"],
          ],
          [
            ["task 1", "Write a.txt", "open"],
            ["task 2", "Write b.txt", "open"],
            ["task 3", "Write c.txt", "open"],
          ],
          [
            ["task 1", "Write a.txt", "inProgress"],
            ["task 2", "Write b.txt", "open"],
            ["task 3", "Write c.txt", "open"],
          ],
          [
            ["task 1", "Write a.txt", "done"],
            ["task 2", "Write b.txt", "open"],
            ["task 3", "Write c.txt", "open"],
          ],
          [
            ["task 1", "Write a.txt", "done"],
            ["task 2", "Write b.txt", "inProgress"],
            ["task 3", "Write c.txt", "open"],
          ],
        ]);
        assert.deepStrictEqual(toolsCalled(items), ["ToolSearch", "Write"]);
        for (const item of items.filter((each) => each.content._tag === "TodoList")) {
          assert.strictEqual(item.closing, "completed");
          assert.isNull(item.subagent);
        }
      }),
  );

  it.effect(
    "with the tool that writes the whole list, each change is one Session Item holding the whole list, each todo under its place in it, and those tool calls are saved as the todo list and not as tool calls",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(
          yield* hostOn(yield* throwawayFolder("dm-bench-todo-data-"), replayRecording(wholeList)),
        );

        const { follower } = yield* firstTurnOf(client, wholeList);

        const items = itemsOf(follower.updates);
        assert.deepStrictEqual(listsOf(items), [
          [
            ["place 0", "Write a.txt", "inProgress"],
            ["place 1", "Write b.txt", "open"],
            ["place 2", "Write c.txt", "open"],
          ],
          [
            ["place 0", "Write a.txt", "done"],
            ["place 1", "Write b.txt", "inProgress"],
            ["place 2", "Write c.txt", "open"],
          ],
          [
            ["place 0", "Write a.txt", "done"],
            ["place 1", "Write b.txt", "done"],
            ["place 2", "Write c.txt", "inProgress"],
          ],
          [
            ["place 0", "Write a.txt", "done"],
            ["place 1", "Write b.txt", "done"],
            ["place 2", "Write c.txt", "done"],
          ],
        ]);
        assert.deepStrictEqual(toolsCalled(items), ["ToolSearch", "Write", "Write", "Write"]);
      }),
  );

  it.effect(
    "the newest list is the Session's after a restart, and is handed to the next Turn, whose update of one todo gives the whole list, and from which a todo Claude Code deleted leaves",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayFolder("dm-bench-todo-data-");
        const [, next = ""] = recordedMessages(singleTodos);
        const sessionId = yield* Effect.scoped(
          Effect.map(
            Effect.flatMap(
              Effect.flatMap(hostOn(dataFolder, replayRecording(singleTodos)), connect),
              (client) => firstTurnOf(client, singleTodos),
            ),
            (played) => played.sessionId,
          ),
        );

        const client = yield* connect(yield* hostOn(dataFolder, replayRecording(singleTodos)));
        const follower = yield* follow(client, sessionId);
        yield* follower.takeWaiting;
        while (follower.updates.length === 0) {
          yield* TestClock.adjust("100 millis");
          yield* follower.takeWaiting;
        }
        const afterRestart = listsOf(itemsOf(follower.updates)).at(-1);
        yield* send(client, sessionId, next);
        yield* playUntilTurnsEnded(follower, 2);

        assert.deepStrictEqual(afterRestart, [
          ["task 1", "Write a.txt", "done"],
          ["task 2", "Write b.txt", "inProgress"],
          ["task 3", "Write c.txt", "open"],
        ]);
        const secondTurn = follower.updates.flatMap((update) => update.turns).at(-1)?.id;
        const itemsOfSecond = itemsOf(follower.updates).filter(
          (item) => item.turnId === secondTurn,
        );
        assert.deepStrictEqual(listsOf(itemsOfSecond), [
          [
            ["task 1", "Write a.txt", "done"],
            ["task 2", "Write b.txt", "inProgress"],
          ],
          [
            ["task 1", "Write a.txt", "done"],
            ["task 2", "Write b.txt", "done"],
          ],
        ]);
        assert.deepStrictEqual(toolsCalled(itemsOfSecond), ["Write"]);
      }),
  );

  it.effect(
    "a Turn stopped while it works through its list keeps the lists saved so far, and saves no todo tool call as a tool call",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(
          yield* hostOn(
            yield* throwawayFolder("dm-bench-todo-data-"),
            replayRecording(singleTodos),
          ),
        );
        const sessionId = yield* startSession(client, singleTodos);
        const follower = yield* follow(client, sessionId);
        const [message = ""] = recordedMessages(singleTodos);
        yield* send(client, sessionId, message);
        yield* follower.takeWaiting;
        while (listsOf(itemsOf(follower.updates)).length === 0) {
          yield* TestClock.adjust("100 millis");
          yield* follower.takeWaiting;
        }

        yield* client.StopTurn({ sessionId });
        yield* playUntilTurnsEnded(follower, 1);

        const items = itemsOf(follower.updates);
        const turn = follower.updates.flatMap((update) => update.turns).at(-1);
        assert.strictEqual(turn?.end?.reason, "interrupted");
        assert.isAbove(listsOf(items).length, 0);
        assert.isBelow(listsOf(items).length, 6);
        for (const item of items.filter((each) => each.content._tag === "TodoList")) {
          assert.strictEqual(item.closing, "completed");
        }
        assert.deepStrictEqual(toolsCalled(items), ["ToolSearch"]);
      }),
  );

  it.effect(
    "a subagent's list is not reported: its todo tool calls are saved as its tool calls",
    () =>
      Effect.gen(function* () {
        const recorded = replayRecording(wholeList);
        const asASubagents = todoCallsAsASubagents();
        const sdk: AgentSdk = {
          ...recorded,
          query: (params) =>
            Effect.map(recorded.query(params), (running) => ({
              ...running,
              messages: running.messages.pipe(Stream.map(asASubagents)),
            })),
        };
        const client = yield* connect(
          yield* hostOn(yield* throwawayFolder("dm-bench-todo-data-"), sdk),
        );

        const { follower } = yield* firstTurnOf(client, wholeList);

        const items = itemsOf(follower.updates);
        assert.deepStrictEqual(listsOf(items), []);
        const subagentsTools = items.flatMap((item) =>
          item.content._tag === "ToolCall" && item.subagent !== null ? [item.content.tool] : [],
        );
        assert.deepStrictEqual(subagentsTools, [
          "TodoWrite",
          "TodoWrite",
          "TodoWrite",
          "TodoWrite",
        ]);
      }),
  );
});

/** A `claude` of the test's own, which writes the value of the todo tools' switch and ends. */
const folderWithClaudeTellingItsSwitch = Effect.gen(function* () {
  const claudeFolder = yield* throwawayFolder("dm-bench-todo-claude-");
  const told = join(claudeFolder, "switch");
  writeFileSync(
    join(claudeFolder, "claude"),
    `#!/bin/sh\nprintf '%s' "\${${todoToolsSwitch}-unset}" > "${told}"\nexit 0\n`,
    { mode: 0o755 },
  );
  return { claudeFolder, told };
});

/** What Claude Code's process was given for the switch when the Host ran with `hostsOwn`. */
const switchClaudeCodeGets = (hostsOwn: string | undefined) =>
  Effect.scoped(
    Effect.gen(function* () {
      const before = process.env[todoToolsSwitch];
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (hostsOwn === undefined) {
            delete process.env[todoToolsSwitch];
          } else {
            process.env[todoToolsSwitch] = hostsOwn;
          }
        }),
        () =>
          Effect.sync(() => {
            if (before === undefined) {
              delete process.env[todoToolsSwitch];
            } else {
              process.env[todoToolsSwitch] = before;
            }
          }),
      );
      const { claudeFolder, told } = yield* folderWithClaudeTellingItsSwitch;
      const client = yield* connectToHost({
        url: (yield* hostOn(
          yield* throwawayFolder("dm-bench-todo-data-"),
          agentSdkSearching(() => claudeFolder),
        )).url,
        access,
      });
      const projectFolder = yield* throwawayFolder("dm-bench-todo-work-");
      const project = yield* client.ProjectForFolder({ folder: projectFolder });
      const { id } = yield* client.StartSession({ projectId: project.id });
      yield* send(client, id, "Reply with the single word ok.");
      yield* client.OpenSession({ sessionId: id }).pipe(
        Stream.filter((update) => update.turns.some((turn) => turn.end !== null)),
        Stream.runHead,
      );
      return readFileSync(told, "utf8");
    }),
  );

describe("Claude Code's environment, with the Claude Code Harness Adapter", () => {
  it.live(
    "the Harness Adapter switches no todo tools on: Claude Code gets no CLAUDE_CODE_ENABLE_TODO_TOOLS of DM Bench's, and the Host's own passes through untouched",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* switchClaudeCodeGets(undefined), "unset");
        assert.strictEqual(yield* switchClaudeCodeGets("1"), "1");
        assert.strictEqual(yield* switchClaudeCodeGets("0"), "0");
      }),
  );
});
