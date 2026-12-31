import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber, Option, Stream } from "effect";

import type {
  DeclarationReport,
  HarnessAdapter,
  HarnessReport,
  ItemReported,
  NameAnswer,
  TurnStart,
} from "../harness-contract.ts";
import { recordProjectTrust } from "../project-trust.ts";
import type { ProjectTrustOn } from "../project-trust.ts";
import type { SessionItemId } from "../shapes.ts";
import { approvesPlan } from "../turn-items.ts";
import type { StartedTurn } from "../started-turn.ts";
import { leaveTheList } from "./owed-message.ts";
import type { FirstMessage } from "./owed-message.ts";
import { givingTheInputs, handingOverOn, inputsTaken, takeBackNotTaken } from "./handing.ts";
import { takingMessageReports } from "./message-reports.ts";
import { stoppedBeforeTheHarness, takingTurnEnds } from "./turn-ends.ts";
import { takeTheMode } from "./taken-mode.ts";
import {
  closeOpenTasks,
  noteHolder,
  opensARequestOfAnEndedTask,
  savedInTheTaskTurn,
  taskOfSubagentNoted,
} from "./stream-tasks.ts";
import { giveTurn, isOver, messagesOf, turnRuns, turnTakesReports } from "./stream-state.ts";
import type { StreamState, StreamTurn } from "./stream-state.ts";
import { confirmsTheAnswer, tellAllUnconfirmed, tellUnconfirmed } from "./unconfirmed-answers.ts";

/**
 * How long the Host waits, when it stops, for its open streams and title calls to stop their
 * Harness, and a delete for the Session's stream, title call and name write to end.
 */
export const stopGrace = Duration.seconds(10);

/**
 * How long the Host's stop gives its open streams to end once it handed their Turns its stop,
 * out of `stopGrace`: a Harness Adapter ends a stopped Turn within a limited time of its own,
 * and the rest of `stopGrace` goes to closing what is left.
 */
export const turnsStopWithin = Duration.seconds(6);

const textSaveInterval = Duration.millis(400);

/** Reports `take` takes by themselves, apart from the Turn's own. */
type NonTurnReport = {
  readonly _tag:
    | "AnswerNotTaken"
    | "ConversationNamed"
    | "MessageNeverRead"
    | "MessageTaken"
    | "PermissionModeTaken";
};

const passedOver = (report: HarnessReport) =>
  Effect.logWarning(
    "The Harness Adapter reported what no Turn of its stream takes; the report was passed over.",
    report._tag,
  );

export type TurnStarted = Extract<HarnessReport, { readonly _tag: "TurnStarted" }>;

/** What runs a stream is handed by Sending. */
export interface StreamRun {
  /** Runs a step under the permit of `taking`. */
  readonly whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>;
  /** Runs the recording of Project Trust beside the stream, in the scope of what Sending runs. */
  readonly beside: (recording: Effect.Effect<void>) => Effect.Effect<Fiber.Fiber<void>>;
  /** Captures the second Snapshot of a Turn whose end is saved, beside the stream. */
  readonly captureSecond: (turn: StartedTurn) => Effect.Effect<Fiber.Fiber<void>>;
  /** The wait before the Harness may start, as the Slot says, or null once none is left. */
  readonly harnessWait: () => Effect.Effect<void> | null;
  /** Whether Project Trust is on for the Project of the Working Folder. */
  readonly projectTrustOn: ProjectTrustOn;
  /**
   * Saves a Turn the Harness started by itself, opened by the Background Task named or by none,
   * on the stream's Harness Conversation, and answers it, unless the Session is being deleted or
   * the Host stops. Run under the permit of `taking`.
   */
  readonly harnessStarted: (started: TurnStarted) => Effect.Effect<StreamTurn | undefined>;
  /**
   * Takes what the Harness reported of itself in the stream's Working Folder, whether or not a
   * Turn runs on the stream.
   */
  readonly declared: (report: DeclarationReport) => Effect.Effect<void>;
  /**
   * Takes the name the Harness gave the stream's Harness Conversation for a rename command the
   * user sent, as the Session's title set by the user and as the name last written into that
   * conversation.
   */
  readonly named: (name: string) => Effect.Effect<void>;
  /** Follows the end of a Turn on the stream, once it is saved. Run under the permit of `taking`. */
  readonly turnSaved: Effect.Effect<void>;
  readonly hostStops: () => boolean;
  /** Waits for the second Snapshots of the stream before it in the Session. */
  readonly afterTheStreamBefore: Effect.Effect<void>;
  /**
   * Hands the Turn whose first message the Harness never read to a new stream, unless the user
   * stopped it, the Session is being deleted or the Host stops; whether it did. Run under the
   * permit of `taking`.
   */
  readonly handOver: (turn: StreamTurn, first: FirstMessage) => Effect.Effect<boolean>;
  /**
   * Turns the Session's Plan off once the Harness reported a plan approval closed with the user's
   * Approve. Run under the permit of `taking`.
   */
  readonly planApproved: Effect.Effect<void>;
}

