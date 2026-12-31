import { listSessions } from "@anthropic-ai/claude-agent-sdk";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Console, DateTime, Effect } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { smallModel } from "../../src/host.ts";
import type { Entry } from "../../src/recordings.ts";
import { claudeCodesOwnFolder } from "../claude-folder.ts";
import { cheapestModel } from "../journey.ts";
import { heldOf } from "../held.ts";
import { titlesOf } from "../journey-steps.ts";
import { claudeProcesses, isClaudeCodeItself, isSameProcess } from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";
import type { BetweenTurns, JourneyResult } from "../journey-types.ts";
import { textOf } from "./check.ts";
import type { Check } from "./check.ts";

export const titledTask =
  "Write a short story of about three hundred words about a cat who learns to bake bread.";
export const afterTheRename = "What was the story you wrote about? Reply in one short sentence.";

const renamedTo = "The baking cat, as named in DM Bench";

const conversationFilesInAnyProject = (conversationId: string): ReadonlyArray<string> => {
  const projects = claudeCodesOwnFolder("projects");
  const folders = existsSync(projects) ? readdirSync(projects) : [];
  return folders
    .map((folder) => join(projects, folder, `${conversationId}.jsonl`))
    .filter((file) => existsSync(file));
};

const listedName = (conversationId: string, folder: string) =>
  Effect.promise(() => listSessions({ dir: folder })).pipe(
    Effect.map((listed) => listed.find((info) => info.sessionId === conversationId)?.summary),
  );

const awaitListed = (conversationId: string, folder: string, name: string | undefined) => {
  let listed: string | undefined;
  return Effect.gen(function* () {
    listed = yield* listedName(conversationId, folder);
    while (listed !== name) {
      yield* Effect.sleep("500 millis");
      listed = yield* listedName(conversationId, folder);
    }
  }).pipe(
    Effect.timeoutOption("30 seconds"),
    Effect.map(() => listed),
  );
};

/**
 * What Claude Code listed the first Turn's conversation under, between the Session's first
 * Turn and its second: once the made title came, and after the rename; and the Claude Code
 * processes of this run that ran once it listed each.
 */
export interface ListedNames {
  made?: string | undefined;
  afterMade?: string | undefined;
  runningAfterMade?: ReadonlyArray<ProcessIdentity>;
  afterRename?: string | undefined;
  runningAfterRename?: ReadonlyArray<ProcessIdentity>;
}

const claudeCodeRunning = () => claudeProcesses().filter(isClaudeCodeItself);

/**
 * Between the first Turn and the second: finds the made title, and then the Session's rename,
 * where Claude Code lists its conversations.
 */
export const renamedBetween =
  (listed: ListedNames) =>
  ({ awaitTitle, client, conversationId, sessionId, workingFolder }: BetweenTurns) =>
    Effect.gen(function* () {
      listed.made = (yield* awaitTitle)[1];
      if (conversationId === null) {
        return;
      }
      listed.afterMade = yield* awaitListed(conversationId, workingFolder, listed.made);
      listed.runningAfterMade = claudeCodeRunning();
      if (
        listed.made === undefined ||
        listed.afterMade !== listed.made ||
        listed.runningAfterMade.length !== 1
      ) {
        return yield* Effect.logWarning(
          "The made title was not listed while Claude Code ran; the rename is left out.",
        );
      }
      yield* client.RenameSession({ sessionId, title: renamedTo });
      listed.afterRename = yield* awaitListed(conversationId, workingFolder, renamedTo);
      listed.runningAfterRename = claudeCodeRunning();
    }).pipe(Effect.catch((error) => Effect.logWarning("The rename was refused.", error)));

const titleCallsIn = (entries: ReadonlyArray<Entry>) => ({
  asked: entries.flatMap((entry) => ("titleCall" in entry ? [entry.titleCall] : [])),
  delivered: entries.flatMap((entry): ReadonlyArray<SDKMessage> =>
    "titleOut" in entry ? [entry.titleOut] : [],
  ),
});

const madeWhileRunning = (result: JourneyResult): boolean => {
  const [firstTurn] = heldOf(result.updates).turns.values();
  const end = firstTurn?.end;
  if (end === null || end === undefined) {
    return false;
  }
  const made = titlesOf(result.rowsTold)[1];
  const madeAt = result.rowsTold.findIndex((row) => row.title === made);
  const endAt = result.rowsTold.findIndex(
    (row) => DateTime.toEpochMillis(row.lastActivity) >= DateTime.toEpochMillis(end.at),
  );
  return madeAt !== -1 && (endAt === -1 || madeAt < endAt);
};

