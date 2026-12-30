import { Effect } from "effect";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentSdk } from "../../src/host.ts";
import { conversationsFolderOf } from "../claude-folder.ts";
import { heldOf } from "../held.ts";
import { liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import type { Check } from "./check.ts";
import { rememberingChecks, remembering } from "./turns.ts";

export const twoMessagesHeading = "Two messages in one Session:";

interface TwoMessages {
  readonly result: JourneyResult;
  /** The lines of every conversation Claude Code kept of the scratch folder. */
  readonly conversationLines: ReadonlyArray<string>;
}

/** Sends two messages in one Session, and reads what Claude Code's conversation holds afterwards. */
export const liveTwoMessages = (sdk: AgentSdk) =>
  Effect.scoped(
    Effect.gen(function* () {
      const result = yield* liveJourney(sdk, remembering);
      const conversations = conversationsFolderOf(result.workingFolder[0] ?? "");
      const conversationLines = readdirSync(conversations)
        .filter((name) => name.endsWith(".jsonl"))
        .flatMap((name) => readFileSync(join(conversations, name), "utf8").split("\n"));
      return { result, conversationLines } satisfies TwoMessages;
    }),
  );

const isUserLineUnder = (id: string) => (line: string) =>
  line.includes('"type":"user"') && line.includes(`"uuid":"${id}"`);

const isUserLineWith = (text: string) => (line: string) =>
  line.includes('"type":"user"') && line.includes(JSON.stringify(text));

export const twoMessagesChecks = ({
  conversationLines,
  result,
}: TwoMessages): ReadonlyArray<Check> => {
  const { items } = heldOf(result.updates);
  return [
    ...rememberingChecks(result),
    [
      "each message was saved open and closed as completed once Claude Code confirmed it",
      result.messageIds.every(
        (id) =>
          items.get(id)?.closing === "completed" &&
          result.updates.some((update) =>
            update.items.some((item) => item.id === id && item.closing === null),
          ),
      ),
    ],
    [
      "Claude Code's conversation holds each message once, by its id and by its text",
      result.messageIds.length === remembering.length &&
        [...result.messageIds.map(isUserLineUnder), ...remembering.map(isUserLineWith)].every(
          (holds) => conversationLines.filter(holds).length === 1,
        ),
    ],
  ];
};
