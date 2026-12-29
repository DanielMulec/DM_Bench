import { Deferred, Duration, Effect, Fiber, Option } from "effect";

import type { OptionPicks, SessionId, SessionSettings } from "../shapes.ts";
import { openForNextTurn } from "./open-streams.ts";
import type { OpenStream } from "./open-streams.ts";
import { refuse } from "./refusals.ts";
import type { SendingState } from "./state.ts";

const takingAnswerLimit = Duration.seconds(5);

const asksAtMost = 3;

/** What the open stream answered for the settings a message asked it with. */
export interface Asked {
  readonly stream: OpenStream;
  readonly setTo: SessionSettings;
  readonly takes: boolean;
}

const samePicks = (a: OptionPicks, b: OptionPicks): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

const sameSettings = (a: SessionSettings, b: SessionSettings): boolean =>
  a.permissionMode === b.permissionMode && a.plan === b.plan && samePicks(a.picks, b.picks);

const askable = (state: SendingState, sessionId: SessionId): OpenStream | undefined => {
  const open = state.streams.get(sessionId);
  return open !== undefined && !state.hostStops && openForNextTurn(open) ? open : undefined;
};

const answeredFor = (asked: Asked | undefined, open: OpenStream, setTo: SessionSettings) =>
  asked !== undefined && asked.stream === open && sameSettings(asked.setTo, setTo);

/**
 * The open stream a message is still to ask whether it takes the Turn set to `setTo`: none when no
 * stream is open for a next Turn, when it answered for these settings, or once the message asked
 * `asksAtMost` times. Read under the permit of `taking`.
 */
export const streamToAsk = (
  state: SendingState,
  sessionId: SessionId,
  setTo: SessionSettings,
  asked: Asked | undefined,
  asks: number,
): OpenStream | undefined => {
  const open = askable(state, sessionId);
  return open === undefined || answeredFor(asked, open, setTo) || asks >= asksAtMost
    ? undefined
    : open;
};

// A change that would end a stream while a Background Task runs on it refuses the message, as in
// T3 Code (#93, `references/t3code/apps/server/src/orchestration-v2/Orchestrator.ts:6041-6056`).
/**
 * The open stream that takes the next Turn, as it answered for the settings now; else none, or a
 * refusal while a Background Task of it is open. Run under the permit of `taking`.
 */
export const streamForNextTurn = (
  state: SendingState,
  sessionId: SessionId,
  setTo: SessionSettings,
  asked: Asked | undefined,
) =>
  Effect.suspend(() => {
    const open = askable(state, sessionId);
    if (open === undefined) {
      return Effect.undefined;
    }
    if (asked?.takes === true && answeredFor(asked, open, setTo)) {
      return Effect.succeed(open);
    }
    return open.tasks.size > 0
      ? refuse(
          "backgroundTasksRunning",
          "A Background Task of the Session is open, and the stream it runs on cannot take a Turn with what the Session is set to now; its end would end the task.",
        )
      : Effect.undefined;
  });

const notAnswered = (why: string, detail?: string) =>
  Effect.as(Effect.logWarning(why, ...(detail === undefined ? [] : [detail])), false);

/**
 * Asks the stream whether it takes the next Turn set to `setTo`, outside the permit of `taking`:
 * no answer within the limit, a failed one, or the stream's end meanwhile counts as no.
 */
export const askTheStream = (
  stream: OpenStream,
  setTo: SessionSettings,
): Effect.Effect<boolean> => {
  const { takesTurn } = stream;
  if (takesTurn === undefined) {
    return Effect.succeed(false);
  }
  const { permissionMode, picks, plan } = setTo;
  const ended = Effect.raceFirst(Deferred.await(stream.endNow), Fiber.await(stream.fiber));
  return Effect.interruptible(takesTurn({ permissionMode, plan, picks })).pipe(
    Effect.timeoutOption(takingAnswerLimit),
    Effect.raceFirst(Effect.as(ended, Option.some(false))),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          notAnswered(
            "The Harness Adapter did not say in time whether its stream takes the next Turn; it takes none.",
          ),
        onSome: Effect.succeed,
      }),
    ),
    Effect.catchTag("TakingNotAnswered", (failed) =>
      notAnswered(
        "The Harness Adapter did not say whether its stream takes the next Turn; it takes none.",
        failed.message,
      ),
    ),
  );
};
