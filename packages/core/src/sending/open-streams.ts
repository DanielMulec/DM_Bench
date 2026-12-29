import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber, Queue, Stream } from "effect";

import type {
  DeclarationReport,
  HarnessAdapter,
  HarnessReport,
  ItemReported,
  StreamInput,
  TurnStart,
} from "../harness-contract.ts";
import { recordProjectTrust } from "../project-trust.ts";
import type { ProjectTrustOn } from "../project-trust.ts";
import type { OptionPicks, SessionId, SessionItemId, SessionSettings } from "../shapes.ts";
import type { StartedTurn } from "../turns.ts";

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
   * What a new stream starts the Turn with, for a Turn that `StartTurn` handed to the stream, until
   * it is handed to a new stream; null for every other Turn.
   */
  handOver: Omit<TurnStart, "resume"> | null;
  /**
   * Whether the Harness provably never read the Turn's message: while its `StartTurn` waits for the
   * Harness Adapter to take it, and once the Harness Adapter reports it never read.
   */
  neverRead: boolean;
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
export interface StreamState {
  readonly inputs: Queue.Queue<StreamInput>;
  /**
   * What the Session was set to as the stream opened: the picks of the Harness Options, which
   * every Turn on it runs with, and the Permission Mode and Plan.
   */
  readonly setTo: SessionSettings;
  turn: StreamTurn;
  /** Whether the Harness Adapter holds it open after a Turn's end. */
  held: boolean;
  phase: StreamPhase;
  /** Its open Background Tasks, each with the Turn that started it, which holds it. */
  readonly tasks: Map<SessionItemId, StartedTurn>;
  /** Its open Background Tasks whose stop was handed over, which is handed once for each. */
  readonly stopsHanded: Set<SessionItemId>;
  /**
   * The subagents of its Background Tasks, and their own subagents, by the Session Item of the
   * tool call that started each: the task, and the Turn that holds it, into which what a
   * subagent reports is saved, whenever it arrives.
   */
  readonly subagents: Map<SessionItemId, SubagentOfTask>;
  /**
   * Each subagent the Harness reported work of, by the Session Item of the tool call that
   * started it, with its parent's, or null for one the main agent started.
   */
  readonly parents: Map<SessionItemId, SessionItemId | null>;
  /** The Harness Requests already answered, whose closing the Harness has not reported yet. */
  readonly answered: Set<SessionItemId>;
  /** Completed when it is to end while no Turn runs on it. */
  readonly endNow: Deferred.Deferred<void>;
  /** When it last had work, in milliseconds on Effect's clock, as the idle sweep counts it. */
  lastWork: number;
  /** The captures of its Turns' second Snapshots, which run beside it and may outlast it. */
  readonly seconds: Array<Fiber.Fiber<void>>;
}

export interface SubagentOfTask {
  readonly task: SessionItemId;
  readonly holder: StartedTurn;
}

export interface OpenStream extends StreamState {
  readonly fiber: Fiber.Fiber<void>;
}

/** Whether a Turn runs on the stream: one that has not ended and that the Host did not cut. */
export const turnRuns = ({ turn }: StreamState): boolean =>
  !turn.started.ended() && !turn.started.cutByHost();

/**
 * The Background Task whose subagent made the Session Item, with the Turn that holds it, by the
 * tool call that started that subagent or one of its parents; undefined for an item of the main
 * agent and of a subagent no Background Task started. Read under the permit of `taking`.
 */
export const taskOfSubagent = (
  stream: StreamState,
  subagent: ItemReported["subagent"],
): SubagentOfTask | undefined => {
  const passed = new Set<SessionItemId>();
  for (
    let at = subagent === null ? null : subagent.id;
    at !== null && !passed.has(at);
    at = stream.parents.get(at) ?? null
  ) {
    passed.add(at);
    const ofTask = stream.subagents.get(at);
    if (ofTask !== undefined) {
      return ofTask;
    }
  }
  return undefined;
};

// A stream stays open after its Turns (ADR 0034), unless the user stopped its Turn while nothing
// held it, as Spec 4 has it (#89).
const isOver = (stream: StreamState): boolean =>
  stream.turn.started.cutByHost() ||
  (!turnRuns(stream) && (stream.phase !== "open" || (stream.turn.stopping && !stream.held)));

const passedOver = (report: HarnessReport) =>
  Effect.logWarning(
    "The Harness Adapter reported what no Turn of its stream takes; the report was passed over.",
    report._tag,
  );

const samePicks = (a: OptionPicks, b: OptionPicks): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

/**
 * Whether the stream takes the Session's next Turn, set to `now`: it is not over, no Turn runs on
 * it, and a Background Task of it is open, which the Turn then runs beside, or it opened with the
 * same picks of the Harness Options. Read under the permit of `taking`.
 */
export const takesNextTurn = (stream: StreamState, now: SessionSettings): boolean =>
  !isOver(stream) &&
  !turnRuns(stream) &&
  (stream.tasks.size > 0 || samePicks(stream.setTo.picks, now.picks));

/**
 * Whether a change of what the Session is set to ends its open stream at once: the Harness Adapter
 * declares background tasks, no Turn or Background Task of it is open, and the Session's picks of
 * the Harness Options differ from the stream's. Read under the permit of `taking`.
 */
export const endsWithTheChange = (
  stream: StreamState,
  now: SessionSettings,
  withTasks: boolean,
): boolean =>
  withTasks &&
  stream.phase === "open" &&
  !turnRuns(stream) &&
  stream.tasks.size === 0 &&
  !samePicks(stream.setTo.picks, now.picks);

