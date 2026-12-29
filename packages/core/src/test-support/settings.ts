import { assert } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";

import type { HostClient } from "../client/connection.ts";
import type { SessionId } from "../shapes.ts";

/** What the Session is set to and what its Harness declares, as the Host tells it now. */
export const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

/** Waits until the Host knows what the Harness declares in the Session's folder. */
export const untilDeclared = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    if ((yield* settingsOf(client, sessionId)).declared.options.length > 0) {
      return;
    }
  }
  return assert.fail("The Host did not learn what the Harness declares.");
});
