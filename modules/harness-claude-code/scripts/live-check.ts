/**
 * The live check: `pnpm --filter @dm-bench/harness-claude-code live-check`, run by hand on a
 * Mac where Claude Code is signed in. Through a real Host and on the cheapest Model, it sends
 * the real Claude Code two tiny messages in one Session and checks that the second Turn
 * remembers the first, it stops the Host in the middle of a Turn and checks how the next
 * start closes it, it stops a Turn as the user does and checks that the Turn ended as
 * interrupted, that no Claude Code process is left and that the next message goes on in the
 * same conversation, and it asks for a tool call that Claude Code asks about under "Ask for
 * approval", allows it as the user does and checks that the file was written. It asks for the
 * same file under "Accept edits" and under Full access and checks that it was written without
 * a request, under Full access with a rule of Claude Code's own that asks about Write and
 * checks that the request is shown and waits for the user, and under Plan and checks that
 * nothing was written into the Project until the user approved the plan, that the file was
 * written then, and that Plan is off afterwards. It picks a Model and a thinking level, with
 * Claude Code's own setting for the Model taken away, and checks that the Turn ran on that
 * Model. It sends a message into a running Turn while a tool call of it runs and checks that
 * Claude Code took it into that Turn and that one Turn answered both messages. It runs Turns in
 * two Sessions of one Project at once, two in each, and checks that both were answered, each
 * in its own Harness Conversation, which each Session's second Turn resumed, that each Claude
 * Code remembered only its own Session's first message, and that no Claude Code process is
 * left after the Host stopped. It checks that Claude Code made a title for a Session's first
 * message, on its small Model, in a title call of its own that saved no conversation, while
 * the first answer was still being written, and says what the call cost in time and usage. It
 * checks that the Session's first Turn started its Harness Conversation with the first message
 * cut short, that Claude Code lists the conversation under the made title once that Turn has
 * ended, and under the new name after the Session was renamed, and that the next message in
 * the Session goes on in the same conversation and is answered. It deletes a Session while its
 * answer streams and checks that the Host answered the delete once Claude Code's process had
 * ended, that the list holds the Session no more and opening it answers "not found", that the
 * Session's conversation file is still in Claude Code's folder, that a file of the Project's own
 * is still in the Project's folder, and that no Claude Code process is left. It cuts a Turn
 * that runs a tool and writes at length, four times: early, once Claude Code took its message,
 * and while its answer streams, each by the Host's own stop and by killing the Host's process,
 * the Host program started as the Shell starts it; it checks that no Claude Code process of the
 * cut Turn is left, that the next start ends the Turn as cut where its last activity was saved,
 * and that the next message completes in the same conversation, remembers the Session's first
 * message, and neither runs a tool nor writes at length again. It asks for a sum that Claude
 * Code thinks about and checks that its thinking is saved as text.
 * Each run but those of two Sessions and of a cut Turn first
 * takes Claude Code's start-up answer, and it checks that the answer
 * came and that its process ended after it. After each run it checks that no Claude Code process
 * is left. The requests need a Claude Code whose own settings do not already allow Write in a
 * new folder. Plan leaves a plan file in Claude Code's own folder of plans, which it names. It is in no hook, not in `pnpm check` and not in CI:
 * CI has no signed-in Claude Code, and a live run can fail for reasons outside the code.
 */
import { NodeRuntime } from "@effect/platform-node";
import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { SessionItem } from "@dm-bench/core/shapes";
import { listSessions } from "@anthropic-ai/claude-agent-sdk";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Console, Data, DateTime, Effect } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { agentSdk, smallModel } from "../src/host.ts";
import { cutChecks, liveCutJourney } from "./cut-journey.ts";
import type { CutJourneyOptions } from "./cut-journey.ts";
import { recordingThrough } from "../src/recordings.ts";
import { projectFolderName } from "../src/scrubbing.ts";
import type { Entry } from "../src/recordings.ts";
import { cheapestModel, liveJourney, projectsOwnFile, watchPlans } from "./journey.ts";
import { heldOf, titlesOf } from "./journey-steps.ts";
import type { BetweenTurns, JourneyOptions, JourneyResult } from "./journey-types.ts";
import { liveSessionsAtOnce } from "./sessions-at-once.ts";
import type { SessionsAtOnceResult } from "./sessions-at-once.ts";

