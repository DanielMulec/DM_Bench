import { Deferred, Duration, Effect, Fiber, FiberSet, Option } from "effect";

import type { OptionPicks, SessionId, SessionItemId, SessionSettings } from "../shapes.ts";
import { openForNextTurn } from "./stream-state.ts";
import type { OpenStream, StreamTurn } from "./stream-state.ts";
import type { SendingState } from "./state.ts";

const takingAnswerLimit = Duration.seconds(5);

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

export type ToAsk = Omit<Asked, "takes">;

export type NextTurn =
  | { readonly _tag: "ask"; readonly toAsk: ToAsk }
  | { readonly _tag: "take"; readonly stream: OpenStream }
  | { readonly _tag: "new" }
  | {
      readonly _tag: "wouldEndTasks";
      readonly tasks: readonly [SessionItemId, ...ReadonlyArray<SessionItemId>];
    };

export const samePicks = (a: OptionPicks, b: OptionPicks): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

const sameSettings = (a: SessionSettings, b: SessionSettings): boolean =>
  a.permissionMode === b.permissionMode && a.plan === b.plan && samePicks(a.picks, b.picks);

export const nextTurnOf = (
  state: SendingState,
  sessionId: SessionId,
  setTo: SessionSettings,
  asked: Asked | undefined,
): Effect.Effect<NextTurn> =>
  Effect.sync((): NextTurn => {
    const open = state.streams.get(sessionId);
    if (open === undefined || !openForNextTurn(open)) {
      return { _tag: "new" };
    }
    const current =
      asked !== undefined &&
      asked.stream === open &&
      asked.turn === open.turn &&
      asked.tasksOpen === open.tasks.size &&
      asked.held === open.held &&
      sameSettings(asked.setTo, setTo);
    if (!current) {
      const { held, tasks, turn } = open;
      return { _tag: "ask", toAsk: { stream: open, turn, tasksOpen: tasks.size, held, setTo } };
    }
    if (asked.takes) {
      return { _tag: "take", stream: open };
    }
    const [task, ...otherTasks] = open.tasks.keys();
    return task === undefined
      ? { _tag: "new" }
      : { _tag: "wouldEndTasks", tasks: [task, ...otherTasks] };
  });

const notAnswered = (why: string, detail?: string) =>
  Effect.as(Effect.logWarning(why, ...(detail === undefined ? [] : [detail])), false);

export const askTheStream = Effect.fnUntraced(function* (
  state: SendingState,
  toAsk: ToAsk,
): Effect.fn.Return<Asked> {
  const { stream } = toAsk;
  const { takesTurn } = stream;
  if (takesTurn === undefined) {
    return { ...toAsk, takes: false };
  }
  const { permissionMode, picks, plan } = toAsk.setTo;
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
  const takes = yield* Option.match(answered, {
    onNone: () =>
      notAnswered(
        "The Harness Adapter did not say in time whether its stream takes the next Turn; it takes none.",
      ),
    onSome: Effect.succeed,
  });
  return { ...toAsk, takes };
});
