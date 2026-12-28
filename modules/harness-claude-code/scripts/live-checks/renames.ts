import { listSessions } from "@anthropic-ai/claude-agent-sdk";
import { Console, Effect, Option } from "effect";

import { heldOf } from "../held.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import { processChecks, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";

const named = "Lighthouse notes";

/** A first message, Claude Code's `/rename` with a name, and `/rename` without one. */
export const renames = ["Reply with the single word ok.", `/rename ${named}`, "/rename"];

export const renameOptions: JourneyOptions = { permissionMode: "fullAccess" };

const turnsOf = (result: JourneyResult) =>
  [...heldOf(result.updates).turns.values()].toSorted(
    (a, b) => a.startedAt.epochMilliseconds - b.startedAt.epochMilliseconds,
  );

const answerOfTurn = (result: JourneyResult, place: number): string => {
  const turn = turnsOf(result)[place];
  return [...heldOf(result.updates).items.values()]
    .flatMap((item) => (item.turnId === turn?.id ? [textOf(item)] : []))
    .join("\n");
};

const titlesTold = (result: JourneyResult): ReadonlyArray<string | null> =>
  result.rowsTold.map((row) => row.title);

const listedName = (result: JourneyResult) => {
  const conversation = turnsOf(result)[0]?.conversation.conversationId ?? null;
  const folder = result.workingFolder[0];
  return conversation === null || folder === undefined
    ? Effect.undefined
    : Effect.promise(() => listSessions({ dir: folder })).pipe(
        Effect.timeoutOption("30 seconds"),
        Effect.map(
          (listed) =>
            Option.getOrUndefined(listed)?.find((info) => info.sessionId === conversation)?.summary,
        ),
      );
};

/**
 * Claude Code's `/rename` with a name and without one: each renames the Session as the user's,
 * in the list, and Claude Code lists its conversation under the last name, which DM Bench wrote
 * nowhere.
 */
export const renameChecks = Effect.fnUntraced(function* (result: JourneyResult) {
  const told = titlesTold(result);
  const last = told.at(-1) ?? null;
  const listed = yield* listedName(result);
  const turns = turnsOf(result);
  const checks: ReadonlyArray<Check> = [
    ...streamChecks(result),
    [
      "each of the three Turns ended as completed",
      turns.length === 3 && turns.every((turn) => turn.end?.reason === "completed"),
    ],
    [`the list told the Session's title ${named} after /rename ${named}`, told.includes(named)],
    [
      "the list told a title of Claude Code's own making after /rename without a name, other than the one before",
      last !== null && last !== named,
    ],
    [
      "Claude Code lists its conversation under the Session's last title",
      listed !== undefined && listed === last,
    ],
    [
      "no Model is named for what /rename printed under Claude Code's stand-in name",
      turns.slice(1).every((turn) => !(turn.usage?.models ?? []).includes("<synthetic>")),
    ],
    ...processChecks(result),
  ];
  yield* Console.log(
    `What Claude Code reported for /rename without a name: it printed ${JSON.stringify(answerOfTurn(result, 2))} and the Session was titled ${JSON.stringify(last)}.`,
  );
  return checks;
});