const noteHolder = (
  stream: StreamState,
  task: ItemReported,
  holder: StartedTurn | undefined,
): void => {
  if (holder !== undefined && task.closing === null) {
    stream.tasks.set(task.id, holder);
  } else {
    stream.tasks.delete(task.id);
    stream.stopsHanded.delete(task.id);
  }
  const call = task.content._tag === "BackgroundTask" ? task.content.toolCall : null;
  if (holder !== undefined && call !== null) {
    stream.subagents.set(call, { task: task.id, holder });
  }
};

const taskOfSubagentNoted = (
  stream: StreamState,
  report: ItemReported,
  withTasks: boolean,
): SubagentOfTask | undefined => {
  if (report.subagent !== null) {
    stream.parents.set(report.subagent.id, report.subagent.parent);
  }
  return withTasks ? taskOfSubagent(stream, report.subagent) : undefined;
};

const savedInTheTaskTurn = (
  report: ItemReported,
  { holder }: SubagentOfTask,
): Effect.Effect<Effect.Effect<void>> => {
  const saved = Effect.uninterruptible(Effect.andThen(holder.take(report), holder.save));
  return report.content._tag === "HarnessRequest"
    ? Effect.as(saved, Effect.void)
    : Effect.succeed(saved);
};

const opensARequestOfAnEndedTask = (
  stream: StreamState,
  report: ItemReported,
  ofTask: SubagentOfTask,
): boolean =>
  report.content._tag === "HarnessRequest" &&
  report.closing === null &&
  !stream.tasks.has(ofTask.task);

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
  readonly hostStops: () => boolean;
  /** Waits for the second Snapshots of the stream before it in the Session. */
  readonly afterTheStreamBefore: Effect.Effect<void>;
  /**
   * Hands the Turn whose message the Harness never read to a new stream, unless the user stopped
   * it, the Session is being deleted or the Host stops; whether it did. Run under the permit of
   * `taking`.
   */
  readonly handOver: (turn: StreamTurn) => Effect.Effect<boolean>;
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
    const handedOver = Stream.fromQueue(stream.inputs).pipe(
      Stream.mapEffect((input): Effect.Effect<StreamInput> =>
        input._tag === "StartTurn"
          ? Effect.as(
              Effect.suspend(() => {
                stream.turn.neverRead = false;
                return stream.turn.started.captureBefore(afterTheLast);
              }),
              input,
            )
          : Effect.succeed(input),
      ),
    );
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
              : Effect.map(run.harnessStarted(task), (turn) => {
                  if (turn !== undefined) {
                    stream.turn = turn;
                  }
                  return turn !== undefined;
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
            : Effect.uninterruptible(Effect.andThen(holder.take(report), holder.save));
        }),
      );
    const takeOfTurn = (
      report: Exclude<
        HarnessReport,
        DeclarationReport | { readonly _tag: "ConversationNamed" | "MessageNeverRead" }
      >,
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
      return Effect.andThen(turn.started.take(report), afterIfItEnded(turn.started));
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
            return savedInTheTaskTurn(report, ofTask);
          }),
        ),
      );
    const take = (report: HarnessReport): Effect.Effect<void> => {
      switch (report._tag) {
        case "StreamHeld":
          return whileTaking(
            Effect.sync(() => {
              stream.held = report.held;
            }),
          );
        case "TurnStarted":
          return ofTasks(report, takeHarnessTurn(report.task));
        case "HarnessAnswered":
        case "SlashCommandsChanged":
          return run.declared(report);
        case "ConversationNamed":
          return run.named(report.name);
        case "MessageNeverRead":
          return whileTaking(
            Effect.sync(() => {
              const { turn } = stream;
              turn.neverRead ||= turnRuns(stream) && turn.untakenStart === report.id;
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
    yield* stream.turn.started.captureBefore(afterTheLast);
    const reported = yield* Stream.fromEffectDrain(
      recordProjectTrust(adapter, start.workingFolder, beside, projectTrustOn),
    ).pipe(
      Stream.concat(
        Stream.suspend(() => {
          const wait = run.harnessWait();
          return wait === null
            ? adapter.runTurn(start, handedOver)
            : Stream.unwrap(
                Effect.raceFirst(wait, Deferred.await(stream.turn.stopAsked)).pipe(
                  Effect.andThen(whileTaking(Effect.sync(() => stream.turn.stopping))),
                  Effect.map((stopped) =>
                    stopped
                      ? Stream.make(stoppedBeforeTheHarness)
                      : adapter.runTurn(start, handedOver),
                  ),
                ),
              );
        }),
      ),
      Stream.mapEffect((report) =>
        Effect.andThen(
          Effect.map(Clock.currentTimeMillis, (now) => {
            stream.lastWork = now;
          }),
          take(report),
        ),
      ),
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
    const { handed, last } = yield* whileTaking(
      Effect.suspend(() => {
        stream.phase = "ended";
        const { turn } = stream;
        return Effect.map(
          turn.neverRead && !turn.started.ended() ? run.handOver(turn) : Effect.succeed(false),
          (handedOver) => ({ handed: handedOver, last: turn.started }),
        );
      }),
    ).pipe(Effect.onInterrupt(() => saveTurn));
    if (!handed && !last.ended()) {
      yield* last.afterTheHarness(reported);
    }
    yield* afterIfItEnded(last);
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
