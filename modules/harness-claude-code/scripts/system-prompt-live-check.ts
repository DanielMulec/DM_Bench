/**
 * The live check of Claude Code's system prompt (#116) against the real Claude Code with the user's
 * own settings: run by hand on a Mac where Claude Code is signed in, and in no hook and not in
 * `pnpm check`.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import {
  Console,
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { agentSdk, claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { cheapestModel, cheapPicks, tellWhatToRemove, watchPlans } from "./journey.ts";
import type { Check } from "./live-checks/check.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { awaitGone, claudeProcesses, described } from "./processes.ts";

const turnLimit = Duration.minutes(3);

class JourneyFailed extends Data.TaggedError("JourneyFailed")<{ readonly message: string }> {}

const sdkNamingNoPrompt: AgentSdk = {
  ...agentSdk,
  query: ({ options: { systemPrompt: _named, ...options }, prompt }) =>
    agentSdk.query({ options, prompt }),
};

// What Claude Code 2.1.358 writes into a conversation's file of each request it sends (#116).
const Line = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("api-request-shape"),
      shapeHash: Schema.String,
      shape: Schema.Struct({ system: Schema.Array(Schema.Struct({ text: Schema.String })) }),
    }),
    Schema.Struct({
      type: Schema.Literal("api-request"),
      querySource: Schema.String,
      shapeHash: Schema.String,
    }),
  ]),
);

const readLine = Schema.decodeUnknownOption(Line);

interface Request {
  readonly source: string;
  readonly system: ReadonlyArray<string>;
}

const requestsIn = (file: string): ReadonlyArray<Request> => {
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => Option.toArray(readLine(line)));
  const shapes = new Map(
    lines.flatMap((line) =>
      line.type === "api-request-shape"
        ? [[line.shapeHash, line.shape.system.map(({ text }) => text)] as const]
        : [],
    ),
  );
  return lines.flatMap((line) =>
    line.type === "api-request"
      ? [{ source: line.querySource, system: shapes.get(line.shapeHash) ?? [] }]
      : [],
  );
};

interface Seen {
  readonly what: string;
  /** The requests Claude Code sent in the Turn. */
  readonly requests: ReadonlyArray<Request>;
}

const conversationAfterATurn = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  text: string,
) {
  const received = yield* Stream.toQueue(client.OpenSession({ sessionId }), {
    capacity: "unbounded",
  });
  const updates: Array<SessionUpdate> = [];
  const turns = () => [...heldOf(updates).turns.values()];
  return yield* Effect.gen(function* () {
    updates.push(yield* Queue.take(received));
    const before = turns().length;
    yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
    while (!(turns().length > before && turns().every((turn) => turn.end !== null))) {
      updates.push(yield* Queue.take(received));
    }
    const last = turns().at(-1);
    const conversation = last?.conversation.conversationId;
    return last?.end?.reason === "completed" && typeof conversation === "string"
      ? conversation
      : yield* new JourneyFailed({ message: `The Turn "${text}" did not end as completed.` });
  }).pipe(
    Effect.timeoutOrElse({
      duration: turnLimit,
      orElse: () =>
        Effect.fail(
          new JourneyFailed({
            message: `The Turn "${text}" did not end within ${Duration.format(turnLimit)}.`,
          }),
        ),
    }),
  );
}, Effect.scoped);

