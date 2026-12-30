import { Effect, Schema } from "effect";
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
  /** What every conversation Claude Code kept of the scratch folder holds. */
  readonly records: ReadonlyArray<ConversationRecord>;
}

const UserRecord = Schema.Struct({
  type: Schema.Literal("user"),
  uuid: Schema.String,
  message: Schema.Struct({
    content: Schema.Union([
      Schema.String,
      Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
    ]),
  }),
});

const OtherRecord = Schema.Struct({
  type: Schema.String.check(
    Schema.makeFilter((type) => type !== "user", { expected: "a record that is not a user's" }),
  ),
});

const ConversationRecord = Schema.Union([UserRecord, OtherRecord]);
type ConversationRecord = typeof ConversationRecord.Type;

const decodeRecord = Schema.decodeSync(Schema.fromJsonString(ConversationRecord));

/** Sends two messages in one Session, and reads what Claude Code's conversation holds afterwards. */
export const liveTwoMessages = (sdk: AgentSdk) =>
  Effect.scoped(
    Effect.gen(function* () {
      const result = yield* liveJourney(sdk, remembering);
      const conversations = conversationsFolderOf(result.workingFolder[0] ?? "");
      const records = readdirSync(conversations)
        .filter((name) => name.endsWith(".jsonl"))
        .flatMap((name) => readFileSync(join(conversations, name), "utf8").split("\n"))
        .filter((line) => line !== "")
        .map((line) => decodeRecord(line));
      return { result, records } satisfies TwoMessages;
    }),
  );

const textOf = ({ message: { content } }: typeof UserRecord.Type): string =>
  typeof content === "string" ? content : content.map((block) => block.text ?? "").join("");

const isOnOneRecordAlone = (
  records: ReadonlyArray<ConversationRecord>,
  id: string,
  text: string,
) => {
  const holding = records.flatMap((record) => {
    if (!Schema.is(UserRecord)(record)) {
      return [];
    }
    const held = { id: record.uuid, text: textOf(record) };
    return held.id === id || held.text === text ? [held] : [];
  });
  return holding.length === 1 && holding[0]?.id === id && holding[0].text === text;
};

export const twoMessagesChecks = ({ records, result }: TwoMessages): ReadonlyArray<Check> => {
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
      "Claude Code's conversation holds each message once, its id and its text on one record",
      result.messageIds.length === remembering.length &&
        result.messageIds.every((id, at) => isOnOneRecordAlone(records, id, remembering[at] ?? "")),
    ],
  ];
};
