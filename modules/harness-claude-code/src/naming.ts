import type {
  ConversationNaming,
  ConversationNotNamed,
  HarnessReport,
  StreamInput,
} from "@dm-bench/core/host";
import { Clock, Deferred, Duration, Effect, Option, Queue } from "effect";
import type { Scope } from "effect";

import type { AgentSdk } from "./agent-sdk.ts";
import type { StartedQuery } from "./turn-query.ts";

/**
 * Writes the name into a conversation of Claude Code's that no query of the adapter runs: the
 * Agent SDK appends it to the conversation's file.
 */
export const nameConversation =
  (sdk: AgentSdk) =>
  (naming: ConversationNaming): Effect.Effect<void, ConversationNotNamed> =>
    sdk
      .renameSession({
        sessionId: naming.conversationId,
        title: naming.name,
        dir: naming.workingFolder,
      })
      .pipe(
        Effect.mapError((error): ConversationNotNamed => ({
          _tag: "ConversationNotNamed",
          message: error.message,
        })),
      );

type NameAsked = Extract<StreamInput, { readonly _tag: "NameConversation" }>;

/** What the Harness Adapter notes of the names it hands Claude Code. */
interface HostNames {
  readonly handing: (name: string) => void;
  readonly refused: (name: string) => void;
}

const refused = (asked: NameAsked, message: string): ReadonlyArray<HarnessReport> => [
  { _tag: "NameRefused", attempt: asked.attempt, message },
];

const nameOnQuery = (
  started: Deferred.Deferred<StartedQuery>,
  due: NameAsked,
  host: HostNames,
): Effect.Effect<ReadonlyArray<HarnessReport>> =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => {
    if (now >= due.until) {
      return Effect.as(
        Effect.logWarning("A name for Claude Code's conversation came too late."),
        [],
      );
    }
    const named = Deferred.await(started).pipe(
      Effect.flatMap((running) => {
        const { conversationId } = running;
        if (conversationId === null) {
          return Effect.succeed(refused(due, "Claude Code named no conversation as it started."));
        }
        host.handing(due.name);
        return running.renameSession(due.name, conversationId).pipe(
          Effect.as<ReadonlyArray<HarnessReport>>([
            { _tag: "NameWritten", attempt: due.attempt, conversationId },
          ]),
          Effect.catch((error) =>
            Effect.sync(() => {
              host.refused(due.name);
              return refused(due, error.message);
            }),
          ),
        );
      }),
    );
    return Effect.timeoutOption(named, Duration.millis(due.until - now)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.as(
              Effect.logWarning("Claude Code did not answer the name of its conversation in time."),
              [],
            ),
          onSome: Effect.succeed,
        }),
      ),
    );
  });

/**
 * Hands the names handed to the stream to Claude Code's query one at a time, in their order, once
 * it has started its session, as renames by the user, each before its `until` or not at all; tells
 * `host` of each name as it is handed over and as Claude Code refuses it, and `report` each answer.
 */
export const namesOnQuery = (
  started: Deferred.Deferred<StartedQuery>,
  report: (reports: ReadonlyArray<HarnessReport>) => void,
  host: HostNames,
): Effect.Effect<(asked: NameAsked) => Effect.Effect<void>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const names = yield* Queue.unbounded<NameAsked>();
    yield* Queue.take(names).pipe(
      Effect.flatMap((due) => nameOnQuery(started, due, host)),
      Effect.flatMap((reports) => Effect.sync(() => report(reports))),
      Effect.forever,
      Effect.forkScoped,
    );
    return (asked: NameAsked) => Effect.asVoid(Queue.offer(names, asked));
  });