/**
 * Runs the stream, saving what the Harness Adapter reports into the Turn that runs on it, and what
 * a Background Task reports into the Turn holding it, before it is published (ADR 0022), until it
 * is over (`isOver`) or the Harness Adapter's stream ends.
 */
export const runStream = (
  stream: StreamState,
  adapter: HarnessAdapter,
  start: TurnStart,
  run: StreamRun,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { beside, projectTrustOn, whileTaking } = run;
    const withTasks = adapter.capabilities.includes("backgroundTasks");
    const afters = stream.seconds;
    const afterTheLast = Effect.suspend(() => {
      const last = afters.at(-1);
      return last === undefined ? run.afterTheStreamBefore : Effect.asVoid(Fiber.await(last));
    });
    const handsOver = handingOverOn(stream, whileTaking);
    const stamp = Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.sync(() => {
        stream.lastWork = now;
      }),
    );
    // A chat's Stop ends its session, background work included, as in Orca (#95, read
    // in its code, not run).
    const endWithStoppedTurn = (turn: StreamTurn) =>
      Effect.suspend(() => {
        if (!turn.stopping || !turn.started.ended()) {
          return Effect.void;
        }
        if (stream.phase === "open") {
          stream.phase = "ending";
        }
        return stream.stoppedByUser
          ? closeOpenTasks(stream, "interrupted", run.hostStops())
          : Effect.void;
      });
    const afterIfItEnded = (turn: StartedTurn) =>
      Effect.suspend(() =>
        turn.ended() && !turn.cutByHost()
          ? Effect.flatMap(run.captureSecond(turn), (fiber) =>
              Effect.sync(() => {
                afters.push(fiber);
              }),
            )
          : Effect.void,
      );
    const takeHarnessTurn = (report: TurnStarted) =>
      Effect.flatMap(
        whileTaking(
          Effect.suspend(() => {
            if (turnRuns(stream) && stream.turn.untakenStart !== null) {
              stream.turn.overtook = true;
            }
            return stream.phase !== "open" || turnRuns(stream)
              ? Effect.succeed(false)
              : Effect.flatMap(run.harnessStarted(report), (turn) => {
                  if (turn === undefined) {
                    return Effect.succeed(false);
                  }
                  giveTurn(stream, turn);
                  return Effect.as(stamp, true);
                });
          }),
        ),
        (started) =>
          started
            ? Effect.suspend(() => stream.turn.started.captureBefore(afterTheLast))
            : Effect.logInfo("The Turn the Harness started by itself was passed over."),
      );
    const takeTask = (report: ItemReported) =>
      whileTaking(
        Effect.suspend(() => {
          const holder =
            stream.tasks.get(report.id) ??
            (turnTakesReports(stream) ? stream.turn.started : undefined);
          noteHolder(stream, report, holder);
          return holder === undefined
            ? passedOver(report)
            : Effect.uninterruptible(Effect.andThen(holder.take(report), holder.save)).pipe(
                Effect.andThen(stamp),
              );
        }),
      );
    const savedWithItsEnd = (turn: StreamTurn, taken: Effect.Effect<void>) =>
      whileTaking(
        taken.pipe(
          Effect.andThen(stamp),
          Effect.andThen(endWithStoppedTurn(turn)),
          Effect.andThen(afterIfItEnded(turn.started)),
          Effect.andThen(
            Effect.sync(() => {
              if (turn.started.ended()) {
                leaveTheList(messagesOf(turn));
              }
            }),
          ),
          Effect.andThen(run.turnSaved),
        ),
      );
    // Plan turns off under its approval's permit, so a pick made once a Client sees it is kept (#94).
    const saveTaken = (report: HarnessReport, taken: Effect.Effect<void>) =>
      report._tag === "ItemReported" && approvesPlan(report)
        ? whileTaking(taken.pipe(Effect.andThen(stamp), Effect.andThen(run.planApproved)))
        : Effect.andThen(taken, whileTaking(stamp));
    const endIfOver = Effect.sync(() => {
      if (isOver(stream)) {
        Deferred.doneUnsafe(stream.endNow, Effect.void);
      }
    });
    const adapterOpened = yield* Deferred.make<void>();
    const givesTheInputs = givingTheInputs(stream, {
      whileTaking,
      handsOver,
      declined: {
        start: (turn) =>
          Effect.uninterruptible(
            Effect.andThen(
              savedWithItsEnd(turn, turn.started.take(stoppedBeforeTheHarness)),
              endIfOver,
            ),
          ),
        sentInto: (turn, { message }) =>
          Effect.uninterruptible(
            Effect.andThen(
              savedWithItsEnd(turn, turn.started.neverRead(message.id, false)),
              endIfOver,
            ),
          ),
      },
      afterTheLast,
    });
    const steps = { whileTaking, stamp, savedWithItsEnd, passedOver };
    const takeOfMessage = takingMessageReports(stream, steps);
    const takeEnd = takingTurnEnds(stream, steps);
    const takeOfTurn = (
      report: Exclude<HarnessReport, DeclarationReport | NameAnswer | NonTurnReport>,
    ): Effect.Effect<void> => {
      if (!turnRuns(stream) || report._tag === "StreamHeld" || report._tag === "TurnStarted") {
        return passedOver(report);
      }
      if (report._tag === "TurnEnded") {
        return takeEnd(report);
      }
      return stream.draining
        ? passedOver(report)
        : saveTaken(report, stream.turn.started.take(report));
    };
    const ofTasks = (report: HarnessReport, step: Effect.Effect<void>) =>
      withTasks ? step : passedOver(report);
    const takeOfSubagent = (report: ItemReported) =>
      Effect.flatten(
        whileTaking(
          Effect.suspend(() => {
            const ofTask = taskOfSubagentNoted(stream, report, withTasks);
            if (ofTask === undefined) {
              return Effect.succeed(takeOfTurn(report));
            }
            if (opensARequestOfAnEndedTask(stream, report, ofTask)) {
              return Effect.as(passedOver(report), Effect.void);
            }
            return Effect.andThen(
              stamp,
              Effect.tap(savedInTheTaskTurn(report, ofTask), () =>
                approvesPlan(report) ? run.planApproved : Effect.void,
              ),
            );
          }),
        ),
      );
    const takeNameAnswer = (report: NameAnswer) =>
      whileTaking(
        Effect.suspend(() => {
          const handed = stream.naming;
          if (handed?.attempt !== report.attempt) {
            return Effect.logInfo("An answer to a name no longer waited for was passed over.");
          }
          stream.naming = null;
          return Deferred.succeed(handed.answered, report);
        }),
      );
    const unconfirmed = (request: SessionItemId) =>
      whileTaking(Effect.suspend(() => tellUnconfirmed(stream, request, run.hostStops())));
    const answerSettledBy = (report: ItemReported) =>
      Effect.suspend(() => {
        if (!stream.unconfirmed.has(report.id) || report.closing === null) {
          return Effect.void;
        }
        if (!confirmsTheAnswer(report)) {
          return unconfirmed(report.id);
        }
        stream.unconfirmed.delete(report.id);
        return Effect.void;
      });
    const take = (report: HarnessReport): Effect.Effect<void> => {
      switch (report._tag) {
        case "NameWritten":
        case "NameRefused":
          return takeNameAnswer(report);
        case "StreamHeld":
          return whileTaking(
            Effect.suspend(() => {
              const work = report.held || stream.held;
              stream.held = report.held;
              return work ? stamp : Effect.void;
            }),
          );
        case "TurnStarted":
          return ofTasks(report, takeHarnessTurn(report));
        case "HarnessAnswered":
        case "SlashCommandsChanged":
          return run.declared(report);
        case "ConversationNamed":
          return run.named(report.name);
        case "PermissionModeTaken":
          return whileTaking(
            Effect.suspend(() =>
              takeTheMode(
                stream.turn,
                turnTakesReports(stream) && !stream.turn.stopping,
                report,
                passedOver,
              ),
            ),
          );
        case "MessageNeverRead":
        case "MessageTaken":
          return takeOfMessage(report);
        case "AnswerNotTaken":
          return unconfirmed(report.request);
        case "ItemReported":
          return report.content._tag === "BackgroundTask"
            ? ofTasks(report, takeTask(report))
            : Effect.andThen(answerSettledBy(report), takeOfSubagent(report));
        default:
          return takeOfTurn(report);
      }
    };
    const saveTurn = Effect.suspend(() => stream.turn.started.save);
    const saveWhileATurnRuns = Effect.forever(
      Effect.suspend(() => {
        if (!turnRuns(stream)) {
          stream.turnRunning.closeUnsafe();
          return stream.turnRunning.await;
        }
        const { turn } = stream;
        const saveIfItStillRuns = Effect.suspend(() =>
          stream.turn === turn && turnRuns(stream) ? turn.started.save : Effect.void,
        );
        return Effect.andThen(Effect.sleep(textSaveInterval), saveIfItStillRuns);
      }),
    );
    const openedOnTheAdapter = Effect.sync(() => {
      const harnessStream = adapter.runTurn(start, inputsTaken(stream, whileTaking));
      stream.takesTurn = harnessStream.takesTurn;
      leaveTheList(stream.turn.first === null ? [] : [stream.turn.first.owed]);
      Deferred.doneUnsafe(adapterOpened, Effect.void);
      return harnessStream.reports;
    });
    const opened = Stream.suspend(() => {
      const { turn } = stream;
      const first = turn.first?.owed;
      return first === undefined
        ? Stream.unwrap(whileTaking(openedOnTheAdapter))
        : Stream.unwrap(
            Effect.map(
              handsOver(turn, first, openedOnTheAdapter),
              Option.getOrElse(() =>
                turn.stopping ? Stream.make(stoppedBeforeTheHarness) : Stream.empty,
              ),
            ),
          );
    });
    yield* stream.turn.started.captureBefore(afterTheLast);
    const reported = yield* Stream.fromEffectDrain(
      recordProjectTrust(adapter, start.workingFolder, beside, projectTrustOn),
    ).pipe(
      Stream.concat(
        Stream.suspend(() => {
          const wait = run.harnessWait();
          return wait === null
            ? opened
            : Stream.concat(
                Stream.fromEffectDrain(
                  Effect.raceFirst(wait, Deferred.await(stream.turn.stopAsked)),
                ),
                opened,
              );
        }),
      ),
      Stream.mapEffect(take),
      Stream.takeUntil(() => isOver(stream)),
      Stream.runDrain,
      Effect.raceFirst(Deferred.await(stream.endNow)),
      Effect.raceFirst(saveWhileATurnRuns),
      Effect.raceFirst(Effect.andThen(Deferred.await(adapterOpened), givesTheInputs)),
      Effect.onInterrupt(() => saveTurn),
      Effect.exit,
    );
    if (Exit.isFailure(reported) && Cause.hasInterruptsOnly(reported.cause)) {
      return yield* Effect.interrupt;
    }
    const { handed, last, unread } = yield* whileTaking(
      Effect.flatMap(takeBackNotTaken(stream), () => {
        stream.phase = "ended";
        if (stream.naming !== null) {
          Deferred.doneUnsafe(stream.naming.answered, Effect.succeed(null));
          stream.naming = null;
        }
        const { turn } = stream;
        const { first, started } = turn;
        const unread =
          first !== null && !started.ended() && started.neverHanded(first.owed.message.id);
        return Effect.map(
          unread && !first.moved ? run.handOver(turn, first) : Effect.succeed(false),
          (handedOver) => ({ handed: handedOver, last: turn, unread }),
        );
      }),
    ).pipe(Effect.onInterrupt(() => saveTurn));
    const endOfTheTurn = Effect.suspend(() => {
      if (handed || last.started.ended()) {
        return Effect.void;
      }
      return unread && last.stopping
        ? last.started.take(stoppedBeforeTheHarness)
        : last.started.afterTheHarness(reported);
    });
    // The Turn's end and its tasks' closing are seen together, as with a reported end (#95).
    yield* whileTaking(
      Effect.suspend(() => tellAllUnconfirmed(stream, run.hostStops())).pipe(
        Effect.andThen(endOfTheTurn),
        Effect.andThen(
          Effect.suspend(() =>
            closeOpenTasks(
              stream,
              stream.stoppedByUser ? "interrupted" : "cancelled",
              run.hostStops(),
            ),
          ),
        ),
        Effect.andThen(afterIfItEnded(last.started)),
      ),
    );
    leaveTheList(messagesOf(last));
  });
