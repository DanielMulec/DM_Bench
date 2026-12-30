import { heldOf } from "../held.ts";
import { connectionsLost } from "../sent-again-journey.ts";
import type { SentAgainResult } from "../sent-again-journey.ts";
import { cheapestModelCheck, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";

export const sentAgainHeading = "A message sent again after each of two lost connections:";

export const sentAgainChecks = (result: SentAgainResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const all = [...items.values()];
  const messages = all.filter((item) => item.content._tag === "UserMessage");
  const answers = all.map(textOf);
  return [
    ...streamChecks(result),
    [
      `the message went out ${connectionsLost + 1} times under one id`,
      result.timesSent === connectionsLost + 1,
    ],
    [
      "the Session holds it once, and Claude Code took it under that id",
      messages.length === 1 &&
        messages[0]?.id === result.itemId &&
        messages[0].rawId === result.itemId,
    ],
    [
      "one Turn answered it and ended as completed",
      turns.size === 1 &&
        [...turns.values()].every((turn) => turn.end?.reason === "completed") &&
        answers.join("\n").toLowerCase().includes("lighthouse"),
    ],
    [
      `Claude Code's conversation holds it once (${result.timesInConversations})`,
      result.timesInConversations === 1,
    ],
    cheapestModelCheck(result),
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};