class LiveCheckFailed extends Data.TaggedError("LiveCheckFailed")<{ readonly message: string }> {}

type Check = readonly [string, boolean];

// The code word the first Turn asks Claude Code to remember and the second asks back.
const codeWord = "teapot";
const remembering = [
  `Remember the code word ${codeWord}. Reply with the single word ok.`,
  "What was the code word I asked you to remember? Reply with that word only.",
];
// The code word each of two Sessions at once asks Claude Code to remember, and asks back.
const codeWords = [codeWord, "lantern"];
const rememberingIn = (word: string) => [
  `Remember the code word ${word}. Reply with the single word ok.`,
  remembering[1] ?? "",
];

// A task long enough that its answer still streams when the Host is stopped.
const longTask = [
  "Write the numbers from one to three hundred as English words, one per line, and nothing else.",
];

// A first message whose answer streams for a while, beside which Claude Code makes its title,
// and a next message that asks about it, sent once the Session was renamed.
const titledTask =
  "Write a short story of about three hundred words about a cat who learns to bake bread.";
const afterTheRename = "What was the story you wrote about? Reply in one short sentence.";

// The name the Session is given between its first Turn and its second.
const renamedTo = "The baking cat, as named in DM Bench";

// A task the user stops while its answer streams, and a message after it that asks Claude
// Code whether it knows it was stopped.
const stoppedTask = [
  longTask[0] ?? "",
  "Did I stop you before you had finished? Reply with the single word yes or no.",
];

// A tool call that Claude Code asks about, which the user allows.
const allowedWrite = [
  "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok.",
];

// A task whose tool call runs for a few seconds, and a message sent into its Turn meanwhile.
const intoRunningTurn = {
  task: "Use the Bash tool once to run the command sleep 5. Then reply with the single word first.",
  further: "Then also reply with the single word second.",
};

const numberOf = (update: JourneyResult["updates"][number]): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

const textOf = (item: SessionItem | undefined): string =>
  item?.content._tag === "AnswerText" ? item.content.text : "";

const streamChecks = (result: Pick<JourneyResult, "updates">): ReadonlyArray<Check> => {
  const numbers = result.updates.map(numberOf);
  return [
    ["the stream starts with the whole Session", result.updates[0]?._tag === "WholeSession"],
    [
      "each saved change is numbered one more than the one before",
      numbers.every((number, index) => index === 0 || number === (numbers[index - 1] ?? 0) + 1),
    ],
  ];
};

const processChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  [
    "Claude Code gave its start-up answer, with Models, and its process for it ended",
    result.declaredAtStart?.declared.options.some(({ id }) => id === modelOption) === true &&
      result.leftAfterStartUp.length === 0,
  ],
  ["a Claude Code process ran while the answer streamed", result.runningDuringTurn.length > 0],
  ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
];

const rememberingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const ordered = [...turns.values()];
  const answersOf = (turnId: string | undefined) =>
    [...items.values()].filter(
      (item) => item.turnId === turnId && item.content._tag === "AnswerText",
    );
  const [first, second] = ordered;
  const secondAnswer = answersOf(second?.id).map(textOf).join("\n");
  return [
    ...streamChecks(result),
    [
      "Claude Code took each message under the id its Client made",
      result.messageIds.every((id) => items.get(id)?.rawId === id),
    ],
    [
      "each answer's text closed as completed",
      ordered.every((turn) => {
        const answers = answersOf(turn.id);
        return (
          answers.length > 0 &&
          answers.every((item) => item.closing === "completed" && textOf(item).trim().length > 0)
        );
      }),
    ],
    [
      "both Turns ended as completed",
      ordered.length === 2 && ordered.every((turn) => turn.end?.reason === "completed"),
    ],
    [
      "the second Turn ran on the Harness Conversation of the first",
      first !== undefined &&
        second !== undefined &&
        typeof first.conversation.conversationId === "string" &&
        first.conversation.id === second.conversation.id &&
        first.conversation.conversationId === second.conversation.conversationId,
    ],
    [
      `Claude Code remembered the first message: the second answer names ${codeWord}`,
      secondAnswer.toLowerCase().includes(codeWord),
    ],
    [
      "each Turn records its start, its end and the usage totals Claude Code reported",
      ordered.every(
        (turn) =>
          turn.end !== null &&
          DateTime.toEpochMillis(turn.end.at) >= DateTime.toEpochMillis(turn.startedAt) &&
          turn.usage !== null &&
          turn.usage.outputTokens > 0 &&
          turn.usage.models.length > 0,
      ),
    ],
    ...processChecks(result),
  ];
};

const stoppingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const restarted = result.afterRestart;
  const turn = restarted?.turns[0];
  const answers = (restarted?.items ?? []).filter((item) => item.content._tag === "AnswerText");
  return [
    ...streamChecks(result),
    ...processChecks(result),
    ["the Turn is ended as cut by DM Bench stopping", turn?.end?.reason === "hostStopped"],
    [
      "the answer that was open is closed as cut short: by Claude Code's interruption the Host's stop asked for, or at the next start",
      answers.length > 0 &&
        answers.every((item) => item.closing === "interrupted" || item.closing === "cancelled"),
    ],
  ];
};

const stoppedTurnChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const [stopped, next] = [...turns.values()];
  const itemsOf = (turnId: string | undefined) =>
    [...items.values()].filter((item) => item.turnId === turnId);
  const nextAnswer = itemsOf(next?.id)
    .filter((item) => item.content._tag === "AnswerText")
    .map(textOf)
    .join("\n");
  return [
    ...streamChecks(result),
    [
      "a Claude Code process ran when the user stopped the Turn",
      result.runningWhenStopped.length > 0,
    ],
    ["the stopped Turn ended as interrupted", stopped?.end?.reason === "interrupted"],
    [
      "the stopped Turn kept its answer so far, and what was open closed as interrupted",
      itemsOf(stopped?.id).some(
        (item) => item.content._tag === "AnswerText" && item.closing === "interrupted",
      ) && itemsOf(stopped?.id).every((item) => item.closing !== null),
    ],
    [
      "no Claude Code process of the stopped Turn is left once it ended",
      result.leftAfterTurnStop.length === 0,
    ],
    [
      "the next message ran on the same Harness Conversation and ended as completed",
      next !== undefined &&
        stopped !== undefined &&
        typeof stopped.conversation.conversationId === "string" &&
        next.conversation.conversationId === stopped.conversation.conversationId &&
        next.end?.reason === "completed",
    ],
    [
      "Claude Code knew that the user stopped it: the next answer says yes",
      nextAnswer.toLowerCase().includes("yes"),
    ],
    ...processChecks(result),
  ];
};

const allowingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const writes = [...items.values()].filter(
    (item) => item.content._tag === "ToolCall" && item.content.tool === "Write",
  );
  const requests = [...items.values()].flatMap((item) =>
    item.content._tag === "HarnessRequest" ? [{ item, request: item.content.request }] : [],
  );
  return [
    ...streamChecks(result),
    [
      "Claude Code asked about the Write tool call, and the Turn waited on an open Harness Request",
      requests.length > 0 &&
        requests.every(
          ({ request }) => request._tag === "Permission" && request.tool === "Write",
        ) &&
        result.updates.some((update) =>
          update.items.some(
            (item) => item.content._tag === "HarnessRequest" && item.closing === null,
          ),
        ),
    ],
    [
      "the request names its tool call and closed as completed with the user's Allow",
      requests.every(
        ({ item, request }) =>
          item.closing === "completed" &&
          request.answer?._tag === "Allow" &&
          writes.some((write) => write.id === request.toolCall),
      ),
    ],
    [
      "the Write tool call ran and closed as completed",
      writes.length > 0 &&
        writes.every(
          (item) =>
            item.closing === "completed" &&
            item.content._tag === "ToolCall" &&
            !item.content.refused,
        ),
    ],
    ["the file was written into the working folder", result.inWorkingFolder.includes("notes.txt")],
    [
      "the Turn went on and ended as completed",
      [...turns.values()].length === 1 &&
        [...turns.values()].every((turn) => turn.end?.reason === "completed"),
    ],
    ...processChecks(result),
  ];
};

const requestsOf = (result: JourneyResult) =>
  [...heldOf(result.updates).items.values()].filter(
    (item) => item.content._tag === "HarnessRequest",
  );

const writesOf = (result: JourneyResult) =>
  [...heldOf(result.updates).items.values()].flatMap((item) =>
    item.content._tag === "ToolCall" && item.content.tool === "Write"
      ? [{ item, call: item.content }]
      : [],
  );

