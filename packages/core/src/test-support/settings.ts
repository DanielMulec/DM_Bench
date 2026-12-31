import { Effect, Option, Stream } from "effect";

import type { HostClient } from "../client/connection.ts";
import type { SessionId, SettingsOfSession } from "../shapes.ts";
import { untilHolds } from "./waits.ts";

/** What the Session is set to and what its Harness declares, as the Host tells it now. */
export const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

/** Waits until the Session's settings hold what is awaited, and gives them. */
export const untilSettings = (
  client: HostClient,
  sessionId: SessionId,
  holds: (settings: SettingsOfSession) => boolean,
  awaited = String(holds),
) =>
  untilHolds({
    awaited,
    look: settingsOf(client, sessionId),
    holds,
    told: (last) => Effect.succeed(JSON.stringify(last, null, 2) ?? "no settings"),
  });

/** Waits until the Host knows what the Harness declares in the Session's folder. */
export const untilDeclared = (client: HostClient, sessionId: SessionId) =>
  Effect.asVoid(
    untilSettings(
      client,
      sessionId,
      ({ declared }) => declared.options.length > 0,
      "the Harness Options that the Harness declares",
    ),
  );