export const titleChecks = (
  result: JourneyResult,
  entries: ReadonlyArray<Entry>,
): ReadonlyArray<Check> => {
  const { asked, delivered } = titleCallsIn(entries);
  const [cutShort, made, renamed] = titlesOf(result.rowsTold);
  const results = delivered.flatMap((message) => (message.type === "result" ? [message] : []));
  const models = results.flatMap((message) => Object.keys(message.modelUsage));
  const conversations = [
    ...new Set(
      delivered.flatMap((message) =>
        "session_id" in message && typeof message.session_id === "string"
          ? [message.session_id]
          : [],
      ),
    ),
  ];
  return [
    [
      "one title call was made, for the first message alone, on the small Model, with no tools and nothing saved",
      asked.length === 1 &&
        asked.every(
          (call) =>
            call.prompt === titledTask &&
            call.model === smallModel &&
            call.tools?.length === 0 &&
            !call.persistSession,
        ),
    ],
    [
      "the list told the first message cut short, then a title Claude Code made in its place, then the new name",
      cutShort !== undefined &&
        made !== undefined &&
        made.trim().length > 0 &&
        made.length <= 200 &&
        renamed === renamedTo &&
        titlesOf(result.rowsTold).length === 3,
    ],
    [
      "the made title came while the first answer was still being written",
      madeWhileRunning(result),
    ],
    [
      `the title call ran on a ${cheapestModel} Model and no other kind`,
      models.length > 0 && models.every((model) => model.includes(cheapestModel)),
    ],
    [
      "Claude Code saved no conversation of the title call",
      conversations.length > 0 &&
        conversations.every((id) => conversationFilesInAnyProject(id).length === 0),
    ],
  ];
};

export const conversationNameChecks = (
  result: JourneyResult,
  entries: ReadonlyArray<Entry>,
  listed: ListedNames,
): ReadonlyArray<Check> => {
  const [cutShort, made] = titlesOf(result.rowsTold);
  const queries = entries.flatMap((entry) => ("query" in entry ? [entry.query] : []));
  const { items, turns } = heldOf(result.updates);
  const [first, second] = [...turns.values()];
  const conversation = first?.conversation.conversationId;
  const written = entries.flatMap((entry) => ("named" in entry ? [entry.named] : []));
  const handed = entries.flatMap((entry) => ("renamed" in entry ? [entry.renamed] : []));
  const [runningProcess, ...otherProcesses] = listed.runningAfterMade ?? [];
  const nextAnswer = [...items.values()]
    .flatMap((item) =>
      item.turnId === second?.id && item.content._tag === "AnswerText" ? [textOf(item)] : [],
    )
    .join("\n")
    .toLowerCase();
  return [
    [
      "the first Turn started its Harness Conversation with the first message cut short, and the second ran on the same Claude Code",
      queries.length === 1 && queries[0]?.resume === null && queries[0].title === cutShort,
    ],
    [
      "after the first Turn, with its Claude Code process still running, Claude Code lists the conversation under the made title",
      made !== undefined &&
        listed.made === made &&
        listed.afterMade === made &&
        runningProcess !== undefined &&
        otherProcesses.length === 0,
    ],
    [
      "after the rename in DM Bench, with that process still running, Claude Code lists the conversation under the new name",
      listed.afterRename === renamedTo &&
        runningProcess !== undefined &&
        (listed.runningAfterRename ?? []).some((each) => isSameProcess(each, runningProcess)),
    ],
    [
      "DM Bench handed each name once to the running query, the made title, then the new name, and wrote none into the conversation's file",
      JSON.stringify(handed) ===
        JSON.stringify([
          { conversation, name: made },
          { conversation, name: renamedTo },
        ]) && written.length === 0,
    ],
    [
      "the next message ran on the same Harness Conversation, ended as completed and was answered",
      typeof conversation === "string" &&
        second?.conversation.conversationId === conversation &&
        second.end?.reason === "completed" &&
        (nextAnswer.includes("cat") || nextAnswer.includes("bread")),
    ],
  ];
};

/** Logs what the title call cost in time and usage. */
export const titleCost = Effect.fnUntraced(function* (
  result: JourneyResult,
  entries: ReadonlyArray<Entry>,
) {
  yield* Console.log(`The title Claude Code made: ${JSON.stringify(titlesOf(result.rowsTold)[1])}`);
  for (const message of titleCallsIn(entries).delivered) {
    if (message.type === "result") {
      yield* Console.log(
        `The title call took ${message.duration_ms} ms (${message.duration_api_ms} ms of it at the API), cost ${message.total_cost_usd} USD, input ${message.usage.input_tokens} + cache write ${message.usage.cache_creation_input_tokens} + cache read ${message.usage.cache_read_input_tokens} tokens, output ${message.usage.output_tokens} tokens.`,
      );
    }
  }
});