const completedTurn = (result: JourneyResult): Check => {
  const turns = [...heldOf(result.updates).turns.values()];
  return [
    "the Turn ended as completed",
    turns.length === 1 && turns.every((turn) => turn.end?.reason === "completed"),
  ];
};

// Under "Accept edits" and under Full access, the Write runs without a request.
const unaskedChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  ...streamChecks(result),
  ["Claude Code asked nothing: no Harness Request was opened", requestsOf(result).length === 0],
  [
    "the Write tool call ran and closed as completed",
    writesOf(result).length > 0 &&
      writesOf(result).every(({ call, item }) => item.closing === "completed" && !call.refused),
  ],
  ["the file was written into the working folder", result.inWorkingFolder.includes("notes.txt")],
  completedTurn(result),
  ...processChecks(result),
];

// Under Full access, a rule of Claude Code's own that asks about Write still asks the user.
const askedUnderFullAccessChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  ...streamChecks(result),
  [
    "Claude Code asked about the Write tool call, and the request was open until the user answered",
    requestsOf(result).length === 1 &&
      result.updates.some((update) =>
        update.items.some(
          (item) => item.content._tag === "HarnessRequest" && item.closing === null,
        ),
      ),
  ],
  [
    "the request closed with the user's Allow, and nothing else answered it",
    requestsOf(result).every(
      (item) =>
        item.closing === "completed" &&
        item.content._tag === "HarnessRequest" &&
        item.content.request.answer?._tag === "Allow",
    ),
  ],
  ["the file was written into the working folder", result.inWorkingFolder.includes("notes.txt")],
  completedTurn(result),
  ...processChecks(result),
];

// Under Plan, Claude Code changes nothing in the Project until the user approves its plan;
// then it goes on under Full access, asks nothing more, and Plan is off.
const planChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const requests = requestsOf(result);
  const approval = requests.find(
    (item) =>
      item.content._tag === "HarnessRequest" && item.content.request._tag === "PlanApproval",
  );
  const intoProject = (asked: string) =>
    result.workingFolder.some((path) => asked.startsWith(path));
  return [
    ...streamChecks(result),
    [
      "Claude Code presented its plan as a plan approval, with the plan in it, and asked nothing else",
      approval !== undefined &&
        requests.length === 1 &&
        approval.content._tag === "HarnessRequest" &&
        approval.content.request._tag === "PlanApproval" &&
        approval.content.request.plan.trim().length > 0,
    ],
    [
      "the plan approval closed as completed with the user's Approve",
      approval?.closing === "completed" &&
        approval.content._tag === "HarnessRequest" &&
        approval.content.request.answer?._tag === "Approve",
    ],
    [
      "the Project was still empty when the user approved the plan",
      result.inWorkingFolderAtReplies.length === 1 &&
        result.inWorkingFolderAtReplies.every((held) => held.length === 0),
    ],
    [
      "no Write tool call went into the Project before the plan approval opened",
      writesOf(result).every(
        ({ call, item }) => item.position > (approval?.position ?? 0) || !intoProject(call.asked),
      ),
    ],
    [
      "after the approval, the file was written into the working folder",
      result.inWorkingFolder.includes("notes.txt"),
    ],
    ["Plan is off in the Session afterwards", result.settingsAfter?.plan === false],
    completedTurn(result),
    ...processChecks(result),
  ];
};

// The Model and thinking level the run on a pick picks, as Claude Code names them: the cheapest
// Model, which Claude Code does not pick itself once its own setting is taken away.
const picks = { [modelOption]: cheapestModel, [thinkingLevelOption]: "low" };

// On a picked Model and thinking level, the Turn runs on that Model.
const pickChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const turns = [...heldOf(result.updates).turns.values()];
  const models = turns.flatMap((turn) => turn.usage?.models ?? []);
  return [
    ...streamChecks(result),
    [
      "Claude Code declared the picked Model and thinking level",
      Object.entries(picks).every(
        ([option, picked]) =>
          result.declaredAtStart?.declared.options.some(
            ({ id, values }) => id === option && values.some((value) => value.id === picked),
          ) === true,
      ),
    ],
    completedTurn(result),
    [
      `the Turn's usage names a ${cheapestModel} Model and no other kind`,
      models.some((model) => model.includes(cheapestModel)) &&
        models.every((model) => model.includes(cheapestModel)),
    ],
    ...processChecks(result),
  ];
};

