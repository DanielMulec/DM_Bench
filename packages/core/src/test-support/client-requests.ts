import { Cause, Effect, Exit, Option } from "effect";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { HostClient } from "../client/connection.ts";
import { databaseFileName } from "../host.ts";
import { ClientRequestId, SessionId, SessionItemId } from "../shapes.ts";

export const newRequestId = () => ClientRequestId.make(randomUUID());
export const newMessageId = () => SessionItemId.make(randomUUID());

/** Why the request was refused, by its reason or the refusal's name; nothing for a success. */
export const refusalOf = (exit: Exit.Exit<unknown, { readonly _tag: string }>) => {
  const failure = Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    : undefined;
  return failure !== undefined && "reason" in failure ? failure.reason : failure?._tag;
};

/** Runs `run` on a connection of its own to the database in the Data Folder. */
export const inDatabase = <A>(dataFolder: string, run: (db: DatabaseSync) => A): A => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { timeout: 5000 });
  try {
    return run(db);
  } finally {
    db.close();
  }
};

/** How many rows the database holds of a message, of its Receipt and of its hand-over owed. */
export const savedOf = (dataFolder: string, id: SessionItemId) =>
  inDatabase(dataFolder, (db) => ({
    receipts: db.prepare("SELECT 1 FROM receipts WHERE request_id = ?").all(id).length,
    messages: db.prepare("SELECT 1 FROM session_items WHERE id = ?").all(id).length,
    owed: db.prepare("SELECT 1 FROM owed_work WHERE piece ->> '$.message' = ?").all(id).length,
  }));

/** What the two saved marks tell of the message. */
export const knownOf = (dataFolder: string, id: SessionItemId) => {
  const marks = inDatabase(dataFolder, (db) =>
    db.prepare("SELECT handing_at, confirmed_at FROM message_hand_overs WHERE item_id = ?").get(id),
  );
  if (marks === undefined) {
    return "no message";
  }
  if (marks["handing_at"] === null) {
    return marks["confirmed_at"] === null ? "never handed over" : "confirmed, never handed over";
  }
  return marks["confirmed_at"] === null ? "possibly handed over" : "confirmed";
};

/**
 * Asks in a fiber of its own, and goes on once the Host has begun with it. The Host begins with a
 * connection's requests in their order, and refuses the malformed one that follows here by itself:
 * it reads no database for it and waits for no other request.
 */
export const onItsWay = Effect.fnUntraced(function* <A, E>(
  client: HostClient,
  ask: Effect.Effect<A, E>,
) {
  const asking = yield* Effect.forkChild(Effect.exit(ask), { startImmediately: true });
  const malformed = { sessionId: SessionId.make("none"), itemId: SessionItemId.make("none") };
  yield* Effect.exit(client.SendMessage({ ...malformed, text: "" }));
  return asking;
});
