import { Deferred, Duration, Effect, Fiber, FiberSet, Option } from "effect";

import type { OptionPicks, SendRefused, SessionId, SessionSettings } from "../shapes.ts";
import { openForNextTurn } from "./open-streams.ts";
import type { OpenStream, StreamTurn } from "./open-streams.ts";
import { refuse } from "./refusals.ts";
import type { SendingState } from "./state.ts";

const takingAnswerLimit = Duration.seconds(5);

/** What the open stream answered for the settings a message asked it with, after its last Turn. */
export interface Asked {
  readonly stream: OpenStream;
  /** The stream's last Turn as it was asked: one that ran meanwhile makes the answer old. */
  readonly turn: StreamTurn;
  /** How many Background Tasks of the stream were open as it was asked: a change makes the answer old. */
  readonly tasksOpen: number;
  /** Whether the stream was held as it was asked: a change makes the answer old. */
  readonly held: boolean;
  readonly setTo: SessionSettings;
  readonly takes: boolean;
}

/**
 * Where a message's Turn goes: the open stream is still to be asked whether it takes it, it takes
 * it, or a new stream does, after the open one ends.
 */
export type NextTurn =
  | { readonly _tag: "ask"; readonly stream: OpenStream }
  | { readonly _tag: "take"; readonly stream: OpenStream }
  | { readonly _tag: "new" };

/** Whether two Sessions' picks of the Harness Options are the same, in whatever order. */
export const samePicks = (a: OptionPicks, b: OptionPicks): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

const sameSettings = (a: SessionSettings, b: SessionSettings): boolean =>
  a.permissionMode === b.permissionMode && a.plan === b.plan && samePicks(a.picks, b.picks);

// A change that would end a stream while a Background Task runs on it refuses the message, as in
// T3 Code (#93, `references/t3code/apps/server/src/orchestration-v2/Orchestrator.ts:6041-6056`).
/**
 * Where the Session's next Turn, set to `setTo`, goes, by `asked` while it is the open stream's answer
 * for these settings, its last Turn, its open Background Tasks and its hold; a no while a Background Task of
 * the stream is open refuses the message. Read under the permit of `taking`.
 */
export const nextTurnOf = (
  state: SendingState,
  sessionId: SessionId,
  setTo: SessionSettings,
  asked: Asked | undefined,
) =>
  Effect.suspend((): Effect.Effect<NextTurn, SendRefused> => {
    const open = state.streams.get(sessionId);
    if (open === undefined || !openForNextTurn(open)) {
      return Effect.succeed({ _tag: "new" });
    }
    const current =
      asked !== undefined &&
      asked.stream === open &&
      asked.turn === open.turn &&
      asked.tasksOpen === open.tasks.size &&
      asked.held === open.held &&
      sameSettings(asked.setTo, setTo);
    if (!current) {
      return Effect.succeed({ _tag: "ask", stream: open });
    }
    if (asked.takes) {
      return Effect.succeed({ _tag: "take", stream: open });
    }
    const [task, ...otherTasks] = open.tasks.keys();
    return task === undefined
      ? Effect.succeed({ _tag: "new" })
      : refuse(
          "backgroundTasksRunning",
          "A Background Task of the Session is open, and the stream it runs on cannot take a Turn with what the Session is set to now; its end would end the task.",
          { _tag: "BackgroundTasks", itemIds: [task, ...otherTasks] },
        );
  });

const notAnswered = (why: string, detail?: string) =>
  Effect.as(Effect.logWarning(why, ...(detail === undefined ? [] : [detail])), false);

/**
 * Asks the stream whether it takes the next Turn set to `setTo`, outside the permit of `taking`,
 * in a fiber of what Sending runs: no answer within the limit, a failed one, or the stream's end
 * meanwhile counts as no, and the ask is then interrupted without waiting for it.
 */
export const askTheStream = Effect.fnUntraced(function* (
  state: SendingState,
  stream: OpenStream,
  setTo: SessionSettings,
) {
  const { takesTurn } = stream;
  if (takesTurn === undefined) {
    return false;
  }
  const { permissionMode, picks, plan } = setTo;
  const answer = yield* Deferred.make<boolean>();
  const asking = yield* FiberSet.run(
    state.running,
    Effect.interruptible(takesTurn({ permissionMode, plan, picks })).pipe(
      Effect.catchTag("TakingNotAnswered", (failed) =>
        notAnswered(
          "The Harness Adapter did not say whether its stream takes the next Turn; it takes none.",
          failed.message,
        ),
      ),
      Effect.flatMap((takes) => Deferred.succeed(answer, takes)),
    ),
  );
  const ended = Effect.raceFirst(Deferred.await(stream.endNow), Fiber.await(stream.fiber));
  const answered = yield* Deferred.await(answer).pipe(
    Effect.timeoutOption(takingAnswerLimit),
    Effect.raceFirst(Effect.as(ended, Option.some(false))),
    Effect.ensuring(Effect.forkDetach(Fiber.interrupt(asking))),
  );
  return yield* Option.match(answered, {
    onNone: () =>
      notAnswered(
        "The Harness Adapter did not say in time whether its stream takes the next Turn; it takes none.",
      ),
    onSome: Effect.succeed,
  });
});