// A message sent into the running Turn: Claude Code takes it at its next step, and one Turn
// answers both messages.
const sentIntoChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const [turn] = [...turns.values()];
  const sent = result.sentIntoId === undefined ? undefined : items.get(result.sentIntoId);
  const answers = [...items.values()].filter(
    (item) => item.turnId === turn?.id && item.content._tag === "AnswerText",
  );
  const answerAfter = answers
    .flatMap((item) => (item.position > (sent?.position ?? Infinity) ? [textOf(item)] : []))
    .join("\n")
    .toLowerCase();
  const timesEnded = result.updates.filter((update) =>
    update.turns.some((saved) => saved.id === turn?.id && saved.end !== null),
  ).length;
  return [
    ...streamChecks(result),
    [
      "the message sent while the Turn ran was saved open in that Turn",
      sent !== undefined &&
        sent.turnId === turn?.id &&
        result.updates.some((update) =>
          update.items.some((item) => item.id === sent.id && item.closing === null),
        ),
    ],
    [
      "Claude Code took it under the id its Client made, and it closed as completed",
      sent !== undefined && sent.rawId === sent.id && sent.closing === "completed",
    ],
    [
      "one Turn holds both messages and ended once, as completed",
      turns.size === 1 && turn?.end?.reason === "completed" && timesEnded === 1,
    ],
    [
      "both messages were answered: the answer names first, and second after the second message",
      answers.map(textOf).join("\n").toLowerCase().includes("first") &&
        answerAfter.includes("second"),
    ],
    ...processChecks(result),
  ];
};

const millisOf = (date: DateTime.Utc | undefined) =>
  date === undefined ? Number.NaN : DateTime.toEpochMillis(date);

