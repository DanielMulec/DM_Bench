import { Cause, Clock, Deferred, Duration, Effect, Exit, Option, Stream } from "effect";
import type { Fiber } from "effect";

import type {
  DeclarationReport,
  HarnessAdapter,
  HarnessReport,
  NameAnswer,
  TurnStart,
} from "../harness-contract.ts";
import { recordProjectTrust } from "../project-trust.ts";
import type { ProjectTrustOn } from "../project-trust.ts";
import { leaveTheList } from "./owed-message.ts";
import type { FirstMessage } from "./owed-message.ts";
import {
  capturingBefore,
  givingTheInputs,
  handingOverOn,
  inputsTaken,
  takeBackNotTaken,
} from "./handing.ts";
import { takingItemReports } from "./item-reports.ts";
import { takingMessageReports } from "./message-reports.ts";
import type { SavingStartNeverRead } from "./message-reports.ts";
import { stoppedBeforeTheHarness, takingTurnEnds } from "./turn-ends.ts";
import { takeTheMode } from "./taken-mode.ts";
import { closeOpenTasks, taskOfSubagent } from "./stream-tasks.ts";
import {
  giveTurn,
  isOver,
  messagesOf,
  tellOutcomeAtItsEnd,
  turnRuns,
  turnTakesReports,
} from "./stream-state.ts";
import type { AnsweredRequest, StreamState, StreamTurn } from "./stream-state.ts";
import { tellEachUnconfirmed } from "./unconfirmed-answers.ts";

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
    | "ConversationNamed"
    | "ItemReported"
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
  /** Notes that the stream holds its Harness Conversation from now on, until it has ended. */
  readonly holdsTheConversation: Effect.Effect<void>;
  /** Follows the end of a Turn on the stream, once it is saved. Run under the permit of `taking`. */
  readonly turnSaved: Effect.Effect<void>;
  readonly hostStops: () => boolean;
  /** Waits for the second Snapshot owed of the Session's Turn before. */
  readonly afterTheSecondSnapshot: Effect.Effect<void>;
  /**
   * Hands the Turn whose first message the Harness never read to a new stream, unless the user
   * stopped it, the Session is being deleted or the Host stops; whether it did. Run under the
   * permit of `taking`.
   */
  readonly handOver: (turn: StreamTurn, first: FirstMessage) => Effect.Effect<boolean>;
  /**
   * Runs `save`, which saves that the Harness never read the message that started the stream's Turn, with
   * what it is to keep in the same step. Run under the permit of `taking`.
   */
  readonly startNeverRead: SavingStartNeverRead;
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
    const handsOver = handingOverOn(stream, whileTaking);
    const captureBefore = capturingBefore(run.afterTheSecondSnapshot);
    const answersUnconfirmed = (is: (given: AnsweredRequest) => boolean) =>
      Effect.suspend(() => tellEachUnconfirmed(stream, is, run.hostStops()));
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
          ? Effect.andThen(
              answersUnconfirmed(() => true),
              closeOpenTasks(stream, "interrupted", run.hostStops()),
            )
          : Effect.void;
      });
    const answersOfTheEndedTurn = ({ started }: StreamTurn) =>
      answersUnconfirmed(
        ({ answered, holder }) =>
          started.ended() &&
          holder === started &&
          taskOfSubagent(stream, answered.subagent) === undefined,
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
            ? Effect.suspend(() => captureBefore(stream.turn))
            : Effect.logInfo("The Turn the Harness started by itself was passed over."),
      );
    const savedWithItsEnd = (turn: StreamTurn, taken: Effect.Effect<void>) =>
      whileTaking(
        taken.pipe(
          Effect.andThen(stamp),
          Effect.andThen(answersOfTheEndedTurn(turn)),
          Effect.andThen(endWithStoppedTurn(turn)),
          Effect.andThen(
            Effect.sync(() => {
              if (turn.started.ended()) {
                leaveTheList(messagesOf(turn));
                tellOutcomeAtItsEnd(turn);
              }
            }),
          ),
          Effect.andThen(run.turnSaved),
        ),
      );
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
      captureBefore,
    });
    const steps = { whileTaking, stamp, savedWithItsEnd, passedOver };
    const takeOfMessage = takingMessageReports(stream, {
      ...steps,
      startNeverRead: run.startNeverRead,
    });
    const takeEnd = takingTurnEnds(stream, steps);
    const { takeItem, takeTask } = takingItemReports(stream, {
      ...steps,
      withTasks,
      planApproved: run.planApproved,
      hostStops: run.hostStops,
    });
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
        : Effect.andThen(stream.turn.started.take(report), whileTaking(stamp));
    };
    const ofTasks = (report: HarnessReport, step: Effect.Effect<void>) =>
      withTasks ? step : passedOver(report);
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
        case "ItemReported":
          return report.content._tag === "BackgroundTask"
            ? ofTasks(report, takeTask(report))
            : takeItem(report);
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
    const openedOnTheAdapter = Effect.andThen(
      run.holdsTheConversation,
      Effect.sync(() => {
        const harnessStream = adapter.runTurn(start, inputsTaken(stream, whileTaking));
        stream.takesTurn = harnessStream.takesTurn;
        leaveTheList(stream.turn.first === null ? [] : [stream.turn.first.owed]);
        Deferred.doneUnsafe(adapterOpened, Effect.void);
        return harnessStream.reports;
      }),
    );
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
    yield* captureBefore(stream.turn);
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
          unread && first.mayPrepareAnotherStream
            ? run.handOver(turn, first)
            : Effect.succeed(false),
          (handedOver) => ({ handed: handedOver, last: turn, unread }),
        );
      }),
    ).pipe(Effect.onInterrupt(() => saveTurn));
    const endOfTheTurn = Effect.suspend(() => {
      if (handed || last.started.ended()) {
        return Effect.void;
      }
      const withdrawnWithoutAnEnd = last.retryWithdrawn && !last.started.holdsAnEnd();
      return unread && (last.stopping || withdrawnWithoutAnEnd)
        ? last.started.take(stoppedBeforeTheHarness)
        : last.started.afterTheHarness(reported);
    });
    // The Turn's end and its tasks' closing are seen together, as with a reported end (#95).
    yield* whileTaking(
      answersUnconfirmed(() => true).pipe(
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
        Effect.andThen(run.turnSaved),
      ),
    );
    leaveTheList(messagesOf(last));
    tellOutcomeAtItsEnd(last);
  });
