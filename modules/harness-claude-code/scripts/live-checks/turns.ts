import { DateTime } from "effect";

import { heldOf } from "../journey-steps.ts";
import type { JourneyResult } from "../journey-types.ts";
import { processChecks, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";

export const codeWord = "teapot";
export const remembering = [
  `Remember the code word ${codeWord}. Reply with the single word ok.`,
  "What was the code word I asked you to remember? Reply with that word only.",
];

export const longTask = [
  "Write the numbers from one to three hundred as English words, one per line, and nothing else.",
];

export const stoppedTask = [
  longTask[0] ?? "",
  "Did I stop you before you had finished? Reply with the single word yes or no.",
];

export const intoRunningTurn = {
  task: "Use the Bash tool once to run the command sleep 5. Then reply with the single word first.",
  further: "Then also reply with the single word second.",
};

export const rememberingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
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

export const stoppingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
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

export const stoppedTurnChecks = (result: JourneyResult): ReadonlyArray<Check> => {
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

export const sentIntoChecks = (result: JourneyResult): ReadonlyArray<Check> => {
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

export const thinkingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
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
