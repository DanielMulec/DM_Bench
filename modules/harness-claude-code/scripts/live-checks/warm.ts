import { heldOf } from "../held.ts";
import { isClaudeCodeItself, isSameProcess } from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";
import type { WarmResult } from "../warm-journey.ts";
import { cheapestModelCheck, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";
import { codeWord } from "./turns.ts";

const isOneProcess = (one: ProcessIdentity | undefined, other: ProcessIdentity | undefined) =>
  one !== undefined && other !== undefined && isSameProcess(one, other);

export const warmChecks = (result: WarmResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const ordered = [...turns.values()];
  const [afterFirst, afterSecond, afterThird, afterFourth] = result.processesAfterEachTurn;
  const last = [...items.values()].filter(
    (item) => item.turnId === ordered[3]?.id && item.content._tag === "AnswerText",
  );
  return [
    ...streamChecks(result),
    cheapestModelCheck(result),
    [
      "the four Turns ended as completed",
      ordered.length === 4 && ordered.every((turn) => turn.end?.reason === "completed"),
    ],
    [
      "one Claude Code process answered the first two Turns and was still running after them",
      afterSecond?.length === 1 &&
        afterFirst?.some((each) => isOneProcess(each, afterSecond[0])) === true,
    ],
    [
      "the same process still ran after the idle time and answered the third message",
      afterSecond?.length === 1 &&
        result.afterTheIdleTime.length === 1 &&
        isOneProcess(result.afterTheIdleTime[0], afterSecond[0]) &&
        afterThird?.length === 1 &&
        isOneProcess(afterThird[0], afterSecond[0]),
    ],
    [
      "the process ended by its id, with what it had started, was gone a while after",
      result.runningBeforeTheKill.length > 0 && result.leftAfterTheKill.length === 0,
    ],
    [
      "a new process answered the fourth message, resuming the conversation: it names the code word",
      afterFourth?.length === 1 &&
        !isOneProcess(afterFourth[0], afterThird?.[0]) &&
        last.map(textOf).join("\n").toLowerCase().includes(codeWord),
    ],
    [
      "every Turn ran on one Harness Conversation",
      new Set(ordered.map((turn) => turn.conversation.conversationId)).size === 1,
    ],
    [
      "no Claude Code process is left after the Host stopped, of those running as it stopped or any other",
      result.runningBeforeStop.some(isClaudeCodeItself) && result.leftAfterStop.length === 0,
    ],
  ];
};
