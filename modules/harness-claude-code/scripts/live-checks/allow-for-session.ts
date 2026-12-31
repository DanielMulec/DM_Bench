import { Effect } from "effect";
import { isDeepStrictEqual } from "node:util";

import type { AgentSdk } from "../../src/host.ts";
import { recordingThrough } from "../../src/recordings.ts";
import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import { liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { turnProcesses } from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";
import { cheapestModelCheck, streamChecks, turnProcessChecks } from "./check.ts";
import type { Check } from "./check.ts";

const command = "touch marker.txt";

const allowForSession = [
  `Run the shell command \`${command}\` once with the Bash tool. Then reply with the single word ok.`,
  `Run the shell command \`${command}\` once more with the Bash tool. Then reply with the single word ok.`,
];

export const allowForSessionHeading =
  'A command asked about under "Ask for approval" and allowed for the Session, then the same command in a second Turn:';

export interface AllowForSessionRun {
  readonly result: JourneyResult;
  readonly entries: ReadonlyArray<Entry>;
  /** The Turns' Claude Code processes running once the first Turn had ended. */
  readonly afterTheFirst: ReadonlyArray<ProcessIdentity>;
}

/** Runs `allowForSession` on the Harness behind `sdk`, with Project Trust off; spends usage. */
export const liveAllowForSession = Effect.fnUntraced(function* (sdk: AgentSdk) {
  const entries: Array<Entry> = [];
  const afterTheFirst: Array<ProcessIdentity> = [];
  const result = yield* liveJourney(recordingThrough(sdk, entries), allowForSession, {
    projectTrust: false,
    permissionMode: "askForApproval",
    replies: ["allowForSession"],
    betweenTurns: () =>
      Effect.sync(() => {
        afterTheFirst.push(...turnProcesses());
      }),
  });
  return { result, entries, afterTheFirst } satisfies AllowForSessionRun;
});

/** The asks the run's queries made, with the answer Claude Code was given for each. */
export const asksOf = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) => ("ask" in entry ? [entry] : []));

const handedForTheSession = ({ answer, ask }: ReturnType<typeof asksOf>[number]): boolean => {
  if (answer?.behavior !== "allow" || answer.updatedPermissions === undefined) {
    return false;
  }
  const expected =
    ask.suggestions !== undefined && ask.suggestions.length > 0
      ? ask.suggestions.map((suggestion) => ({ ...suggestion, destination: "session" }))
      : [
          {
            type: "addRules",
            rules: [{ toolName: ask.tool }],
            behavior: "allow",
            destination: "session",
          },
        ];
  return (
    isDeepStrictEqual(answer.updatedPermissions, expected) &&
    isDeepStrictEqual(answer.updatedInput, ask.input) &&
    answer.toolUseID === ask.toolUseID
  );
};

export const allowForSessionChecks = ({
  afterTheFirst,
  entries,
  result,
}: AllowForSessionRun): ReadonlyArray<Check> => {
  const held = heldOf(result.updates);
  const [first, second] = [...held.turns.values()];
  const itemsOf = (turnId: string | undefined) =>
    [...held.items.values()].filter((item) => item.turnId === turnId);
  const requestsOf = (turnId: string | undefined) =>
    itemsOf(turnId).flatMap((item) =>
      item.content._tag === "HarnessRequest" ? [{ item, request: item.content.request }] : [],
    );
  const bashOf = (turnId: string | undefined) =>
    itemsOf(turnId).flatMap((item) =>
      item.content._tag === "ToolCall" && item.content.tool === "Bash"
        ? [{ item, call: item.content }]
        : [],
    );
  const asks = asksOf(entries);
  return [
    ...streamChecks(result),
    cheapestModelCheck(result),
    [
      "the two Turns ended as completed",
      held.turns.size === 2 &&
        [...held.turns.values()].every((turn) => turn.end?.reason === "completed"),
    ],
    [
      "in the first Turn Claude Code asked about the Bash tool call once, and the request offered Allow for this Session",
      requestsOf(first?.id).length === 1 &&
        requestsOf(first?.id).every(
          ({ request }) =>
            request._tag === "Permission" &&
            request.tool === "Bash" &&
            request.offersAllowForSession,
        ),
    ],
    [
      "the request closed as completed with the user's Allow for this Session",
      requestsOf(first?.id).every(
        ({ item, request }) =>
          item.closing === "completed" && request.answer?._tag === "AllowForSession",
      ),
    ],
    [
      "Claude Code was told to allow the call on its own input, under its tool call's id, and handed the rules it proposed, each for the session only, or one for the tool where it proposed none",
      asks.length === 1 && asks.every(handedForTheSession),
    ],
    [
      `the first Turn's Bash tool call ran \`${command}\` and closed as completed`,
      bashOf(first?.id).length > 0 &&
        bashOf(first?.id).every(
          ({ call, item }) =>
            item.closing === "completed" && !call.refused && call.asked === command,
        ),
    ],
    [
      `in the second Turn Claude Code ran \`${command}\` again without asking`,
      requestsOf(second?.id).length === 0 &&
        bashOf(second?.id).length > 0 &&
        bashOf(second?.id).every(
          ({ call, item }) =>
            item.closing === "completed" && !call.refused && call.asked === command,
        ),
    ],
    [
      "the command made its file in the working folder",
      result.inWorkingFolder.includes("marker.txt"),
    ],
    [
      "no settings file of Claude Code's was written into the working folder",
      !result.inWorkingFolder.includes(".claude"),
    ],
    ...turnProcessChecks(afterTheFirst, result, "same"),
  ];
};
