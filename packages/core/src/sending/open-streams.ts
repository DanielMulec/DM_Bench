import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber, Queue, Stream } from "effect";

import type {
  DeclarationReport,
  HarnessAdapter,
  HarnessReport,
  HarnessStream,
  ItemReported,
  NameAnswer,
  StreamInput,
  TurnStart,
} from "../harness-contract.ts";
import { recordProjectTrust } from "../project-trust.ts";
import type { ProjectTrustOn } from "../project-trust.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import { approvesPlan } from "../turn-items.ts";
import type { StartedTurn } from "../turns.ts";
import { handedToTheAdapter, provablyUnread, reportedUnread } from "./hand-over.ts";
import { takeTheMode } from "./taken-mode.ts";
import {
  noteHolder,
  opensARequestOfAnEndedTask,
  savedInTheTaskTurn,
  taskOfSubagentNoted,
} from "./stream-tasks.ts";
import type { StreamTasks } from "./stream-tasks.ts";
import type { HandedStart, HandOver } from "./hand-over.ts";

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

const stoppedBeforeTheHarness: HarnessReport = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  stopReason: null,
  usage: null,
};

/** The Turn that runs on a Session's open stream, or ran on it last, as Sending holds it. */
export interface StreamTurn {
  readonly started: StartedTurn;
  /**
   * Whether the user's stop was handed to the Turn, after which it takes no answer, apart from
   * one to a Harness Request of a Background Task's subagent.
   */
  stopping: boolean;
  /** Done once `stopping` is. */
  readonly stopAsked: Deferred.Deferred<void>;
  /**
   * The user's message the Turn started with, until the Harness reports it taken; null for a
   * Turn the Harness started, and once it is taken.
   */
  untakenStart: SessionItemId | null;
  /**
   * Whether a Turn the Harness started by itself was passed over while this Turn's message was
   * untaken, as when the Harness had begun it as the message was handed over: the next end the
   * Harness reports before it takes the message is that Turn's, and is passed over.
   */
  overtook: boolean;
  /**
   * The plan approval whose Permission Mode the Turn waits for the Harness to take, while its mode
   * is not known; null for none.
   */
  pendingModeRequest: SessionItemId | null;
  handOver: HandOver;
}

/** A name handed to the stream (`NameConversation`) whose answer is waited for. */
export interface NameHanded {
  readonly attempt: number;
  /** When it is given up, in milliseconds on Effect's clock. */
  readonly until: number;
  /** Done with the Harness Adapter's answer, or with null once the stream has ended. */
  readonly answered: Deferred.Deferred<NameAnswer | null>;
}

/**
 * Where a stream is in its life: open; to end once no Turn runs on it, held or not; or ended,
 * once the Harness Adapter's stream has, after which it takes nothing more.
 */
type StreamPhase = "open" | "ending" | "ended";

/**
 * A Session's stream, as Sending holds it from the moment the message of the Turn that opens it
 * is saved, apart from the fiber that runs it. Its Turn, whether it is held and its phase change
 * only under the permit of `taking`, apart from the end of its Turn.
 */
export interface StreamState extends StreamTasks {
  readonly inputs: Queue.Queue<StreamInput>;
  /** Asks its Harness Adapter whether it takes the next Turn, set once the adapter opened it. */
  takesTurn: HarnessStream["takesTurn"] | undefined;
  turn: StreamTurn;
  /** Whether work runs on it that its end would kill, as its Harness Adapter says (`StreamHeld`). */
  held: boolean;
  phase: StreamPhase;
  /** The Harness Requests already answered, whose closing the Harness has not reported yet. */
  readonly answered: Set<SessionItemId>;
  /** Completed when it is to end while no Turn runs on it. */
  readonly endNow: Deferred.Deferred<void>;
  /** When it last had work, in milliseconds on Effect's clock, as the idle sweep counts it. */
  lastWork: number;
  /** The captures of its Turns' second Snapshots, which run beside it and may outlast it. */
  readonly seconds: Array<Fiber.Fiber<void>>;
  /** The name last handed to it, until it was answered or given up, or the stream has ended. */
  naming: NameHanded | null;
  /** How many names were handed to it, which numbers the next one's `attempt`. */
  namesHanded: number;
  /** `namesHanded` as its Turn started. */
  namesHandedAtTurn: number;
  /**
   * A name the Harness wrote into a conversation DM Bench had not recorded yet, as one the Harness
   * went on in after it refused a resume, to be kept once that conversation is recorded.
   */
  namedAhead: { readonly conversationId: string; readonly name: string } | null;
  /**
   * Whether it waits for a name write to end before it starts, until then taking no name, and
   * having none written into the conversation's file.
   */
  waitsForNaming: boolean;
}

