import { Effect, Option, Stream } from "effect";
import { randomUUID } from "node:crypto";

import type { HostClient } from "../client/connection.ts";
import { SessionItemId } from "../shapes.ts";
import type { SessionId, SessionRow } from "../shapes.ts";
import { untilEnded } from "./waits.ts";

export const newSession = Effect.fnUntraced(function* (
  client: HostClient,
  folder: string = "/Users/someone/code/app",
) {
  const project = yield* client.ProjectForFolder({ folder });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

export const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

/** A new Session whose first Turn has ended. */
export const sessionWithAnEndedTurn = Effect.fnUntraced(function* (client: HostClient) {
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  return sessionId;
});

/** The Session's row in the list, as the Host tells it now. */
export const rowOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenList().pipe(Stream.runHead), (head): SessionRow | undefined =>
    Option.isSome(head) && head.value._tag === "WholeList"
      ? head.value.projects.flatMap(({ sessions }) => sessions).find((row) => row.id === sessionId)
      : undefined,
  );

export const listedTitle = (client: HostClient, sessionId: SessionId) =>
  Effect.map(rowOf(client, sessionId), (row) => row?.title);