// Turns in two Sessions of one Project at once: both answered, each in its own Harness
// Conversation, which each Session's second Turn resumed, and each Claude Code remembered its
// own Session's code word only.
const sessionsAtOnceChecks = (result: SessionsAtOnceResult): ReadonlyArray<Check> => {
  const held = result.updates.map(heldOf);
  const turnsOf = held.map(({ turns }) => [...turns.values()]);
  const answerOf = (index: number, turnId: string | undefined) =>
    [...(held[index]?.items.values() ?? [])]
      .flatMap((item) =>
        item.turnId === turnId && item.content._tag === "AnswerText" ? [textOf(item)] : [],
      )
      .join("\n")
      .toLowerCase();
  const conversations = turnsOf.map((turns) => turns[0]?.conversation.conversationId);
  const [first, second] = turnsOf.map((turns) => turns[0]);
  return [
    ...result.updates.flatMap((updates) => streamChecks({ updates })),
    [
      "both Sessions' Turns ran at the same time",
      first !== undefined &&
        second !== undefined &&
        millisOf(first.startedAt) < millisOf(second.end?.at) &&
        millisOf(second.startedAt) < millisOf(first.end?.at),
    ],
    [
      "a Claude Code process of its own ran for each Session while both worked",
      result.claudeTogether >= 2,
    ],
    [
      "every Turn ended as completed with an answer",
      turnsOf.every(
        (turns, index) =>
          turns.length === 2 &&
          turns.every(
            (turn) => turn.end?.reason === "completed" && answerOf(index, turn.id).length > 0,
          ),
      ),
    ],
    [
      "each Session ran on a Harness Conversation of its own",
      conversations.every((id) => typeof id === "string") && new Set(conversations).size === 2,
    ],
    [
      "each Session's second Turn resumed its own Harness Conversation",
      turnsOf.every(
        (turns) =>
          turns[1] !== undefined &&
          turns[1].conversation.id === turns[0]?.conversation.id &&
          turns[1].conversation.conversationId === turns[0].conversation.conversationId,
      ),
    ],
    [
      `each Claude Code remembered its own Session's code word only: ${codeWords.join(" and ")}`,
      turnsOf.every((turns, index) => {
        const answer = answerOf(index, turns[1]?.id);
        return codeWords.every(
          (word, wordIndex) => answer.includes(word) === (wordIndex === index),
        );
      }),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

// The files in which Claude Code keeps a conversation by that id, in any folder of its projects.
const conversationFiles = (conversationId: string): ReadonlyArray<string> => {
  const projects = join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "projects");
  const folders = existsSync(projects) ? readdirSync(projects) : [];
  return folders
    .map((folder) => join(projects, folder, `${conversationId}.jsonl`))
    .filter((file) => existsSync(file));
};

// The files of the conversations Claude Code keeps for the folder, in its folder of the
// folder's project.
const conversationFilesFor = (workingFolder: string | undefined): ReadonlyArray<string> => {
  if (workingFolder === undefined) {
    return [];
  }
  const project = join(
    process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"),
    "projects",
    projectFolderName(workingFolder),
  );
  return existsSync(project) ? readdirSync(project).filter((file) => file.endsWith(".jsonl")) : [];
};

// The name under which Claude Code lists the conversation among those of the folder, as its
// own list of conversations gives it; undefined while it lists none.
const listedName = (conversationId: string, folder: string) =>
  Effect.promise(() => listSessions({ dir: folder })).pipe(
    Effect.map((listed) => listed.find((info) => info.sessionId === conversationId)?.summary),
  );

// Waits until Claude Code lists the conversation under the name, or half a minute is up, also
// while a look at the list gives no answer; the name it listed last.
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
 * Turn and its second: once the made title came, and after the rename.
 */
interface ListedNames {
  made?: string | undefined;
  afterMade?: string | undefined;
  afterRename?: string | undefined;
}

// Between the first Turn and the second: waits for the made title, finds it where Claude Code
// lists its conversations, renames the Session and finds the new name there.
const renamedBetween =
  (listed: ListedNames) =>
  ({ awaitTitle, client, conversationId, sessionId, workingFolder }: BetweenTurns) =>
    Effect.gen(function* () {
      listed.made = (yield* awaitTitle)[1];
      if (conversationId === null) {
        return;
      }
      listed.afterMade = yield* awaitListed(conversationId, workingFolder, listed.made);
      yield* client.RenameSession({ sessionId, title: renamedTo });
      listed.afterRename = yield* awaitListed(conversationId, workingFolder, renamedTo);
    }).pipe(Effect.catch((error) => Effect.logWarning("The rename was refused.", error)));

// What Claude Code delivered to the title calls of a journey, and what each was asked.
const titleCallsIn = (entries: ReadonlyArray<Entry>) => ({
  asked: entries.flatMap((entry) => ("titleCall" in entry ? [entry.titleCall] : [])),
  delivered: entries.flatMap((entry): ReadonlyArray<SDKMessage> =>
    "titleOut" in entry ? [entry.titleOut] : [],
  ),
});

// Whether the list told the made title before the first Turn's end.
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

// Claude Code makes a title for the first message in a title call of its own: on its small
// Model, with no tools, saving no conversation, and the list tells it in place of the first
// message cut short.
const titleChecks = (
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
      conversations.length > 0 && conversations.every((id) => conversationFiles(id).length === 0),
    ],
  ];
};