export interface OpenStream extends StreamState {
  readonly fiber: Fiber.Fiber<void>;
}

/** Whether a Turn runs on the stream: one that has not ended and that the Host did not cut. */
export const turnRuns = ({ turn }: StreamState): boolean =>
  !turn.started.ended() && !turn.started.cutByHost();

const isOver = (stream: StreamState): boolean =>
  stream.turn.started.cutByHost() || (!turnRuns(stream) && stream.phase !== "open");

/** Reports `take` takes by themselves, apart from the Turn's own. */
type NonTurnReport = {
  readonly _tag: "ConversationNamed" | "MessageNeverRead" | "PermissionModeTaken";
};

const passedOver = (report: HarnessReport) =>
  Effect.logWarning(
    "The Harness Adapter reported what no Turn of its stream takes; the report was passed over.",
    report._tag,
  );

/**
 * Whether the stream may take the Session's next Turn, as its Harness Adapter is then asked: it is
 * not over and no Turn runs on it. Read under the permit of `taking`.
 */
export const openForNextTurn = (stream: StreamState): boolean =>
  !isOver(stream) && !turnRuns(stream);

/** What runs a stream is handed by Sending. */
export interface StreamRun {
  /** Runs a step under the permit of `taking`. */
  readonly whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>;
  /** Runs a capture beside the stream, in the scope of what Sending runs. */
  readonly beside: (capture: Effect.Effect<void>) => Effect.Effect<Fiber.Fiber<void>>;
  /** The wait before the Harness may start, as the Slot says, or null once none is left. */
  readonly harnessWait: () => Effect.Effect<void> | null;
  /** Whether Project Trust is on for the Project of the Working Folder. */
  readonly projectTrustOn: ProjectTrustOn;
  /**
   * Saves a Turn the Harness started by itself, opened by the Background Task named or by none,
   * on the stream's Harness Conversation, and answers it, unless the Session is being deleted or
   * the Host stops. Run under the permit of `taking`.
   */
  readonly harnessStarted: (task: SessionItemId | null) => Effect.Effect<StreamTurn | undefined>;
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
   * Hands the Turn whose message the Harness never read to a new stream with `start`, unless the
   * user stopped it, the Session is being deleted or the Host stops; whether it did. Run under the
   * permit of `taking`.
   */
  readonly handOver: (turn: StreamTurn, start: HandedStart) => Effect.Effect<boolean>;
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
    const handedOver = Stream.fromEffectRepeat(Queue.take(stream.inputs)).pipe(
      Stream.mapEffect((input): Effect.Effect<StreamInput> => {
        if (input._tag !== "StartTurn") {
          return Effect.succeed(input);
        }
        const { turn } = stream;
        return turn.started.captureBefore(afterTheLast).pipe(
          Effect.andThen(
            whileTaking(
              Effect.sync(() => {
                turn.handOver = handedToTheAdapter(turn.handOver);
              }),
            ),
          ),
          Effect.as(input),
        );
      }),
    );
    const stamp = Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.sync(() => {
        stream.lastWork = now;
      }),
    );
    // A stream ends with a Turn the user stopped while nothing held it, as Spec 4 has it (#89).
    const endIfStoppedUnheld = (turn: StreamTurn) =>
      Effect.sync(() => {
        if (turn.stopping && turn.started.ended() && !stream.held && stream.phase === "open") {
          stream.phase = "ending";
        }
      });
    const afterIfItEnded = (turn: StartedTurn) =>
      Effect.suspend(() =>
        turn.ended() && !turn.cutByHost()
          ? Effect.flatMap(beside(turn.captureAfter), (fiber) =>
              Effect.sync(() => {
                afters.push(fiber);
              }),
            )
          : Effect.void,
      );
    const takeHarnessTurn = (task: SessionItemId | null) =>
      Effect.flatMap(
        whileTaking(
          Effect.suspend(() => {
            if (turnRuns(stream) && stream.turn.untakenStart !== null) {
              stream.turn.overtook = true;
            }
            return stream.phase !== "open" || turnRuns(stream)
              ? Effect.succeed(false)
              : Effect.flatMap(run.harnessStarted(task), (turn) => {
                  if (turn === undefined) {
                    return Effect.succeed(false);
                  }
                  stream.turn = turn;
                  stream.namesHandedAtTurn = stream.namesHanded;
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
            stream.tasks.get(report.id) ?? (turnRuns(stream) ? stream.turn.started : undefined);
          noteHolder(stream, report, holder);
          return holder === undefined
            ? passedOver(report)
            : Effect.uninterruptible(Effect.andThen(holder.take(report), holder.save)).pipe(
                Effect.andThen(stamp),
              );
        }),
      );
    // Plan turns off under its approval's permit, so a pick made once a Client sees it is kept (#94).
    const saveTaken = (report: HarnessReport, turn: StreamTurn, taken: Effect.Effect<void>) => {
      if (report._tag === "TurnEnded") {
        return whileTaking(
          taken.pipe(
            Effect.andThen(stamp),
            Effect.andThen(endIfStoppedUnheld(turn)),
            Effect.andThen(afterIfItEnded(turn.started)),
            Effect.andThen(run.turnSaved),
          ),
        );
      }
      return report._tag === "ItemReported" && approvesPlan(report)
        ? whileTaking(taken.pipe(Effect.andThen(stamp), Effect.andThen(run.planApproved)))
        : Effect.andThen(taken, whileTaking(stamp));
    };
    const takeOfTurn = (
      report: Exclude<HarnessReport, DeclarationReport | NameAnswer | NonTurnReport>,
    ): Effect.Effect<void> => {
      const { turn } = stream;
      if (!turnRuns(stream) || report._tag === "StreamHeld" || report._tag === "TurnStarted") {
        return passedOver(report);
      }
      if (report._tag === "MessageTaken" && report.id === turn.untakenStart) {
        turn.untakenStart = null;
        turn.overtook = false;
      }
      if (report._tag === "TurnEnded" && turn.overtook) {
        turn.overtook = false;
        return passedOver(report);
      }
      return saveTaken(report, turn, turn.started.take(report));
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
          return ofTasks(report, takeHarnessTurn(report.task));
        case "HarnessAnswered":
        case "SlashCommandsChanged":
          return run.declared(report);
        case "ConversationNamed":
          return run.named(report.name);
        case "PermissionModeTaken":
          return whileTaking(
            Effect.suspend(() => takeTheMode(stream.turn, turnRuns(stream), report, passedOver)),
          );
        case "MessageNeverRead":
          return whileTaking(
            Effect.sync(() => {
              const { turn } = stream;
              if (turnRuns(stream)) {
                turn.handOver = reportedUnread(turn.handOver, report.id, turn.untakenStart);
              }
            }),
          );
        case "ItemReported":
          return report.content._tag === "BackgroundTask"
            ? ofTasks(report, takeTask(report))
            : takeOfSubagent(report);
        default:
          return takeOfTurn(report);
      }
    };
    const saveTurn = Effect.suspend(() => stream.turn.started.save);
    const opened = () =>
      Stream.unwrap(
        whileTaking(
          Effect.sync(() => {
            const harnessStream = adapter.runTurn(start, handedOver);
            stream.takesTurn = harnessStream.takesTurn;
            return harnessStream.reports;
          }),
        ),
      );
    yield* stream.turn.started.captureBefore(afterTheLast);
    const reported = yield* Stream.fromEffectDrain(
      recordProjectTrust(adapter, start.workingFolder, beside, projectTrustOn),
    ).pipe(
      Stream.concat(
        Stream.suspend(() => {
          const wait = run.harnessWait();
          return wait === null
            ? opened()
            : Stream.unwrap(
                Effect.raceFirst(wait, Deferred.await(stream.turn.stopAsked)).pipe(
                  Effect.andThen(whileTaking(Effect.sync(() => stream.turn.stopping))),
                  Effect.map((stopped) =>
                    stopped ? Stream.make(stoppedBeforeTheHarness) : opened(),
                  ),
                ),
              );
        }),
      ),
      Stream.mapEffect(take),
      Stream.takeUntil(() => isOver(stream)),
      Stream.runDrain,
      Effect.raceFirst(Deferred.await(stream.endNow)),
      Effect.raceFirst(Effect.forever(Effect.andThen(Effect.sleep(textSaveInterval), saveTurn))),
      Effect.onInterrupt(() => saveTurn),
      Effect.exit,
    );
    if (Exit.isFailure(reported) && Cause.hasInterruptsOnly(reported.cause)) {
      return yield* Effect.interrupt;
    }
    const { handed, last, unread } = yield* whileTaking(
      Effect.suspend(() => {
        stream.phase = "ended";
        if (stream.naming !== null) {
          Deferred.doneUnsafe(stream.naming.answered, Effect.succeed(null));
          stream.naming = null;
        }
        const { turn } = stream;
        const start = turn.started.ended() ? undefined : provablyUnread(turn.handOver);
        return Effect.map(
          start === undefined ? Effect.succeed(false) : run.handOver(turn, start),
          (handedOver) => ({ handed: handedOver, last: turn, unread: start !== undefined }),
        );
      }),
    ).pipe(Effect.onInterrupt(() => saveTurn));
    if (!handed && !last.started.ended()) {
      yield* unread && last.stopping
        ? last.started.take(stoppedBeforeTheHarness)
        : last.started.afterTheHarness(reported);
    }
    yield* afterIfItEnded(last.started);
    const holders = yield* whileTaking(
      Effect.sync(() => {
        const open = new Set(stream.tasks.values());
        stream.tasks.clear();
        stream.stopsHanded.clear();
        stream.subagents.clear();
        stream.parents.clear();
        return run.hostStops() ? [] : [...open];
      }),
    );
    yield* Effect.forEach(holders, (holder) => holder.closeTasks, { discard: true });
  });

