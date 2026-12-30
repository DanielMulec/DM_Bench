import { heldOf } from "../held.ts";
import { connectionsLost, messageSent } from "../sent-again-journey.ts";
import type { SentAgainResult } from "../sent-again-journey.ts";
import { cheapestModelCheck, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";

export const sentAgainHeading = "A message sent again after each of two lost connections:";

export const sentAgainChecks = (result: SentAgainResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const all = [...items.values()];
  const messages = all.filter((item) => item.content._tag === "UserMessage");
  const answers = all.map(textOf);
  const entries = result.userEntries.filter(({ text }) => text === messageSent);
  return [
    ...streamChecks(result),
    [
      `the message went out ${connectionsLost + 1} times under one id`,
      result.sent.length === connectionsLost + 1 &&
        result.sent.every(
          ({ itemId, sessionId, text }) =>
            sessionId === result.sessionId && itemId === result.itemId && text === messageSent,
        ),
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
      `Claude Code's conversation holds it once, under that id (${entries.length})`,
      entries.length === 1 && entries[0]?.uuid === result.itemId,
    ],
    cheapestModelCheck(result),
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};
