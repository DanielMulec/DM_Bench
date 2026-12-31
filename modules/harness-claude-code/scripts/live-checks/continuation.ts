import { isDeepStrictEqual } from "node:util";

import { cheapestModel } from "../journey.ts";
import { begunStep, cutTask, doneStep } from "../continuation-journey.ts";
import type { ContinuationSeen, CutHow } from "../continuation-journey.ts";
import { isClaudeCodeItself } from "../processes.ts";
import { ranOnTheCheapestModel } from "./check.ts";
import type { Check } from "./check.ts";

export const continuationHeading = {
  killed: "A Host killed while a Turn runs a tool, and the Turn that goes on:",
  quit: "A Host that quits while a Turn runs a tool, and the Turn that goes on:",
} as const satisfies Record<CutHow, string>;

export const continuationChecks = (seen: ContinuationSeen): ReadonlyArray<Check> => {
  const { after, conversation, steps } = seen;
  const [cut, goesOn] = after.turns;
  const asked = after.items.filter(({ content }) => content._tag === "ContinuationMessage");
  const answer = after.items.findLast(
    ({ content, turnId }) => content._tag === "AnswerText" && turnId === goesOn?.id,
  );
  const handed = (text: string) =>
    conversation.atTheEnd.filter(({ content, role }) => role === "user" && content === text).length;
  return [
    [
      `the Turn was cut while its command ran (${steps.atTheCut.join(", ")})`,
      isDeepStrictEqual(steps.atTheCut, [begunStep]),
    ],
    [
      "no Claude Code of the Host that ended is left a while after; a command it ran may be",
      !seen.leftAfterTheCut.some(isClaudeCodeItself),
    ],
    [
      "at the next start the cut Turn stays cut off, and one more ran and completed",
      after.turns.map(({ end }) => end?.reason).join() === "hostStopped,completed",
    ],
    [
      "that one went on in the same Harness Conversation",
      typeof cut?.conversation.conversationId === "string" &&
        goesOn?.conversation.conversationId === cut.conversation.conversationId,
    ],
    [
      "DM Bench's own message started it, once, and the user's was handed over once in all",
      asked.length === 1 &&
        asked[0]?.turnId === goesOn?.id &&
        handed(cutTask) === 1 &&
        asked.every(
          ({ content }) => content._tag === "ContinuationMessage" && handed(content.text) === 1,
        ),
    ],
    [
      `Claude Code finished the task (${steps.atTheEnd.join(", ")})`,
      steps.atTheEnd.includes(doneStep) &&
        answer?.content._tag === "AnswerText" &&
        /harbour/iu.test(answer.content.text),
    ],
    [`the Turn that went on ran on a ${cheapestModel} Model`, ranOnTheCheapestModel(after.turns)],
    ["no Claude Code process is left at the end", seen.leftAtTheEnd.length === 0],
  ];
};