/**
 * Hands the user's stop to the Turn that runs on the stream, once, in one step: from then on it
 * takes no answer and no message. When no Turn runs, it does nothing.
 */
export const stopOnce = (stream: StreamState) =>
  Effect.sync(() => {
    if (turnRuns(stream) && !stream.turn.stopping) {
      stream.turn.stopping = true;
      Deferred.doneUnsafe(stream.turn.stopAsked, Effect.void);
      Queue.offerUnsafe(stream.inputs, { _tag: "StopTurn" });
    }
  });

/**
 * Hands the Host's stop to the Turn on the stream, unless its end is saved already: it ends the
 * Harness's work as the user's stop does, so that the Harness keeps in its conversation that
 * its work was stopped, and the Turn is left to the Host's next start.
 */
export const stopForHost = (stream: StreamState) =>
  stream.turn.started.stopForHost(stopOnce(stream));

/**
 * Has the stream end once no Turn runs on it, also while it is held: at once when none runs.
 * Run under the permit of `taking`.
 */
export const endStream = (stream: StreamState) =>
  Effect.sync(() => {
    if (stream.phase === "open") {
      stream.phase = "ending";
    }
    if (!turnRuns(stream)) {
      Deferred.doneUnsafe(stream.endNow, Effect.void);
    }
  });

export const keepWhileRunning = (
  fibers: Map<SessionId, Fiber.Fiber<void>>,
  sessionId: SessionId,
  fiber: Fiber.Fiber<void>,
) => {
  fibers.set(sessionId, fiber);
  fiber.addObserver(() => {
    if (fibers.get(sessionId) === fiber) {
      fibers.delete(sessionId);
    }
  });
};
