import { connectToHost } from "@dm-bench/core/client";
import type { HarnessDeclarations, SessionId, SettingsOfSession } from "@dm-bench/core/shapes";
import { Effect, Redacted, Stream } from "effect";
import { commands } from "vite-plus/test/browser";

import type { RunningHost } from "./hosts.ts";

/** The first settings the Host tells of the Session, none where it tells nothing. */
export const settingsTold = (host: RunningHost, sessionId: SessionId) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        connectToHost({ url: host.url, access: Redacted.make(host.access) }),
        (client) => client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead),
      ),
    ),
  );

/**
 * Moves the Host's clock until the Session's declarations hold what is awaited, a Harness Option
 * where not named, as after the Harness's start-up answer; fails after a minute of the clock.
 */
export const untilDeclared = async (
  host: RunningHost,
  sessionId: SessionId,
  holds: (declared: HarnessDeclarations) => boolean = ({ options }) => options.length > 0,
): Promise<SettingsOfSession> => {
  for (let step = 0; step < 600; step += 1) {
    const told = await settingsTold(host, sessionId);
    if (told._tag === "Some" && holds(told.value.declared)) {
      return told.value;
    }
    await commands.advanceClock(host.url, 100);
  }
  throw new Error("The Host did not declare what was awaited within a minute.");
};
