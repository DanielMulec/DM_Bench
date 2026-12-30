import { DateTime } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { projectFolderName } from "../../src/scrubbing.ts";
import { projectsOwnFile } from "../journey.ts";
import { heldOf } from "../held.ts";
import type { JourneyResult } from "../journey-types.ts";
import type { SessionsAtOnceResult } from "../sessions-at-once.ts";
import { cheapestModelCheck, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";
import { codeWord, remembering } from "./turns.ts";

export const codeWords = [codeWord, "lantern"];
export const rememberingIn = (word: string) => [
  `Remember the code word ${word}. Reply with the single word ok.`,
  remembering[1] ?? "",
];

const millisOf = (date: DateTime.Utc | undefined) =>
  date === undefined ? Number.NaN : DateTime.toEpochMillis(date);

export const sessionsAtOnceChecks = (result: SessionsAtOnceResult): ReadonlyArray<Check> => {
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
    ...result.updates.map((updates) => cheapestModelCheck({ updates })),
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

const conversationFilesOfProject = (workingFolder: string | undefined): ReadonlyArray<string> => {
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

export const deleteChecks = (result: JourneyResult): ReadonlyArray<Check> => {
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
    // A Turn cut before Claude Code settled a place in its conversation leaves DM Bench no id
    // of that conversation, and Claude Code keeps its file in its folder of the Project all the
    // same (#52).
    [
      "the deleted Session's conversation file is still in Claude Code's folder for the Project",
      conversationFilesOfProject(result.workingFolder[0]).length > 0,
    ],
    [
      "the file of the Project's own is still in the Project's folder",
      result.inWorkingFolder.includes(projectsOwnFile),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};