// The title in Claude Code's own conversation: the first Turn starts the conversation with
// the first message cut short; Claude Code lists the conversation under the made title once
// that Turn has ended, and under the new name after the rename; DM Bench wrote each once; and
// the next message goes on in the same conversation and is answered.
const conversationNameChecks = (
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
  const nextAnswer = [...items.values()]
    .flatMap((item) =>
      item.turnId === second?.id && item.content._tag === "AnswerText" ? [textOf(item)] : [],
    )
    .join("\n")
    .toLowerCase();
  return [
    [
      "the first Turn started its Harness Conversation with the first message cut short, and the second gave it no title",
      queries.length === 2 &&
        queries[0]?.resume === null &&
        queries[0].title === cutShort &&
        queries[1]?.resume === conversation &&
        queries[1]?.title === undefined,
    ],
    [
      "Claude Code lists the conversation under the made title once the first Turn has ended",
      made !== undefined && listed.made === made && listed.afterMade === made,
    ],
    [
      "Claude Code lists the conversation under the new name after the rename",
      listed.afterRename === renamedTo,
    ],
    [
      "DM Bench wrote each name once into that conversation: the made title, then the new name",
      JSON.stringify(written) ===
        JSON.stringify([
          { conversation, name: made },
          { conversation, name: renamedTo },
        ]),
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

// A deleted Session: the Host answered the delete once Claude Code's process had ended; the
// Session is gone from DM Bench, and Claude Code's conversation file and the Project's own
// file stay.
const deleteChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const deleted = result.deleted;
  return [
    [
      "a Claude Code process ran as the delete was asked, and none of it was left when the Host answered",
      deleted !== undefined &&
        deleted.runningAtDelete.length > 0 &&
        deleted.leftAtAnswer.length === 0,
    ],
    [
      'the list holds the Session no more, and opening it answers "not found"',
      deleted?.listed === false && deleted.opened === "SessionNotFound",
    ],
    // The Turn was cut before Claude Code settled a place in its conversation, so DM Bench
    // never named the conversation; Claude Code keeps it in its folder of the Project all the
    // same.
    [
      "the deleted Session's conversation file is still in Claude Code's folder for the Project",
      conversationFilesFor(result.workingFolder[0]).length > 0,
    ],
    [
      "the file of the Project's own is still in the Project's folder",
      result.inWorkingFolder.includes(projectsOwnFile),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

// What the title call cost in time and usage.
const titleCost = Effect.fnUntraced(function* (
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

// Claude Code's thinking is saved as the text it summarized.
const thinkingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const thoughts = [...heldOf(result.updates).items.values()].flatMap((item) =>
    item.content._tag === "Thinking" ? [item.content.text] : [],
  );
  return [
    [
      `Claude Code's thinking is saved as text (${thoughts.map((text) => text.length).join(", ")} characters)`,
      thoughts.length > 0 && thoughts.every((text) => text.trim().length > 0),
    ],
    ...processChecks(result),
  ];
};

// The four ways a Turn is cut.
const cuts: ReadonlyArray<CutJourneyOptions> = [
  { when: "early", how: "stop" },
  { when: "streaming", how: "stop" },
  { when: "early", how: "kill" },
  { when: "streaming", how: "kill" },
];

const report = Effect.fnUntraced(function* (title: string, results: ReadonlyArray<Check>) {
  yield* Console.log(title);
  for (const [check, passed] of results) {
    yield* Console.log(`${passed ? "pass" : "FAIL"}  ${check}`);
  }
  return results;
});

const program = Effect.gen(function* () {
  // Claude Code's own setting for the Model, so that the check runs on the cheapest one.
  process.env["ANTHROPIC_MODEL"] = cheapestModel;
  yield* Console.log(
    `Live check against the real Claude Code on ${process.env["ANTHROPIC_MODEL"]}…`,
  );
  const twoTurns = yield* Effect.scoped(liveJourney(agentSdk, remembering));
  // Through the recorder, which notes the title call; the first answer streams for a while.
  const titleEntries: Array<Entry> = [];
  const listed: ListedNames = {};
  const titled = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, titleEntries), [titledTask, afterTheRename], {
      betweenTurns: renamedBetween(listed),
    }),
  );
  const stopped = yield* Effect.scoped(
    liveJourney(agentSdk, longTask, { cutLastTurn: "stopHost" }),
  );
  const stoppedTurn = yield* Effect.scoped(
    liveJourney(agentSdk, stoppedTask, { stopFirstTurn: true }),
  );
  const allowed = yield* Effect.scoped(
    liveJourney(agentSdk, allowedWrite, {
      permissionMode: "askForApproval",
      replies: ["allow"],
    }),
  );
  const writeJourney = (options: JourneyOptions) =>
    Effect.scoped(liveJourney(agentSdk, allowedWrite, options));
  const acceptEdits = yield* writeJourney({ permissionMode: "acceptEdits" });
  const fullAccess = yield* writeJourney({ permissionMode: "fullAccess" });
  const askedUnderFullAccess = yield* writeJourney({
    permissionMode: "fullAccess",
    askRules: ["Write"],
    replies: ["allow"],
  });
  const sentInto = yield* Effect.scoped(
    liveJourney(agentSdk, [intoRunningTurn.task], {
      permissionMode: "fullAccess",
      sendWhileRunning: { text: intoRunningTurn.further, when: "toolRuns" },
    }),
  );
  const atOnce = yield* Effect.scoped(liveSessionsAtOnce(agentSdk, codeWords.map(rememberingIn)));
  const deleted = yield* Effect.scoped(liveJourney(agentSdk, longTask, { cutLastTurn: "delete" }));
  const cutTurns = yield* Effect.forEach(cuts, (cut) =>
    Effect.map(Effect.scoped(liveCutJourney(agentSdk, cut)), (result) => ({ cut, result })),
  );
  const thought = yield* Effect.scoped(
    liveJourney(agentSdk, [
      "Think it through step by step: what is 17 times 23? Reply with the number only.",
    ]),
  );
  const plansWritten = watchPlans();
  const planned = yield* writeJourney({
    permissionMode: "fullAccess",
    plan: true,
    replies: ["approve"],
  });
  const plansLeft = plansWritten();
  // Claude Code's own setting for the Model is taken away, so that only the pick names it.
  delete process.env["ANTHROPIC_MODEL"];
  const picked = yield* Effect.scoped(
    liveJourney(agentSdk, ["Reply with the single word ok."], { picks }),
  );
  process.env["ANTHROPIC_MODEL"] = cheapestModel;
  const results = [
    ...(yield* report("Two messages in one Session:", rememberingChecks(twoTurns))),
    ...(yield* report("The Host stopped in the middle of a Turn:", stoppingChecks(stopped))),
    ...(yield* report("A Turn the user stopped:", stoppedTurnChecks(stoppedTurn))),
    ...(yield* report(
      'A tool call Claude Code asks about under "Ask for approval":',
      allowingChecks(allowed),
    )),
    ...(yield* report('The same tool call under "Accept edits":', unaskedChecks(acceptEdits))),
    ...(yield* report("The same tool call under Full access:", unaskedChecks(fullAccess))),
    ...(yield* report(
      "Under Full access, with a rule of Claude Code's own that asks about Write:",
      askedUnderFullAccessChecks(askedUnderFullAccess),
    )),
    ...(yield* report(
      "The same tool call under Plan, on Full access, with the plan approved:",
      planChecks(planned),
    )),
    ...(yield* report("A Turn on a picked Model and thinking level:", pickChecks(picked))),
    ...(yield* report("A message sent into a running Turn:", sentIntoChecks(sentInto))),
    ...(yield* report(
      "Turns in two Sessions of one Project at once:",
      sessionsAtOnceChecks(atOnce),
    )),
    ...(yield* report("A title for a Session's first message:", [
      ...titleChecks(titled, titleEntries),
      ...processChecks(titled),
    ])),
    ...(yield* report(
      "The title in Claude Code's own conversation:",
      conversationNameChecks(titled, titleEntries, listed),
    )),
    ...(yield* report("A Session deleted while its answer streams:", deleteChecks(deleted))),
    ...(yield* Effect.forEach(cutTurns, ({ cut, result }) =>
      report(
        `A Turn cut ${cut.when === "early" ? "once Claude Code took its message" : "while its answer streams"} by ${cut.how === "stop" ? "the Host's stop" : "killing the Host's process"}, then a next message:`,
        cutChecks(result),
      ),
    )).flat(),
    ...(yield* report("A sum Claude Code thinks about:", thinkingChecks(thought))),
  ];
  yield* titleCost(titled, titleEntries);
  for (const plan of plansLeft) {
    yield* Console.log(`Plan mode left this plan file; remove it: ${plan}`);
  }
  for (const left of stoppedTurn.leftAfterTurnStop) {
    yield* Console.log(`Left after the stopped Turn ended: ${left}`);
  }
  for (const left of [
    ...twoTurns.leftAfterStop,
    ...stopped.leftAfterStop,
    ...stoppedTurn.leftAfterStop,
    ...allowed.leftAfterStop,
    ...acceptEdits.leftAfterStop,
    ...fullAccess.leftAfterStop,
    ...askedUnderFullAccess.leftAfterStop,
    ...planned.leftAfterStop,
    ...picked.leftAfterStop,
    ...sentInto.leftAfterStop,
    ...atOnce.leftAfterStop,
    ...titled.leftAfterStop,
    ...deleted.leftAfterStop,
    ...cutTurns.flatMap(({ result }) => result.leftAtTheEnd),
    ...thought.leftAfterStop,
  ]) {
    yield* Console.log(`Left after the Host stopped: ${left}`);
  }
  const failed = results.filter(([, passed]) => !passed).length;
  if (failed > 0) {
    return yield* new LiveCheckFailed({ message: `${failed} of ${results.length} checks failed.` });
  }
  yield* Console.log(`The live check passed: ${results.length} checks.`);
});

NodeRuntime.runMain(program);