const journey = Effect.fn("systemPromptJourney")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const onHost = <A, E, R>(sdk: AgentSdk, use: (client: HostClient) => Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* startHost({
          dataFolder,
          port: 0,
          access,
          modules: [claudeCodeAdapter({ sdk })],
        });
        return yield* use(yield* connectToHost({ url: host.url, access }));
      }),
    );
  const requestsRead = new Map<SessionId, number>();
  const turn = Effect.fnUntraced(function* (
    client: HostClient,
    sessionId: SessionId,
    what: string,
    text: string,
  ) {
    const conversation = yield* conversationAfterATurn(client, sessionId, text);
    const all = requestsIn(join(conversationsFolderOf(workingFolder), `${conversation}.jsonl`));
    const requests = all.slice(requestsRead.get(sessionId) ?? 0);
    requestsRead.set(sessionId, all.length);
    return { what, requests } satisfies Seen;
  });
  const sessionOn = Effect.fnUntraced(function* (client: HostClient) {
    const project = yield* client.ProjectForFolder({ folder: workingFolder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    yield* awaitStartUp(client, id);
    yield* client.ChangeSessionSettings({ sessionId: id, picks: cheapPicks });
    return id;
  });

  const { older, begun } = yield* onHost(sdkNamingNoPrompt, (client) =>
    Effect.gen(function* () {
      yield* client.ChangeBenchSettings({ projectTrust: false });
      const older = yield* sessionOn(client);
      const begun = yield* turn(client, older, "older, begun", "Reply with the single word one.");
      return { older, begun };
    }),
  );
  const now = yield* onHost(agentSdk, (client) =>
    Effect.gen(function* () {
      const resumed = yield* turn(
        client,
        older,
        "older, resumed with the preset",
        "Reply with the single word two.",
      );
      const newer = yield* sessionOn(client);
      const fresh = yield* turn(client, newer, "new, begun", "Reply with the single word one.");
      const compacting = yield* turn(client, older, "older, its /compact", "/compact");
      const compacted = yield* turn(
        client,
        older,
        "older, after its /compact",
        "Reply with the single word three.",
      );
      return { newer, resumed, fresh, compacting, compacted };
    }),
  );
  const later = yield* onHost(agentSdk, (client) =>
    Effect.gen(function* () {
      return {
        compactedResumed: yield* turn(
          client,
          older,
          "older, resumed after its /compact",
          "Reply with the single word four.",
        ),
        freshResumed: yield* turn(
          client,
          now.newer,
          "new, resumed",
          "Reply with the single word two.",
        ),
      };
    }),
  );
  const leftAfterStop = yield* awaitGone(claudeProcesses());
  return { begun, ...now, ...later, leftAfterStop };
}, Effect.provide(NodeFileSystem.layer));

const promptOf = ({ system }: Request): string => system.join("\n");

const onePromptOf = ({ requests }: Seen): string | undefined => {
  const [only, ...others] = new Set(requests.map(promptOf));
  return others.length === 0 ? only : undefined;
};

const sizesOf = ({ requests }: Seen): string =>
  requests
    .map((request) => {
      const hash = createHash("sha256").update(promptOf(request)).digest("hex").slice(0, 10);
      const sizes = request.system.map((text) => text.length).join(" + ");
      return `${request.source} ${hash} (${sizes} characters)`;
    })
    .join("; ") || "no request";

const checksOf = (seen: Effect.Success<ReturnType<typeof journey>>): ReadonlyArray<Check> => {
  const older = onePromptOf(seen.begun);
  const own = onePromptOf(seen.fresh);
  return [
    [
      "a new Session got another and longer prompt than a conversation begun without the preset",
      older !== undefined && own !== undefined && own.length > older.length,
    ],
    [
      "the older conversation, resumed with the preset, kept the prompt it was begun on",
      older !== undefined && onePromptOf(seen.resumed) === older,
    ],
    [
      "after its own /compact the older conversation went on with the new Session's prompt",
      own !== undefined && onePromptOf(seen.compacted) === own,
    ],
    [
      "the older conversation kept that prompt when it was resumed once more",
      own !== undefined && onePromptOf(seen.compactedResumed) === own,
    ],
    [
      "the new Session kept its prompt when it was resumed",
      own !== undefined && onePromptOf(seen.freshResumed) === own,
    ],
    ["no Claude Code process is left after the Host stopped", seen.leftAfterStop.length === 0],
  ];
};

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of Claude Code's system prompt on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const seen = yield* Effect.scoped(journey());
  const checks = yield* report(
    "The system prompt of each request, as Claude Code noted it in its conversation's file:",
    checksOf(seen),
  );
  for (const turn of [
    seen.begun,
    seen.resumed,
    seen.fresh,
    seen.compacting,
    seen.compacted,
    seen.compactedResumed,
    seen.freshResumed,
  ]) {
    yield* Console.log(`  ${turn.what}: ${sizesOf(turn)}`);
  }
  for (const left of seen.leftAfterStop) {
    yield* Console.log(`  Left: ${described(left)}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);
